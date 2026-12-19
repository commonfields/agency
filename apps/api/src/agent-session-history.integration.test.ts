import { randomUUID } from "node:crypto"
import { afterAll, afterEach, describe, it, expect } from "vitest"
import { Effect, ManagedRuntime, Redacted, Schema } from "effect"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import pg from "pg"
import {
  searchSessions,
  readSessionHistory,
  readSessionMessage,
  organizeSession,
} from "./agent-session-history.js"
import { SessionSearchCursor } from "./agent-session-tools.js"
import { listConversations } from "./agent-conversations.js"
import type { ToolContext } from "./agent-registry.js"
import type { AgentToolResult } from "./agent-tools.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip
const searchData = (reply: AgentToolResult) =>
  Schema.decodeUnknownSync(
    Schema.Struct({
      sessions: Schema.Array(
        Schema.Struct({
          sessionId: Schema.UUID,
          title: Schema.String,
          source: Schema.String,
          snippet: Schema.String,
          revision: Schema.NonNegativeInt,
          messageIndex: Schema.NullOr(Schema.NonNegativeInt),
        }),
      ),
      nextCursor: Schema.NullOr(SessionSearchCursor),
      exhausted: Schema.Boolean,
    }),
  )(reply.data)
const pageData = (reply: AgentToolResult) =>
  Schema.decodeUnknownSync(
    Schema.Struct({
      revision: Schema.NonNegativeInt,
      untrustedMessages: Schema.Array(
        Schema.Struct({
          messageIndex: Schema.NonNegativeInt,
          text: Schema.String,
          truncated: Schema.Boolean,
        }),
      ),
      nextPage: Schema.NullOr(
        Schema.Struct({
          beforeMessage: Schema.NonNegativeInt,
          revision: Schema.NonNegativeInt,
        }),
      ),
    }),
  )(reply.data)

suite("conversation history tools (real PostgreSQL, no model calls)", () => {
  const pool = new pg.Pool({ connectionString: url }),
    runtime = ManagedRuntime.make(PgClient.layer({ url: Redacted.make(url) })),
    accounts: string[] = []
  const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    runtime.runPromise(effect)
  afterEach(async () => {
    if (accounts.length) {
      const owned = accounts.splice(0)
      await pool.query(
        "DELETE FROM business_setups WHERE account_id=ANY($1::uuid[])",
        [owned],
      )
      await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [owned])
    }
  })
  afterAll(async () => {
    await runtime.dispose()
    await pool.end()
  })
  const fixture = async () => {
    const accountId = (
      await pool.query(
        "INSERT INTO accounts(name) VALUES('TEST history') RETURNING id",
      )
    ).rows[0].id as string
    accounts.push(accountId)
    const userId = (
      await pool.query(
        "INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id",
        [`history-${randomUUID()}@example.test`],
      )
    ).rows[0].id as string
    await pool.query(
      "INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",
      [accountId, userId],
    )
    const businessId = (
      await pool.query(
        "INSERT INTO businesses(account_id,name) VALUES($1,'TEST history') RETURNING id",
        [accountId],
      )
    ).rows[0].id as string
    const current = (
      await pool.query(
        'INSERT INTO agent_conversations(account_id,user_id,business_id,messages) VALUES($1,$2,$3,\'[{"role":"user","text":"budget current"}]\') RETURNING id',
        [accountId, userId, businessId],
      )
    ).rows[0].id as string
    return {
      scope: { accountId, userId, businessId } satisfies ToolContext,
      current,
    }
  }
  const chat = async (
    scope: ToolContext,
    title: string,
    messages: ReadonlyArray<unknown> = [{ role: "user", text: "saved note" }],
    parent?: string,
  ) =>
    String(
      (
        await pool.query(
          "INSERT INTO agent_conversations(account_id,user_id,business_id,archived_at,last_reply,messages,parent_conversation_id,depth,revision) VALUES($1,$2,$3,now(),$4::jsonb,$5::jsonb,$6,$7,4) RETURNING id",
          [
            scope.accountId,
            scope.userId,
            scope.businessId,
            JSON.stringify({ title }),
            JSON.stringify(messages),
            parent ?? null,
            parent ? 1 : 0,
          ],
        )
      ).rows[0].id,
    )

  it("searches only owned messages in the current business and treats wildcards literally", async () => {
    const f = await fixture(),
      foreign = await fixture()
    const own = await chat(f.scope, "Planning", [
      { role: "user", text: "hello" },
      { role: "agent", text: "x".repeat(600) + "budget decision" },
    ])
    const archived = await chat(f.scope, "Budget archived")
    await pool.query(
      "UPDATE agent_conversations SET user_archived_at=now() WHERE id=$1",
      [archived],
    )
    const helper = await chat(f.scope, "Budget helper", undefined, f.current)
    const expired = await chat(f.scope, "Budget expired")
    await pool.query(
      "UPDATE agent_conversations SET expires_at=now()-interval '1 second' WHERE id=$1",
      [expired],
    )
    await chat(foreign.scope, "Budget foreign")
    const otherBusiness = String(
      (
        await pool.query(
          "INSERT INTO businesses(account_id,name) VALUES($1,'TEST elsewhere') RETURNING id",
          [f.scope.accountId],
        )
      ).rows[0].id,
    )
    const elsewhere = await chat(
      { ...f.scope, businessId: otherBusiness },
      "Budget other business",
    )
    await pool.query(
      "INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",
      [f.scope.accountId, foreign.scope.userId],
    )
    const otherMember = await chat(
      { ...f.scope, userId: foreign.scope.userId },
      "Budget another member",
    )
    for (const hidden of [elsewhere, otherMember]) {
      expect(
        (
          await run(
            readSessionHistory(f.scope, f.current, { sessionId: hidden }),
          )
        ).data,
      ).toMatchObject({ refused: "NOT_FOUND" })
      expect(
        (
          await run(
            readSessionMessage(f.scope, f.current, {
              sessionId: hidden,
              messageIndex: 0,
              revision: 4,
            }),
          )
        ).data,
      ).toMatchObject({ refused: "NOT_FOUND" })
      expect(
        (
          await run(
            organizeSession(f.scope, f.current, {
              action: "archive",
              sessionId: hidden,
            }),
          )
        ).data,
      ).toMatchObject({ refused: "NOT_FOUND" })
    }
    const found = searchData(
      await run(searchSessions(f.scope, f.current, { query: "BUDGET" })),
    )
    expect(found.sessions).toHaveLength(1)
    expect(found.sessions[0]).toMatchObject({
      sessionId: own,
      source: "agent",
      messageIndex: 1,
      snippet: expect.stringContaining("budget decision"),
    })
    expect(found.sessions[0]?.snippet.length).toBeLessThanOrEqual(320)
    const all = searchData(
      await run(
        searchSessions(f.scope, f.current, {
          query: "budget",
          includeArchived: true,
          includeHelpers: true,
        }),
      ),
    )
    expect(new Set(all.sessions.map((s) => s.sessionId))).toEqual(
      new Set([own, archived, helper]),
    )
    const literal = await chat(f.scope, "Literal", [
      { role: "user", text: "A literal _% marker" },
    ])
    expect(
      searchData(
        await run(searchSessions(f.scope, f.current, { query: "_%" })),
      ).sessions.map((s) => s.sessionId),
    ).toEqual([literal])
    expect(
      searchData(
        await run(
          searchSessions(f.scope, f.current, { query: "%' OR 1=1 --" }),
        ),
      ).sessions,
    ).toEqual([])
    const apostrophe = await chat(f.scope, "Today's decision")
    expect(
      searchData(
        await run(searchSessions(f.scope, f.current, { query: "today’s" })),
      ).sessions.map((s) => s.sessionId),
    ).toEqual([apostrophe])
  })

  it("continues past an empty search window and preserves microsecond cursors", async () => {
    const f = await fixture()
    await pool.query(
      `INSERT INTO agent_conversations(account_id,user_id,business_id,archived_at,last_reply,messages,updated_at)
      SELECT $1,$2,$3,now(),jsonb_build_object('title','Routine '||i),jsonb_build_array(jsonb_build_object('role','user','text',CASE WHEN i=128 THEN 'older needle' ELSE 'ordinary note' END)),now()-i*interval '1 microsecond'
      FROM generate_series(0,128) AS i`,
      [f.scope.accountId, f.scope.userId, f.scope.businessId],
    )
    const first = searchData(
      await run(searchSessions(f.scope, f.current, { query: "older needle" })),
    )
    expect(first.sessions).toEqual([])
    expect(first.exhausted).toBe(false)
    expect(first.nextCursor).not.toBeNull()
    if (!first.nextCursor) throw Error("Missing search continuation")
    const older = searchData(
      await run(
        searchSessions(f.scope, f.current, {
          query: "older needle",
          before: first.nextCursor,
        }),
      ),
    )
    expect(older.sessions).toHaveLength(1)
    expect(older.exhausted).toBe(true)
    const a = searchData(
      await run(
        searchSessions(f.scope, f.current, { query: "Routine", limit: 3 }),
      ),
    )
    if (!a.nextCursor) throw Error("Missing search page")
    const b = searchData(
      await run(
        searchSessions(f.scope, f.current, {
          query: "Routine",
          limit: 3,
          before: a.nextCursor,
        }),
      ),
    )
    expect(a.sessions.map((s) => s.title)).toEqual([
      "Routine 0",
      "Routine 1",
      "Routine 2",
    ])
    expect(b.sessions.map((s) => s.title)).toEqual([
      "Routine 3",
      "Routine 4",
      "Routine 5",
    ])
    expect(
      new Set([...a.sessions, ...b.sessions].map((s) => s.sessionId)).size,
    ).toBe(6)
  })

  it("pages within the total text budget, excludes private metadata, and refuses changed histories", async () => {
    const f = await fixture(),
      messages = Array.from({ length: 12 }, (_, i) => ({
        role: i % 2 ? "agent" : "user",
        text: String(i).padStart(2, "0") + "x".repeat(3998),
        attachments: [{ bytes: "TEST-opaque-file-bytes" }],
        inference: { private: "TEST-hidden-model-trace" },
      }))
    const id = await chat(f.scope, "Long notes", messages)
    const a = pageData(
      await run(
        readSessionHistory(f.scope, f.current, {
          sessionId: id,
          limit: 20,
          maxChars: 4000,
        }),
      ),
    )
    expect(a.untrustedMessages.map((m) => m.messageIndex)).toEqual([
      8, 9, 10, 11,
    ])
    expect(a.untrustedMessages.reduce((n, m) => n + m.text.length, 0)).toBe(
      16000,
    )
    expect(JSON.stringify(a)).not.toContain("TEST-")
    if (!a.nextPage) throw Error("Missing history page")
    const b = pageData(
      await run(
        readSessionHistory(f.scope, f.current, {
          sessionId: id,
          limit: 20,
          maxChars: 4000,
          page: a.nextPage,
        }),
      ),
    )
    expect(b.untrustedMessages.map((m) => m.messageIndex)).toEqual([4, 5, 6, 7])
    if (!b.nextPage) throw Error("Missing older history page")
    const c = pageData(
      await run(
        readSessionHistory(f.scope, f.current, {
          sessionId: id,
          limit: 20,
          maxChars: 4000,
          page: b.nextPage,
        }),
      ),
    )
    expect(c.untrustedMessages.map((m) => m.messageIndex)).toEqual([0, 1, 2, 3])
    expect(c.nextPage).toBeNull()
    await pool.query(
      "UPDATE agent_conversations SET revision=revision+1 WHERE id=$1",
      [id],
    )
    expect(
      (
        await run(
          readSessionHistory(f.scope, f.current, {
            sessionId: id,
            page: a.nextPage,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "STALE_HISTORY" })
    expect(
      (
        await run(
          readSessionMessage(f.scope, f.current, {
            sessionId: id,
            messageIndex: 8,
            revision: a.revision,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "STALE_HISTORY" })
  })

  it("reads the rest of a long message without splitting Unicode or returning its attachments", async () => {
    const f = await fixture(),
      text = "a".repeat(199) + "😀" + "b".repeat(500),
      id = await chat(f.scope, "Unicode", [
        { role: "agent", text, attachments: [{ token: "TEST-private-file" }] },
      ])
    const page = pageData(
      await run(
        readSessionHistory(f.scope, f.current, {
          sessionId: id,
          maxChars: 200,
        }),
      ),
    )
    expect(page.untrustedMessages[0]).toMatchObject({
      text: "a".repeat(199),
      truncated: true,
    })
    let offset: number | null = 0,
      joined = ""
    while (offset !== null) {
      const reply = await run(
        readSessionMessage(f.scope, f.current, {
          sessionId: id,
          messageIndex: 0,
          revision: 4,
          textOffset: offset,
          maxChars: 200,
        }),
      )
      const part = Schema.decodeUnknownSync(
        Schema.Struct({
          untrustedText: Schema.String,
          nextTextOffset: Schema.NullOr(Schema.NonNegativeInt),
        }),
      )(reply.data)
      joined += part.untrustedText
      offset = part.nextTextOffset
      expect(JSON.stringify(reply)).not.toContain("TEST-private-file")
    }
    expect(joined).toBe(text)
    expect(
      (
        await run(
          readSessionMessage(f.scope, f.current, {
            sessionId: id,
            messageIndex: 0,
            revision: 4,
            textOffset: 200,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "INVALID_PAGE" })
    expect(
      (
        await run(
          readSessionMessage(f.scope, f.current, {
            sessionId: id,
            messageIndex: 9,
            revision: 4,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "INVALID_PAGE" })
  })

  it("renames, archives and restores idempotently while preserving messages and chronology", async () => {
    const f = await fixture(),
      id = await chat(f.scope, "Original")
    await pool.query(
      "UPDATE agent_conversations SET task_title='Legacy root title' WHERE id=$1",
      [id],
    )
    const before = (
      await pool.query(
        "SELECT messages,updated_at,permission_mode,revision FROM agent_conversations WHERE id=$1",
        [id],
      )
    ).rows[0]
    for (let i = 0; i < 2; i++)
      expect(
        (
          await run(
            organizeSession(f.scope, f.current, {
              action: "rename",
              sessionId: id,
              title: "Planning notes",
            }),
          )
        ).data,
      ).toMatchObject({ title: "Planning notes", messagesChanged: false })
    expect(
      (await run(listConversations(f.scope))).find((c) => c.id === id)?.title,
    ).toBe("Planning notes")
    await run(
      organizeSession(f.scope, f.current, { action: "archive", sessionId: id }),
    )
    const archived = (
      await pool.query(
        "SELECT user_archived_at FROM agent_conversations WHERE id=$1",
        [id],
      )
    ).rows[0].user_archived_at
    await run(
      organizeSession(f.scope, f.current, { action: "archive", sessionId: id }),
    )
    expect(
      (
        await pool.query(
          "SELECT user_archived_at FROM agent_conversations WHERE id=$1",
          [id],
        )
      ).rows[0].user_archived_at,
    ).toEqual(archived)
    expect(
      (await run(listConversations(f.scope, true))).map((c) => c.id),
    ).toContain(id)
    for (let i = 0; i < 2; i++)
      await run(
        organizeSession(f.scope, f.current, {
          action: "restore",
          sessionId: id,
        }),
      )
    const after = (
      await pool.query(
        "SELECT messages,updated_at,permission_mode,revision FROM agent_conversations WHERE id=$1",
        [id],
      )
    ).rows[0]
    expect(after).toEqual(before)
    expect((await run(listConversations(f.scope))).map((c) => c.id)).toContain(
      id,
    )
  })

  it("refuses current, active, queued, foreign and helper chats, and enforces the caller's stored mode", async () => {
    const f = await fixture(),
      foreign = await fixture(),
      id = await chat(f.scope, "Idle"),
      other = await chat(foreign.scope, "Foreign")
    expect(
      (
        await run(
          organizeSession(f.scope, f.current, {
            action: "archive",
            sessionId: f.current,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "CURRENT_SESSION" })
    expect(
      (
        await run(
          organizeSession(f.scope, f.current, {
            action: "archive",
            sessionId: other,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "NOT_FOUND" })
    await pool.query(
      "UPDATE agent_conversations SET lease_until=now()+interval '1 minute' WHERE id=$1",
      [id],
    )
    expect(
      (
        await run(
          organizeSession(f.scope, f.current, {
            action: "archive",
            sessionId: id,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "BUSY" })
    await pool.query(
      "UPDATE agent_conversations SET lease_until=NULL WHERE id=$1",
      [id],
    )
    const job = randomUUID()
    await pool.query(
      "INSERT INTO agent_request_jobs(request_id,account_id,user_id,business_id,conversation_id,payload,digest) VALUES($1,$2,$3,$4,$5,'{}','TEST')",
      [job, f.scope.accountId, f.scope.userId, f.scope.businessId, id],
    )
    expect(
      (
        await run(
          organizeSession(f.scope, f.current, {
            action: "archive",
            sessionId: id,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "BUSY" })
    await pool.query("DELETE FROM agent_request_jobs WHERE request_id=$1", [
      job,
    ])
    const child = await chat(f.scope, "Helper", undefined, id)
    await pool.query(
      "UPDATE agent_conversations SET lease_until=now()+interval '1 minute' WHERE id=$1",
      [child],
    )
    expect(
      (
        await run(
          organizeSession(f.scope, f.current, {
            action: "archive",
            sessionId: id,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "BUSY" })
    expect(
      (
        await run(
          organizeSession(f.scope, f.current, {
            action: "archive",
            sessionId: child,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "NOT_FOUND" })
    expect(
      (
        await run(
          organizeSession(f.scope, child, { action: "archive", sessionId: id }),
        )
      ).data,
    ).toMatchObject({ refused: "NOT_ALLOWED" })
    await pool.query(
      "UPDATE agent_conversations SET permission_mode='READ_ONLY' WHERE id=$1",
      [f.current],
    )
    expect(
      (
        await run(
          organizeSession(f.scope, f.current, {
            action: "rename",
            sessionId: id,
            title: "Denied",
          }),
        )
      ).data,
    ).toMatchObject({ refused: "NOT_ALLOWED" })
    expect(
      (
        await pool.query(
          "SELECT user_archived_at,last_reply->>'title' AS title FROM agent_conversations WHERE id=$1",
          [id],
        )
      ).rows[0],
    ).toEqual({ user_archived_at: null, title: "Idle" })
  })

  it("stops reading and organizing after membership is revoked or the business is archived", async () => {
    const f = await fixture(),
      id = await chat(f.scope, "Membership boundary")
    await pool.query(
      "DELETE FROM account_users WHERE account_id=$1 AND user_id=$2",
      [f.scope.accountId, f.scope.userId],
    )
    expect(
      searchData(
        await run(searchSessions(f.scope, f.current, { query: "boundary" })),
      ).sessions,
    ).toEqual([])
    expect(
      (await run(readSessionHistory(f.scope, f.current, { sessionId: id })))
        .data,
    ).toMatchObject({ refused: "NOT_FOUND" })
    expect(
      (
        await run(
          organizeSession(f.scope, f.current, {
            action: "archive",
            sessionId: id,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "NOT_ALLOWED" })
    const g = await fixture(),
      gid = await chat(g.scope, "Archived business boundary")
    await pool.query("UPDATE businesses SET archived_at=now() WHERE id=$1", [
      g.scope.businessId,
    ])
    expect(
      searchData(
        await run(searchSessions(g.scope, g.current, { query: "boundary" })),
      ).sessions,
    ).toEqual([])
    expect(
      (
        await run(
          readSessionMessage(g.scope, g.current, {
            sessionId: gid,
            messageIndex: 0,
            revision: 4,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "NOT_FOUND" })
    expect(
      (
        await run(
          organizeSession(g.scope, g.current, {
            action: "archive",
            sessionId: gid,
          }),
        )
      ).data,
    ).toMatchObject({ refused: "NOT_ALLOWED" })
  })
  it("keeps setup's private drafting conversations outside history tools", async () => {
    const f = await fixture(),
      id = await chat(f.scope, "Setup secret instructions")
    await pool.query(
      "INSERT INTO business_setups(account_id,business_id,started_by_user_id,website_url,website_host,draft_conversation_id) VALUES($1,$2,$3,'https://example.test','example.test',$4)",
      [f.scope.accountId, f.scope.businessId, f.scope.userId, id],
    )
    expect(
      searchData(
        await run(searchSessions(f.scope, f.current, { query: "secret" })),
      ).sessions,
    ).toEqual([])
    expect(
      (await run(readSessionHistory(f.scope, f.current, { sessionId: id })))
        .data,
    ).toMatchObject({ refused: "NOT_FOUND" })
    expect(
      (
        await run(
          organizeSession(f.scope, f.current, {
            action: "rename",
            sessionId: id,
            title: "Denied",
          }),
        )
      ).data,
    ).toMatchObject({ refused: "NOT_FOUND" })
  })
})
