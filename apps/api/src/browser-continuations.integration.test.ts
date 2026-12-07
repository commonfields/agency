import { readFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { afterAll, afterEach, describe, it, expect } from "vitest"
import { ConfigProvider, Effect, Layer, Redacted } from "effect"
import { SqlClient } from "@effect/sql"
import { PgClient } from "@effect/sql-pg"
import { HttpApp } from "@effect/platform"
import { AuthRepositoryLive } from "@openrecord/db"
import pg from "pg"
import {
  cancelBrowserContinuation,
  dispatchBrowserContinuations,
} from "./browser-continuations.js"
import { startQueuedMessages } from "./agent-request-queue.js"
import { MAX_QUEUED } from "./agent-queue-limits.js"
import { browserServiceApi, decideBrowserAction } from "./browser-service.js"
import { browserBinding, browserCipher, browserHash } from "./browser-queue.js"
import { requireSession } from "./router.js"
const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip
suite("browser chat continuations (real PostgreSQL, no model calls)", () => {
  const pool = new pg.Pool({ connectionString: url }),
    db = PgClient.layer({ url: Redacted.make(url) })
  const config = ConfigProvider.fromMap(
    new Map([
      ["SESSION_SECRET", "TEST-browser-approval-key-1234567890123456789"],
    ]),
  )
  const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    Effect.runPromise(
      effect.pipe(Effect.provide(db), Effect.withConfigProvider(config)),
    )
  const layer = AuthRepositoryLive.pipe(Layer.provideMerge(db))
  const accounts: string[] = []
  const web = HttpApp.toWebHandlerLayer(
    browserServiceApi((run) =>
      Effect.flatMap(requireSession, ({ session }) => run(session)).pipe(
        Effect.withConfigProvider(config),
      ),
    ),
    layer,
  )
  afterAll(async () => {
    await web.dispose()
    await pool.end()
  })
  afterEach(async () => {
    await pool.query("DELETE FROM browser_host")
    if (accounts.length)
      await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
        accounts.splice(0),
      ])
  })
  const fixture = async () => {
    const accountId = (
      await pool.query(
        "INSERT INTO accounts(name) VALUES('TEST browser approvals') RETURNING id",
      )
    ).rows[0].id as string
    accounts.push(accountId)
    const userId = (
      await pool.query(
        "INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id",
        [`browser-${randomUUID()}@example.test`],
      )
    ).rows[0].id as string
    await pool.query(
      "INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",
      [accountId, userId],
    )
    const businessId = (
      await pool.query(
        "INSERT INTO businesses(account_id,name) VALUES($1,'TEST browser') RETURNING id",
        [accountId],
      )
    ).rows[0].id as string
    const session = randomUUID()
    await pool.query(
      "INSERT INTO sessions(account_id,user_id,token_digest,expires_at) VALUES($1,$2,encode(sha256(convert_to($3,'UTF8')),'hex'),now()+interval '1 hour')",
      [accountId, userId, session],
    )
    const conversationId = String(
      (
        await pool.query(
          "INSERT INTO agent_conversations(account_id,user_id,business_id) VALUES($1,$2,$3) RETURNING id",
          [accountId, userId, businessId],
        )
      ).rows[0].id,
    )
    const requestId = randomUUID(),
      selection = {
        instanceId: randomUUID(),
        model: "TEST-original-model",
        reasoningEffort: "high",
      }
    const payload = {
      message: "Check the signup page",
      requestId,
      conversationId,
      revision: 0,
      selection,
      style: "concise",
    }
    await pool.query(
      "INSERT INTO agent_request_jobs(request_id,account_id,user_id,business_id,conversation_id,payload,digest,status,finished_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,'COMPLETED',now())",
      [
        requestId,
        accountId,
        userId,
        businessId,
        conversationId,
        JSON.stringify(payload),
        "a".repeat(64),
      ],
    )
    return {
      accountId,
      userId,
      businessId,
      session,
      conversationId,
      requestId,
      selection,
    }
  }

  const prepared = async (
    f: Awaited<ReturnType<typeof fixture>>,
    bound = true,
  ) => {
    const id = randomUUID(),
      payload = {
        ...(bound
          ? {
              continuation: {
                conversationId: f.conversationId,
                requestId: f.requestId,
                title: "Signup check",
                selection: f.selection,
                style: "concise",
              },
            }
          : {}),
        name: "browser_evaluate",
        input: { expression: "document.title" },
        binding: {
          sessionId: randomUUID(),
          tabId: "12345678",
          generation: 1,
          url: "https://example.com",
          digest: "b".repeat(64),
        },
      }
    const hash = browserHash(payload),
      cipher = await run(browserCipher)
    await pool.query(
      "INSERT INTO browser_actions(id,account_id,user_id,business_id,request_hash,payload_ciphertext) VALUES($1,$2,$3,$4,$5,$6)",
      [
        id,
        f.accountId,
        f.userId,
        f.businessId,
        hash,
        cipher.encrypt(payload, browserBinding(f, id)),
      ],
    )
    return { id, hash }
  }
  const finish = async (id: string, status = "DONE") => {
    await pool.query(
      "UPDATE browser_actions SET status=$2,finished_at=now() WHERE id=$1",
      [id, status],
    )
    await pool.query(
      "UPDATE browser_commands SET status='DONE',finished_at=now() WHERE id=$1",
      [id],
    )
  }
  const state = async (id: string) =>
    (
      await pool.query(
        "SELECT status,reason FROM browser_chat_continuations WHERE id=$1",
        [id],
      )
    ).rows[0]
  const queue = async (f: Awaited<ReturnType<typeof fixture>>) =>
    (
      await pool.query(
        "SELECT id,payload FROM agent_queued_messages WHERE conversation_id=$1 ORDER BY sort",
        [f.conversationId],
      )
    ).rows
  const post = (
    f: Awaited<ReturnType<typeof fixture>>,
    command: unknown,
    origin?: string,
  ) =>
    web.handler(
      new Request(
        `http://localhost/api/businesses/${f.businessId}/browser/commands`,
        {
          method: "POST",
          headers: {
            cookie: `or_session=${f.session}`,
            "content-type": "application/json",
            ...(origin ? { origin } : {}),
          },
          body: JSON.stringify({ id: randomUUID(), command }),
        },
      ),
    )
  it("expires waiting requests and rejects cross-chat database bindings", async () => {
    const f = await fixture(),
      other = await fixture(),
      a = await prepared(f)
    const insert = (
      conversationId: string,
      sourceRequestId: string,
      expired = false,
    ) =>
      pool.query(
        "INSERT INTO browser_chat_continuations(id,account_id,user_id,business_id,conversation_id,source_request_id,request_hash,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,now()+($8::int * interval '1 second'))",
        [
          a.id,
          f.accountId,
          f.userId,
          f.businessId,
          conversationId,
          sourceRequestId,
          a.hash,
          expired ? -1 : 3600,
        ],
      )
    await expect(insert(other.conversationId, other.requestId)).rejects.toThrow(
      "outside its source chat",
    )
    await insert(f.conversationId, f.requestId, true)
    expect(await run(dispatchBrowserContinuations)).toBe(0)
    expect(await state(a.id)).toMatchObject({
      status: "SKIPPED",
      reason: "EXPIRED",
    })
    expect(await queue(f)).toEqual([])
    await expect(
      pool.query(
        "UPDATE browser_chat_continuations SET conversation_id=$2 WHERE id=$1",
        [a.id, other.conversationId],
      ),
    ).rejects.toThrow("immutable")
  })
  it("does not add a turn without explicit continuation consent and a bound source", async () => {
    const f = await fixture(),
      a = await prepared(f, false)
    await expect(
      run(decideBrowserAction(f, a.id, a.hash, true, true)),
    ).rejects.toThrow("CONFLICT")
    expect(
      (
        await pool.query("SELECT status FROM browser_actions WHERE id=$1", [
          a.id,
        ])
      ).rows[0].status,
    ).toBe("PENDING")
    expect(await state(a.id)).toBeUndefined()
    await run(decideBrowserAction(f, a.id, a.hash, true))
    await finish(a.id)
    expect(await run(dispatchBrowserContinuations)).toBe(0)
    expect(await queue(f)).toEqual([])
  })
  it("hands one continuation to the correct chat after the attempt, preserving its model and style", async () => {
    const f = await fixture(),
      a = await prepared(f)
    const results = await Promise.all([
      run(decideBrowserAction(f, a.id, a.hash, true, true)),
      run(decideBrowserAction(f, a.id, a.hash, true, true)),
    ])
    expect(results.every((r) => r.continuationRequested)).toBe(true)
    expect(await state(a.id)).toMatchObject({ status: "WAITING" })
    expect(await run(dispatchBrowserContinuations)).toBe(0)
    expect(await queue(f)).toEqual([])
    await finish(a.id)
    const dispatched = await Promise.all([
      run(dispatchBrowserContinuations),
      run(dispatchBrowserContinuations),
    ])
    expect(dispatched.reduce((a, b) => a + b, 0)).toBe(1)
    const rows = await queue(f)
    expect(rows).toHaveLength(1)
    expect(rows[0].payload).toMatchObject({
      selection: f.selection,
      style: "concise",
      message: expect.stringContaining(a.id),
    })
    expect(rows[0].payload.message).toContain("Do not repeat")
    expect(await state(a.id)).toMatchObject({ status: "QUEUED" })
    await expect(
      pool.query(
        "UPDATE browser_chat_continuations SET status='WAITING',queued_message_id=NULL,finished_at=NULL WHERE id=$1",
        [a.id],
      ),
    ).rejects.toThrow(/cannot replay/)
    await run(startQueuedMessages(f.conversationId))
    expect(await queue(f)).toEqual([])
    expect(
      (
        await pool.query(
          "SELECT payload FROM agent_request_jobs WHERE conversation_id=$1 AND request_id<>$2",
          [f.conversationId, f.requestId],
        )
      ).rows,
    ).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({
          selection: f.selection,
          style: "concise",
        }),
      }),
    ])
    expect(await run(dispatchBrowserContinuations)).toBe(0)
    expect(
      Number(
        (
          await pool.query(
            "SELECT count(*) FROM browser_commands WHERE id=$1",
            [a.id],
          )
        ).rows[0].count,
      ),
    ).toBe(1)
    const migration = await readFile(
      new URL(
        "../../../packages/db/migrations/0143_browser_chat_continuations.sql",
        import.meta.url,
      ),
      "utf8",
    )
    await pool.query(migration)
    await pool.query(migration)
    expect(await state(a.id)).toMatchObject({ status: "QUEUED" })
  })
  it("enforces the owner, exact hash and origin; cancelling only the continuation preserves the approved browser attempt", async () => {
    const f = await fixture(),
      other = await fixture(),
      a = await prepared(f)
    await expect(
      run(decideBrowserAction(other, a.id, a.hash, true, true)),
    ).rejects.toThrow("NOT_FOUND")
    await expect(
      run(decideBrowserAction(f, a.id, "0".repeat(64), true, true)),
    ).rejects.toThrow("CONFLICT")
    expect(
      (
        await post(
          f,
          { kind: "APPROVE", actionId: a.id, hash: a.hash, continueChat: true },
          "https://evil.example",
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await post(f, {
          kind: "APPROVE",
          actionId: a.id,
          hash: a.hash,
          continueChat: true,
        })
      ).status,
    ).toBe(200)
    expect(await run(cancelBrowserContinuation(other, a.id))).toBe(false)
    expect(
      (await post(f, { kind: "CANCEL_CONTINUATION", actionId: a.id })).status,
    ).toBe(200)
    expect(await state(a.id)).toMatchObject({ status: "CANCELLED" })
    expect(
      (
        await pool.query("SELECT status FROM browser_actions WHERE id=$1", [
          a.id,
        ])
      ).rows[0].status,
    ).toBe("QUEUED")
    await finish(a.id)
    expect(await run(dispatchBrowserContinuations)).toBe(0)
    expect(await queue(f)).toEqual([])
    await expect(
      run(decideBrowserAction(f, a.id, a.hash, true, true)),
    ).rejects.toThrow("CONFLICT")
  })
  it("skips archived or failed sources and refuses workflow-controlled source requests", async () => {
    const f = await fixture(),
      a = await prepared(f)
    await pool.query(
      "UPDATE agent_request_jobs SET continuation_policy='REVIEW' WHERE request_id=$1",
      [f.requestId],
    )
    await expect(
      run(decideBrowserAction(f, a.id, a.hash, true, true)),
    ).rejects.toThrow("CONFLICT")
    const archived = await fixture(),
      archivedAction = await prepared(archived)
    await run(
      decideBrowserAction(
        archived,
        archivedAction.id,
        archivedAction.hash,
        true,
        true,
      ),
    )
    await pool.query(
      "UPDATE agent_conversations SET user_archived_at=now() WHERE id=$1",
      [archived.conversationId],
    )
    expect(await run(dispatchBrowserContinuations)).toBe(0)
    expect(await state(archivedAction.id)).toMatchObject({
      status: "SKIPPED",
      reason: "SOURCE_UNAVAILABLE",
    })
    const g = await fixture(),
      b = await prepared(g)
    await run(decideBrowserAction(g, b.id, b.hash, true, true))
    await pool.query(
      "UPDATE agent_request_jobs SET status='FAILED' WHERE request_id=$1",
      [g.requestId],
    )
    await run(dispatchBrowserContinuations)
    expect(await state(b.id)).toMatchObject({
      status: "SKIPPED",
      reason: "SOURCE_UNAVAILABLE",
    })
    expect(await queue(g)).toEqual([])
  })
  it("continues only to inspect an uncertain attempt, without resending the browser command", async () => {
    const f = await fixture(),
      a = await prepared(f),
      host = randomUUID()
    await run(decideBrowserAction(f, a.id, a.hash, true, true))
    await pool.query(
      "INSERT INTO browser_host(id,owner,lease_until) VALUES(1,$1,now()+interval '1 minute')",
      [host],
    )
    await pool.query(
      "UPDATE browser_commands SET status='RUNNING',host_id=$2 WHERE id=$1",
      [a.id, host],
    )
    await pool.query(
      "UPDATE browser_actions SET status='RUNNING' WHERE id=$1",
      [a.id],
    )
    expect(await run(dispatchBrowserContinuations)).toBe(0)
    await pool.query(
      "UPDATE browser_host SET lease_until=now()-interval '1 minute'",
    )
    expect(await run(dispatchBrowserContinuations)).toBe(1)
    expect(
      (
        await pool.query("SELECT status FROM browser_actions WHERE id=$1", [
          a.id,
        ])
      ).rows[0].status,
    ).toBe("UNKNOWN")
    expect((await queue(f))[0].payload.message).toContain(
      "Approval is not proof",
    )
    expect(
      Number(
        (
          await pool.query(
            "SELECT count(*) FROM browser_commands WHERE id=$1",
            [a.id],
          )
        ).rows[0].count,
      ),
    ).toBe(1)
    expect(await run(dispatchBrowserContinuations)).toBe(0)
  })
  it("waits for queue capacity and respects a held chat queue", async () => {
    const f = await fixture(),
      a = await prepared(f)
    await run(decideBrowserAction(f, a.id, a.hash, true, true))
    await finish(a.id)
    for (let n = 0; n < MAX_QUEUED; n++)
      await pool.query(
        "INSERT INTO agent_queued_messages(account_id,user_id,conversation_id,sort,payload) VALUES($1,$2,$3,$4,$5::jsonb)",
        [
          f.accountId,
          f.userId,
          f.conversationId,
          n,
          JSON.stringify({ message: `TEST queued ${n}` }),
        ],
      )
    expect(await run(dispatchBrowserContinuations)).toBe(0)
    expect(await state(a.id)).toMatchObject({ status: "WAITING" })
    await pool.query(
      "DELETE FROM agent_queued_messages WHERE id=(SELECT id FROM agent_queued_messages WHERE conversation_id=$1 ORDER BY sort DESC LIMIT 1)",
      [f.conversationId],
    )
    await pool.query(
      "UPDATE agent_conversations SET queue_held_at=now() WHERE id=$1",
      [f.conversationId],
    )
    expect(await run(dispatchBrowserContinuations)).toBe(1)
    expect(await queue(f)).toHaveLength(MAX_QUEUED)
    expect(await run(startQueuedMessages(f.conversationId))).toEqual([])
    expect((await queue(f)).some((row) => row.id === a.id)).toBe(true)
  })
})
