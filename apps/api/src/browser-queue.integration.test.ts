import { randomUUID } from "node:crypto"
import { afterAll, afterEach, describe, it, expect } from "vitest"
import { ConfigProvider, Effect, Redacted } from "effect"
import { SqlClient } from "@effect/sql"
import { PgClient } from "@effect/sql-pg"
import pg from "pg"
import {
  browserHostTick,
  enqueueBrowser,
  readBrowserResult,
  type BrowserExecutor,
} from "./browser-queue.js"
const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip
suite("browser worker/API queue (real PostgreSQL)", () => {
  const pool = new pg.Pool({ connectionString: url }),
    db = PgClient.layer({ url: Redacted.make(url) })
  const config = ConfigProvider.fromMap(
    new Map([
      ["SESSION_SECRET", "TEST-browser-queue-secret-12345678901234567890"],
    ]),
  )
  const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    Effect.runPromise(
      effect.pipe(Effect.provide(db), Effect.withConfigProvider(config)),
    )
  const accounts: string[] = []
  afterEach(async () => {
    await pool.query("DELETE FROM browser_host")
    if (accounts.length)
      await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [
        accounts.splice(0),
      ])
  })
  afterAll(() => pool.end())
  const fixture = async () => {
    const accountId = (
      await pool.query(
        "INSERT INTO accounts(name) VALUES('TEST browser queue') RETURNING id",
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
    return { accountId, userId, businessId }
  }
  it("encrypts private inputs, deduplicates retries, and refuses other owners", async () => {
    const scope = await fixture(),
      foreign = await fixture(),
      id = randomUUID(),
      payload = {
        operation: "input",
        text: "TEST-private-text-should-never-be-plaintext",
      }
    expect(await run(enqueueBrowser(scope, payload, id))).toBe(id)
    expect(await run(enqueueBrowser(scope, payload, id))).toBe(id)
    const rows = (
      await pool.query("SELECT * FROM browser_commands WHERE id=$1", [id])
    ).rows
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toContain(payload.text)
    await expect(
      run(enqueueBrowser(scope, { operation: "different" }, id)),
    ).rejects.toThrow("CONFLICT")
    await expect(run(enqueueBrowser(foreign, payload, id))).rejects.toThrow(
      "NOT_FOUND",
    )
    await expect(run(readBrowserResult(foreign, id))).rejects.toThrow(
      "NOT_FOUND",
    )
    await expect(
      pool.query(
        "UPDATE browser_commands SET request_hash=repeat('a',64) WHERE id=$1",
        [id],
      ),
    ).rejects.toThrow("immutable")
  })
  it("lets exactly one API host execute a command and returns its private result", async () => {
    const scope = await fixture(),
      id = await run(enqueueBrowser(scope, { operation: "snapshot" }))
    let calls = 0
    const execute: BrowserExecutor = (_scope, payload) =>
      Effect.sync(() => {
        calls++
        return { operation: payload["operation"], observed: true }
      })
    await Promise.all([
      run(browserHostTick(randomUUID(), execute)),
      run(browserHostTick(randomUUID(), execute)),
    ])
    expect(calls).toBe(1)
    expect(await run(readBrowserResult(scope, id))).toEqual({
      ready: true,
      value: { operation: "snapshot", observed: true },
    })
    const stored = JSON.stringify(
      (
        await pool.query(
          "SELECT result_ciphertext FROM browser_commands WHERE id=$1",
          [id],
        )
      ).rows,
    )
    expect(stored).not.toContain("observed")
  })
  it("interrupts abandoned commands without replay and expires stale queued input", async () => {
    const scope = await fixture(),
      id = await run(enqueueBrowser(scope, { operation: "input" })),
      expired = await run(
        enqueueBrowser(scope, { operation: "input", text: "late" }),
      )
    const old = randomUUID(),
      host = randomUUID(),
      own = await run(
        enqueueBrowser(scope, { operation: "input", text: "lost lease" }),
      )
    await pool.query(
      "UPDATE browser_commands SET status='RUNNING',host_id=$2,created_at=now()-interval '61 seconds' WHERE id=$1",
      [own, host],
    )
    await pool.query(
      "UPDATE browser_commands SET status='RUNNING',host_id=$2 WHERE id=$1",
      [id, old],
    )
    await pool.query(
      "UPDATE browser_commands SET start_before=now()-interval '1 second' WHERE id=$1",
      [expired],
    )
    let calls = 0
    await run(
      browserHostTick(host, () =>
        Effect.sync(() => {
          calls++
          return { ok: true }
        }),
      ),
    )
    expect(calls).toBe(0)
    await expect(run(readBrowserResult(scope, own))).rejects.toThrow(
      "INTERRUPTED",
    )
    await expect(run(readBrowserResult(scope, id))).rejects.toThrow(
      "INTERRUPTED",
    )
    await expect(run(readBrowserResult(scope, expired))).rejects.toThrow(
      "EXPIRED",
    )
  })
  it("never reruns failed work under the same id", async () => {
    const scope = await fixture(),
      payload = { operation: "action" },
      id = await run(enqueueBrowser(scope, payload)),
      host = randomUUID()
    let calls = 0
    const execute: BrowserExecutor = () =>
      Effect.suspend(() => {
        calls++
        return Effect.fail(new Error("TEST failure"))
      })
    await run(browserHostTick(host, execute))
    await run(enqueueBrowser(scope, payload, id))
    await run(browserHostTick(host, execute))
    expect(calls).toBe(1)
    await expect(run(readBrowserResult(scope, id))).rejects.toThrow(
      "UNAVAILABLE",
    )
  })
  it("expires an unstarted command without a live host instead of leaving it queued",async()=>{
    const scope=await fixture(),payload={kind:"STATUS"},id=await run(enqueueBrowser(scope,payload))
    await pool.query("UPDATE browser_commands SET start_before=now()-interval '1 second' WHERE id=$1",[id])
    await expect(run(readBrowserResult(scope,id))).rejects.toThrow("EXPIRED")
    expect((await pool.query("SELECT status FROM browser_commands WHERE id=$1",[id])).rows[0].status).toBe("EXPIRED")
    expect(await run(enqueueBrowser(scope,payload,id))).toBe(id)
    let executed=0;await run(browserHostTick(randomUUID(),()=>Effect.sync(()=>{executed++;return {}})))
    expect(executed).toBe(0)
  })
  it("retains replay protection after collecting the encrypted command body", async () => {
    const scope = await fixture(),
      payload = { operation: "input" },
      id = await run(enqueueBrowser(scope, payload)),
      host = randomUUID()
    let calls = 0
    const execute: BrowserExecutor = () =>
      Effect.sync(() => {
        calls++
        return { ok: true }
      })
    await run(browserHostTick(host, execute))
    await pool.query(
      "UPDATE browser_commands SET finished_at=now()-interval '6 minutes' WHERE id=$1",
      [id],
    )
    await run(enqueueBrowser(scope, { kind: "STATUS" }))
    await run(browserHostTick(host, execute))
    expect(
      (await pool.query("SELECT id FROM browser_commands WHERE id=$1", [id]))
        .rows,
    ).toHaveLength(0)
    expect(
      (
        await pool.query(
          "SELECT id FROM browser_command_receipts WHERE id=$1",
          [id],
        )
      ).rows,
    ).toHaveLength(1)
    await expect(run(enqueueBrowser(scope, payload, id))).rejects.toThrow(
      "EXPIRED",
    )
    expect(calls).toBe(2)
  })
})
