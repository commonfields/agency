import { randomUUID } from "node:crypto"
import { afterAll, describe, expect, it } from "vitest"
import { Effect, Layer, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { HttpApp } from "@effect/platform"
import { AuthRepositoryLive } from "@openrecord/db"
import pg from "pg"
import { requireSession } from "./router.js"
import { systemStatusApi } from "./system-status.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
;(url ? describe : describe.skip)(
  "private system status (disposable PostgreSQL)",
  () => {
    const pool = new pg.Pool({ connectionString: url })
    const layer = AuthRepositoryLive.pipe(
      Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })),
    )
    const web = HttpApp.toWebHandlerLayer(
      systemStatusApi((run) =>
        Effect.flatMap(requireSession, ({ session }) => run(session)),
      ),
      layer,
    )
    const accounts: string[] = []
    const workers: string[] = []
    afterAll(async () => {
      await web.dispose()
      await pool.query("DELETE FROM browser_host")
      await pool.query(
        "DELETE FROM agent_worker_instances WHERE id=ANY($1::uuid[])",
        [workers],
      )
      await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
        accounts,
      ])
      await pool.end()
    })
    const fixture = async (existing?: string) => {
      const accountId =
        existing ??
        String(
          (
            await pool.query(
              "INSERT INTO accounts(name) VALUES('TEST status') RETURNING id",
            )
          ).rows[0].id,
        )
      if (!existing) accounts.push(accountId)
      const userId = String(
        (
          await pool.query(
            "INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id",
            [`status-${randomUUID()}@example.test`],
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
            "INSERT INTO businesses(account_id,name) VALUES($1,'TEST status') RETURNING id",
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
    const request = (token?: string) =>
      web.handler(
        new Request("http://localhost/api/system/status", {
          headers: token ? { cookie: `or_session=${token}` } : {},
        }),
      )
    it("requires a session", async () => {
      expect((await request()).status).toBe(401)
    })
    it("returns only the requesting member's counts and no command content", async () => {
      const own = await fixture(),
        peer = await fixture(own.accountId),
        other = await fixture()
      for (const f of [own, peer, other]) {
        const conversationId = String(
          (
            await pool.query(
              "INSERT INTO agent_conversations(account_id,user_id,business_id) VALUES($1,$2,$3) RETURNING id",
              [f.accountId, f.userId, f.businessId],
            )
          ).rows[0].id,
        )
        await pool.query(
          "INSERT INTO agent_request_jobs(request_id,account_id,user_id,business_id,conversation_id,payload,digest) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7)",
          [
            randomUUID(),
            f.accountId,
            f.userId,
            f.businessId,
            conversationId,
            JSON.stringify({ message: "TEST private message" }),
            "a".repeat(64),
          ],
        )
        await pool.query(
          "INSERT INTO browser_commands(id,account_id,user_id,business_id,request_hash,payload_ciphertext) VALUES($1,$2,$3,$4,$5,'TEST private ciphertext')",
          [randomUUID(), f.accountId, f.userId, f.businessId, "b".repeat(64)],
        )
      }
      const response = await request(own.token)
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
      const text = await response.text(),
        body = JSON.parse(text)
      expect(body).toMatchObject({
        database: "CONNECTED",
        requests: { queued: 1, running: 0, interruptedLastDay: 0 },
        browserCommands: { queued: 1, running: 0 },
      })
      expect(text).not.toContain("private")
      for (const f of [own, peer, other]) expect(text).not.toContain(f.userId)
      expect(Object.keys(body).sort()).toEqual(
        [
          "checkedAt",
          "version",
          "database",
          "agentWorkerOnline",
          "browserHostOnline",
          "requests",
          "browserCommands",
        ].sort(),
      )
    })
    it("marks expired or stopped workers and browser leases offline", async () => {
      const f = await fixture(),
        worker = randomUUID()
      workers.push(worker)
      await pool.query(
        "INSERT INTO agent_worker_instances(id,mode,heartbeat_at) VALUES($1,'standalone',now())",
        [worker],
      )
      await pool.query(
        "INSERT INTO browser_host(id,owner,lease_until) VALUES(1,$1,now()+interval '1 minute') ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,lease_until=excluded.lease_until",
        [randomUUID()],
      )
      expect(await (await request(f.token)).json()).toMatchObject({
        agentWorkerOnline: true,
        browserHostOnline: true,
      })
      await pool.query(
        "UPDATE agent_worker_instances SET heartbeat_at=now()-interval '1 minute' WHERE id=$1",
        [worker],
      )
      await pool.query(
        "UPDATE browser_host SET lease_until=now()-interval '1 minute'",
      )
      expect(await (await request(f.token)).json()).toMatchObject({
        agentWorkerOnline: false,
        browserHostOnline: false,
      })
      await pool.query(
        "UPDATE agent_worker_instances SET heartbeat_at=now(),stopped_at=now() WHERE id=$1",
        [worker],
      )
      expect(await (await request(f.token)).json()).toMatchObject({
        agentWorkerOnline: false,
      })
    })
  },
)
