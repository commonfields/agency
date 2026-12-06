import { randomUUID } from "node:crypto"
import { afterAll, afterEach, describe, it, expect } from "vitest"
import { ConfigProvider, Effect, Layer, Redacted } from "effect"
import { SqlClient } from "@effect/sql"
import { PgClient } from "@effect/sql-pg"
import { HttpApp } from "@effect/platform"
import { AuthRepositoryLive } from "@openrecord/db"
import pg from "pg"
import {
  browserServiceApi,
  decideBrowserAction,
  executeBrowserCommand,
} from "./browser-service.js"
import {
  browserBinding,
  browserCipher,
  browserHash,
  browserHostTick,
} from "./browser-queue.js"
import { requireSession } from "./router.js"
const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip
suite("browser owner approvals (real PostgreSQL)", () => {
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
    return { accountId, userId, businessId, session }
  }
  const prepared = async (scope: Awaited<ReturnType<typeof fixture>>) => {
    const id = randomUUID(),
      payload = {
        name: "browser_evaluate",
        input: { expression: "document.title" },
        binding: {
          sessionId: randomUUID(),
          tabId: "12345678",
          generation: 1,
          url: "https://example.test",
          digest: "a".repeat(64),
        },
      }
    const hash = browserHash(payload),
      cipher = await run(browserCipher)
    await pool.query(
      "INSERT INTO browser_actions(id,account_id,user_id,business_id,request_hash,payload_ciphertext) VALUES($1,$2,$3,$4,$5,$6)",
      [
        id,
        scope.accountId,
        scope.userId,
        scope.businessId,
        hash,
        cipher.encrypt(payload, browserBinding(scope, id)),
      ],
    )
    return { id, hash }
  }
  const post = (
    scope: Awaited<ReturnType<typeof fixture>>,
    command: unknown,
    origin?: string,
  ) =>
    web.handler(
      new Request(
        `http://localhost/api/businesses/${scope.businessId}/browser/commands`,
        {
          method: "POST",
          headers: {
            cookie: `or_session=${scope.session}`,
            "content-type": "application/json",
            ...(origin ? { origin } : {}),
          },
          body: JSON.stringify({ id: randomUUID(), command }),
        },
      ),
    )
  it("binds approval to the owner and exact hash, and queues it only once", async () => {
    const scope = await fixture(),
      other = await fixture(),
      action = await prepared(scope)
    await expect(
      run(decideBrowserAction(other, action.id, action.hash, true)),
    ).rejects.toThrow("NOT_FOUND")
    await expect(
      run(decideBrowserAction(scope, action.id, "b".repeat(64), true)),
    ).rejects.toThrow("CONFLICT")
    expect(
      await run(decideBrowserAction(scope, action.id, action.hash, true)),
    ).toEqual({ status: "QUEUED" })
    expect(
      await run(decideBrowserAction(scope, action.id, action.hash, true)),
    ).toEqual({ status: "QUEUED" })
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM browser_commands WHERE id=$1",
          [action.id],
        )
      ).rows[0].n,
    ).toBe(1)
    // A browser restart cannot execute a proposal prepared on the old page.
    await run(browserHostTick(randomUUID(), executeBrowserCommand))
    expect(
      (
        await pool.query("SELECT status FROM browser_actions WHERE id=$1", [
          action.id,
        ])
      ).rows[0].status,
    ).toBe("STALE")
    await run(decideBrowserAction(scope, action.id, action.hash, true))
    expect(
      (
        await pool.query("SELECT status FROM browser_commands WHERE id=$1", [
          action.id,
        ])
      ).rows[0].status,
    ).toBe("DONE")
  })
  it("refuses cross-origin writes and expires or dismisses proposals without commands", async () => {
    const scope = await fixture(),
      action = await prepared(scope)
    expect(
      (
        await post(
          scope,
          { kind: "APPROVE", actionId: action.id, hash: action.hash },
          "https://attacker.test",
        )
      ).status,
    ).toBe(403)
    expect(
      (
        await post(scope, {
          kind: "DISMISS",
          actionId: action.id,
          hash: action.hash,
        })
      ).status,
    ).toBe(200)
    const expired = await prepared(scope)
    await pool.query(
      "UPDATE browser_actions SET expires_at=now()-interval '1 second' WHERE id=$1",
      [expired.id],
    )
    expect(
      await run(decideBrowserAction(scope, expired.id, expired.hash, true)),
    ).toEqual({ status: "EXPIRED" })
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM browser_commands WHERE account_id=$1",
          [scope.accountId],
        )
      ).rows[0].n,
    ).toBe(0)
  })
  it("keeps approvals and recordings private between members of the same account", async () => {
    const owner = await fixture(),
      member = await fixture(),
      action = await prepared(owner)
    await pool.query(
      "INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",
      [owner.accountId, member.userId],
    )
    await pool.query("UPDATE sessions SET account_id=$1 WHERE user_id=$2", [
      owner.accountId,
      member.userId,
    ])
    const sibling = {
      ...member,
      accountId: owner.accountId,
      businessId: owner.businessId,
    }
    expect(
      (
        await post(sibling, {
          kind: "APPROVE",
          actionId: action.id,
          hash: action.hash,
        })
      ).status,
    ).toBe(404)
    const id = randomUUID(),
      bytes = Buffer.from("1a45dfa3", "hex")
    await pool.query(
      "INSERT INTO agent_browser_recordings(id,account_id,user_id,business_id,size_bytes,duration_ms,bytes) VALUES($1,$2,$3,$4,$5,1,$6)",
      [
        id,
        owner.accountId,
        owner.userId,
        owner.businessId,
        bytes.length,
        bytes,
      ],
    )
    const path = `http://localhost/api/businesses/${owner.businessId}/browser/recordings/${id}`
    expect((await web.handler(new Request(path))).status).toBe(401)
    expect(
      (
        await web.handler(
          new Request(path, {
            headers: { cookie: `or_session=${sibling.session}` },
          }),
        )
      ).status,
    ).toBe(404)
    await post(sibling, { kind: "REMOVE_RECORDING", recordingId: id })
    const response = await web.handler(
      new Request(path, { headers: { cookie: `or_session=${owner.session}` } }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes)
    await post(owner, { kind: "REMOVE_RECORDING", recordingId: id })
    expect(
      (
        await web.handler(
          new Request(path, {
            headers: { cookie: `or_session=${owner.session}` },
          }),
        )
      ).status,
    ).toBe(404)
  })
})
