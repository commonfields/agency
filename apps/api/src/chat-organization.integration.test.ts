import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { afterAll, describe, expect, it } from "vitest"
import { Effect, Layer, Redacted, Schema } from "effect"
import { PgClient } from "@effect/sql-pg"
import { HttpApp } from "@effect/platform"
import { AuthRepositoryLive } from "@openrecord/db"
import pg from "pg"
import { requireSession } from "./router.js"
import { chatOrganizationApi } from "./chat-organization.js"
const url = process.env["TEST_DATABASE_URL"] ?? ""
;(url ? describe : describe.skip)(
  "personal chat organization (disposable PostgreSQL, no models)",
  () => {
    const pool = new pg.Pool({ connectionString: url }),
      accounts: string[] = []
    const layer = AuthRepositoryLive.pipe(
      Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })),
    )
    const web = HttpApp.toWebHandlerLayer(
      chatOrganizationApi((run) =>
        Effect.flatMap(requireSession, ({ session }) => run(session)),
      ),
      layer,
    )
    afterAll(async () => {
      await web.dispose()
      await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
        accounts,
      ])
      await pool.end()
    })
    const fixture = async (account?: string) => {
      const accountId =
        account ??
        String(
          (
            await pool.query(
              "INSERT INTO accounts(name) VALUES('TEST chat organization') RETURNING id",
            )
          ).rows[0].id,
        )
      if (!account) accounts.push(accountId)
      const userId = String(
        (
          await pool.query(
            "INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id",
            [`chat-org-${randomUUID()}@example.test`],
          )
        ).rows[0].id,
      )
      await pool.query(
        "INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",
        [accountId, userId],
      )
      const businessId = String(
        (
          await pool.query(
            "INSERT INTO businesses(account_id,name) VALUES($1,'TEST organization') RETURNING id",
            [accountId],
          )
        ).rows[0].id,
      )
      const token = randomUUID()
      await pool.query(
        "INSERT INTO sessions(account_id,user_id,token_digest,expires_at) VALUES($1,$2,encode(sha256(convert_to($3,'UTF8')),'hex'),now()+interval '1 hour')",
        [accountId, userId, token],
      )
      return { accountId, userId, businessId, token }
    }
    type Fixture = Awaited<ReturnType<typeof fixture>>
    const chat = async (f: Fixture, revision = 2) =>
      String(
        (
          await pool.query(
            "INSERT INTO agent_conversations(account_id,user_id,business_id,messages,revision,read_through_revision,archived_at,expires_at) VALUES($1,$2,$3,$4::jsonb,$5,$5,now(),now()+interval '29 days') RETURNING id",
            [
              f.accountId,
              f.userId,
              f.businessId,
              JSON.stringify([
                { role: "user", text: "TEST ask" },
                { role: "agent", text: "TEST answer" },
              ]),
              revision,
            ],
          )
        ).rows[0].id,
      )
    const call = (
      f: Fixture | undefined,
      path = "/api/chat-workspace",
      body?: unknown,
      origin?: string,
    ) =>
      web.handler(
        new Request("http://localhost" + path, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            ...(f ? { cookie: `or_session=${f.token}` } : {}),
            "content-type": "application/json",
            ...(origin ? { origin } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      )
    const command = (f: Fixture, body: unknown, origin?: string) =>
      call(f, "/api/chat-workspace/commands", body, origin)
    const workspace = async (f: Fixture, status = "ALL") => {
      const response = await call(f, `/api/chat-workspace?status=${status}`)
      expect(response.status).toBe(200)
      return Schema.decodeUnknownSync(
        Schema.Struct({
          wakeAfterMs: Schema.NullOr(Schema.Number),
          conversations: Schema.Array(Schema.Struct({ id: Schema.String })),
          preferences: Schema.Struct({
            revision: Schema.Number,
            orderInitialized: Schema.Boolean,
            orderedIds: Schema.Array(Schema.String),
            snoozePresets: Schema.Array(Schema.Number),
            views: Schema.Array(
              Schema.Struct({
                id: Schema.String,
                name: Schema.String,
                status: Schema.String,
                businessId: Schema.NullOr(Schema.String),
              }),
            ),
          }),
        }),
      )(await response.json())
    }
    const organization = async (id: string) =>
      (
        await pool.query(
          "SELECT revision,read_through_revision,organization_revision,manually_unread,snoozed_until,lease_id,messages FROM agent_conversations WHERE id=$1",
          [id],
        )
      ).rows[0]
    it("enforces authentication, origin, membership and actor isolation", async () => {
      const f = await fixture(),
        peer = await fixture(f.accountId),
        other = await fixture(),
        id = await chat(f)
      expect((await call(undefined)).status).toBe(401)
      for (const actor of [peer, other])
        expect(
          (await command(actor, { kind: "UNREAD", id, expectedRevision: 0 }))
            .status,
        ).toBe(404)
      expect(
        (
          await command(
            f,
            { kind: "UNREAD", id, expectedRevision: 0 },
            "https://evil.test",
          )
        ).status,
      ).toBe(403)
      expect(
        (
          await command(f, {
            kind: "UNREAD",
            id,
            expectedRevision: 0,
            userId: peer.userId,
          })
        ).status,
      ).toBe(422)
      expect(
        (await call(other, `/api/chat-workspace?businessId=${f.businessId}`))
          .status,
      ).toBe(404)
      expect(
        (await command(f, { kind: "UNREAD", id, expectedRevision: 0 })).status,
      ).toBe(200)
      expect((await workspace(peer)).conversations).toEqual([])
      await pool.query(
        "DELETE FROM account_users WHERE account_id=$1 AND user_id=$2",
        [f.accountId, f.userId],
      )
      expect((await call(f)).status).toBe(401)
    })
    it("never marks a newer response read and rejects stale manual changes", async () => {
      const f = await fixture(),
        id = await chat(f)
      await pool.query(
        "UPDATE agent_conversations SET revision=3 WHERE id=$1",
        [id],
      )
      expect((await workspace(f, "UNREAD")).conversations).toHaveLength(1)
      const races = await Promise.all([
        command(f, {
          kind: "READ",
          id,
          throughRevision: 2,
          expectedRevision: 0,
        }),
        command(f, { kind: "UNREAD", id, expectedRevision: 0 }),
      ])
      expect(races.map((r) => r.status).sort()).toEqual([200, 409])
      expect((await workspace(f, "UNREAD")).conversations).toHaveLength(1)
      expect(
        (
          await command(f, {
            kind: "READ",
            id,
            throughRevision: 3,
            expectedRevision: 1,
          })
        ).status,
      ).toBe(200)
      expect((await workspace(f, "UNREAD")).conversations).toEqual([])
      expect(
        (await command(f, { kind: "UNREAD", id, expectedRevision: 2 })).status,
      ).toBe(200)
      expect((await workspace(f, "UNREAD")).conversations).toHaveLength(1)
      expect(
        (
          await command(f, {
            kind: "READ",
            id,
            throughRevision: 999,
            expectedRevision: 3,
          })
        ).status,
      ).toBe(200)
      expect((await organization(id)).read_through_revision).toBe(3)
      expect((await organization(id)).revision).toBe(3)
    })
    it("hides snoozed chats until their deadline without changing messages or running work", async () => {
      const f = await fixture(),
        id = await chat(f),
        lease = randomUUID()
      await pool.query(
        "UPDATE agent_conversations SET lease_id=$2,lease_until=now()+interval '1 hour' WHERE id=$1",
        [id, lease],
      )
      expect((await workspace(f)).wakeAfterMs).toBeNull()
      const before = await organization(id)
      expect(
        (
          await command(f, {
            kind: "SNOOZE",
            id,
            expectedRevision: 0,
            untilMs: Date.now() - 1000,
          })
        ).status,
      ).toBe(409)
      expect(
        (
          await command(f, {
            kind: "SNOOZE",
            id,
            expectedRevision: 0,
            untilMs: Date.now() + 3600000,
          })
        ).status,
      ).toBe(200)
      expect((await workspace(f, "ACTIVE")).conversations).toEqual([])
      const snoozed = await workspace(f, "SNOOZED")
      expect(snoozed.conversations).toHaveLength(1)
      expect(snoozed.wakeAfterMs).toBeGreaterThan(0)
      expect(snoozed.wakeAfterMs).toBeLessThanOrEqual(3600000)
      const after = await organization(id)
      expect(after.messages).toEqual(before.messages)
      expect(after.revision).toBe(before.revision)
      expect(after.lease_id).toBe(lease)
      await pool.query(
        "UPDATE agent_conversations SET snoozed_until=now()-interval '1 second' WHERE id=$1",
        [id],
      )
      expect((await workspace(f, "ACTIVE")).conversations).toHaveLength(1)
      expect((await workspace(f, "SNOOZED")).conversations).toEqual([])
      expect(
        (await command(f, { kind: "WAKE", id, expectedRevision: 1 })).status,
      ).toBe(200)
      expect((await organization(id)).snoozed_until).toBeNull()
    })
    it("saves private bounded views and prevents concurrent lost updates", async () => {
      const f = await fixture(),
        peer = await fixture(f.accountId),
        id = randomUUID()
      expect(
        (
          await command(f, {
            kind: "SAVE_VIEW",
            id,
            expectedRevision: 0,
            name: "Unread client",
            status: "UNREAD",
            businessId: f.businessId,
          })
        ).status,
      ).toBe(200)
      const saved = (await workspace(f)).preferences
      expect(saved.views).toMatchObject([
        {
          id,
          name: "Unread client",
          status: "UNREAD",
          businessId: f.businessId,
        },
      ])
      expect((await workspace(peer)).preferences.views).toEqual([])
      expect(
        (await command(peer, { kind: "DELETE_VIEW", id, expectedRevision: 0 }))
          .status,
      ).toBe(404)
      expect(
        (
          await command(f, {
            kind: "SAVE_VIEW",
            id: randomUUID(),
            expectedRevision: 1,
            name: "UNREAD CLIENT",
            status: "ACTIVE",
            businessId: null,
          })
        ).status,
      ).toBe(409)
      const races = await Promise.all([
        command(f, {
          kind: "PRESETS",
          expectedRevision: 1,
          minutes: [30, 120],
        }),
        command(f, { kind: "DELETE_VIEW", id, expectedRevision: 1 }),
      ])
      expect(races.map((r) => r.status).sort()).toEqual([200, 409])
      const state = (await workspace(f)).preferences
      await pool.query(
        "INSERT INTO chat_saved_views(id,account_id,user_id,name,filter_status) SELECT gen_random_uuid(),$1,$2,'TEST seeded '||n,'ACTIVE' FROM generate_series($3::int,18) AS n",
        [f.accountId, f.userId, state.views.length],
      )
      expect(
        (
          await command(f, {
            kind: "SAVE_VIEW",
            id: randomUUID(),
            expectedRevision: state.revision,
            name: "Last available view",
            status: "ACTIVE",
            businessId: null,
          })
        ).status,
      ).toBe(200)
      const revision = state.revision + 1
      expect(
        (
          await command(f, {
            kind: "SAVE_VIEW",
            id: randomUUID(),
            expectedRevision: revision,
            name: "Too many",
            status: "ACTIVE",
            businessId: null,
          })
        ).status,
      ).toBe(409)
    })
    it("persists order across fresh reads and refuses foreign or helper ids", async () => {
      const f = await fixture(),
        peer = await fixture(),
        a = await chat(f),
        b = await chat(f),
        foreign = await chat(peer)
      expect(
        (
          await command(f, {
            kind: "ORDER",
            ids: [foreign],
            expectedRevision: 0,
          })
        ).status,
      ).toBe(404)
      expect(
        (await command(f, { kind: "ORDER", ids: [b, a], expectedRevision: 0 }))
          .status,
      ).toBe(200)
      expect(
        (await workspace(f)).conversations.map((c: { id: string }) => c.id),
      ).toEqual([b, a])
      const helper = String(
        (
          await pool.query(
            "INSERT INTO agent_conversations(account_id,user_id,business_id,parent_conversation_id,depth,task_role,task_title,messages) VALUES($1,$2,$3,$4,1,'researcher','TEST helper',$5::jsonb) RETURNING id",
            [
              f.accountId,
              f.userId,
              f.businessId,
              a,
              JSON.stringify([{ role: "user", text: "TEST helper" }]),
            ],
          )
        ).rows[0].id,
      )
      expect(
        (
          await command(f, {
            kind: "ORDER",
            ids: [helper],
            expectedRevision: 1,
          })
        ).status,
      ).toBe(404)
      const pref = (await workspace(f)).preferences
      expect(pref.orderInitialized).toBe(true)
      expect(pref.orderedIds).toEqual([b, a])
      expect(
        (
          await command(f, {
            kind: "ORDER",
            ids: [a.toUpperCase()],
            expectedRevision: 1,
          })
        ).status,
      ).toBe(200)
      expect((await workspace(f)).preferences.orderedIds).toEqual([a, b])
      expect(
        (await command(f, { kind: "ORDER", ids: [a, b], expectedRevision: 0 }))
          .status,
      ).toBe(409)
      expect(
        (await command(f, { kind: "RESET_ORDER", expectedRevision: 2 })).status,
      ).toBe(200)
      expect((await workspace(f)).preferences).toMatchObject({
        orderInitialized: true,
        orderedIds: [],
      })
    })
    it("validates presets and preserves unread metadata when the migration replays", async () => {
      const f = await fixture(),
        id = await chat(f)
      for (const minutes of [
        [],
        [1],
        [60, 60],
        [60, 120, 180, 240, 300],
        [43201],
      ])
        expect(
          (await command(f, { kind: "PRESETS", expectedRevision: 0, minutes }))
            .status,
        ).toBe(422)
      expect(
        (
          await command(f, {
            kind: "PRESETS",
            expectedRevision: 0,
            minutes: [30, 1440],
          })
        ).status,
      ).toBe(200)
      expect(
        (await command(f, { kind: "UNREAD", id, expectedRevision: 0 })).status,
      ).toBe(200)
      await pool.query(
        "UPDATE agent_conversations SET revision=3 WHERE id=$1",
        [id],
      )
      const migration = await readFile(
        new URL(
          "../../../packages/db/migrations/0144_chat_organization.sql",
          import.meta.url,
        ),
        "utf8",
      )
      await pool.query(migration)
      await pool.query(migration)
      expect((await workspace(f, "UNREAD")).conversations).toHaveLength(1)
      expect((await workspace(f)).preferences.snoozePresets).toEqual([30, 1440])
    })
  },
)
