import { createHash, randomUUID } from "node:crypto"
import { PgClient } from "@effect/sql-pg"
import { AdsProvider, adsConfigFromEnv } from "@openrecord/ads"
import type { HttpTransport } from "@openrecord/representation"
import { Layer, ManagedRuntime, Redacted } from "effect"
import pg from "pg"
import { afterAll, describe, expect, it } from "vitest"
import { localBusinessRead } from "./local-business.js"
import { ResearchHttp } from "./net.js"
import type { RunContext } from "./types.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
describe.skipIf(!url)("native local business execution (disposable database, scripted providers)", () => {
  const db = new pg.Pool({ connectionString: url })
  const ads = adsConfigFromEnv({ GA4_TOKEN_ENCRYPTION_KEYS: `k1:${Buffer.alloc(32, 9).toString("base64")}` })
  const token = "test-provider-key-1234567890"
  const sent: Array<{ url: string; body?: string; headers: Readonly<Record<string, string>> }> = []
  let failure = false
  const transport: HttpTransport = {
    lookup: async () => ["8.8.8.8"],
    fetch: async (raw, init) => {
      sent.push({ url: raw, headers: init.headers, ...(typeof init.body === "string" ? { body: init.body } : {}) })
      const path = new URL(raw).pathname
      const body = path === "/api/v1/jobs" ? (typeof init.body === "string" && JSON.parse(init.body)["dry_run"] === true ? { dry_run: true, total_limit: 10 } : { id: "job_123", status: "queued" })
        : path === "/api/v1/jobs/job_123" ? { id: "job_123", status: "completed" }
        : { places: [{ title: "Public plumber", website: "https://example.test", echoed: token }] }
      return { status: failure ? 402 : 200, headers: { "content-type": "application/json" }, body: new TextEncoder().encode(JSON.stringify(body)), peerIp: "8.8.8.8" }
    },
  }
  const layer = Layer.mergeAll(PgClient.layer({ url: Redacted.make(url), connectTimeout: "30 seconds" }), Layer.succeed(AdsProvider, ads), Layer.succeed(ResearchHttp, transport))
  const runtime = ManagedRuntime.make(layer)
  afterAll(async () => { await runtime.dispose(); await db.end() })
  it("requires business credentials, scrubs secrets, audits direct calls and confines saved jobs", async () => {
    const accountId = randomUUID(), userId = randomUUID(), businessId = randomUUID(), sibling = randomUUID()
    await db.query("INSERT INTO accounts(id,name) VALUES($1,'TEST native local')", [accountId])
    await db.query("INSERT INTO users(id,email,password_hash) VALUES($1,$2,'TEST')", [userId, `${userId}@example.test`])
    await db.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    await db.query("INSERT INTO businesses(id,account_id,name) VALUES($1,$2,'TEST'),($3,$2,'TEST sibling')", [businessId, accountId, sibling])
    const context: RunContext = { accountId, userId, businessId, now: new Date(), observationId: randomUUID(), net: {
      page: async () => { throw new Error("unexpected page read") }, api: async () => { throw new Error("unexpected public API") }, dns: async () => { throw new Error("unexpected DNS") },
    } }
    const run = (input: Parameters<typeof localBusinessRead>[1], ctx = context) => runtime.runPromise(localBusinessRead(ctx, input))
    expect(await run({ operation: "search", parameters: { q: "plumbers in Sydney" } })).toMatchObject({ refused: "NOT_CONNECTED" })
    expect(sent).toHaveLength(0)
    for (const provider of ["serper", "mapsdata"]) {
      await db.query(`INSERT INTO research_connections(business_id,account_id,provider,credential_ciphertext,credential_hint,status,connected_by_user_id)
        VALUES($1,$2,$3,$4,'7890','ACTIVE',$5)`, [businessId, accountId, provider, ads.cipher!.encrypt(token, `research:${businessId}:${provider}`), userId])
    }
    const search = await run({ operation: "search", parameters: { q: "plumbers in Sydney" } })
    expect(search).toMatchObject({ status: "OBSERVED", coverage: { provider: "Serper" } })
    expect(JSON.stringify(search)).not.toContain(token)
    expect(sent[0]).toMatchObject({ url: "https://google.serper.dev/maps", headers: { "x-api-key": token } })
    failure = true
    expect(await run({ operation: "search", parameters: { q: "empty credit" } })).toMatchObject({ refused: "PAYMENT_REQUIRED" })
    failure = false
    for (const input of [
      { operation: "category_validate", parameters: { name: "plumber", country: "au" } },
      { operation: "regions", parameters: { country: "au" } },
      { operation: "usage", parameters: {} },
    ] as const) expect(await run(input)).toMatchObject({ status: "OBSERVED" })
    expect(await run({ operation: "bulk_validate", parameters: { query: "Plumber", country: "au", cities: [{ city: "Sydney", state: "New South Wales" }], total_limit: 10 } })).toMatchObject({ findings: { answer: { dry_run: true } }, coverage: { pending: false } })
    expect(sent.filter(r => new URL(r.url).pathname === "/api/v1/jobs")).toHaveLength(1)
    expect(JSON.parse(sent.at(-1)!.body!)).toMatchObject({ dry_run: true })
    const bulk = await run({ operation: "bulk_discovery", parameters: { query: "Plumber", country: "au", cities: [{ city: "Sydney", state: "New South Wales" }], total_limit: 10 } })
    expect(bulk).toMatchObject({ status: "OBSERVED", findings: { operation: "bulk_discovery", answer: { id: "job_123" } }, coverage: { pending: true } })
    expect(sent.at(-1)!.headers["Idempotency-Key"]).toBe(context.observationId)
    if (!("findings" in bulk)) throw new Error("bulk was refused")
    await db.query(`INSERT INTO research_observations(id,account_id,business_id,request_key,source,operation,subject,question,params,status,findings,coverage,requested_by_user_id,observed_at)
      VALUES($1,$2,$3,$4,'CONNECTED_ACCOUNT','local_business.read','Plumber','Research','{}','OBSERVED',$5,'{}',$6,now())`,
      [context.observationId, accountId, businessId, createHash("sha256").update(randomUUID()).digest("hex"), bulk.findings, userId])
    const before = sent.length
    expect(await run({ operation: "job_status", parameters: { observationId: context.observationId! } }, { ...context, businessId: sibling })).toMatchObject({ refused: "INVALID_JOB" })
    expect(await run({ operation: "job_status", parameters: { observationId: context.observationId! } }, { ...context, accountId: randomUUID() })).toMatchObject({ refused: "INVALID_JOB" })
    expect(sent).toHaveLength(before)
    expect(await run({ operation: "job_status", parameters: { observationId: context.observationId! } })).toMatchObject({ findings: { answer: { status: "completed" } } })
    expect(sent.at(-1)!.url).toBe("https://mapsdata.ai/api/v1/jobs/job_123")
    expect(sent.every(r => !r.url.includes("treg"))).toBe(true)
    const calls = await db.query("SELECT status,provider FROM research_calls WHERE business_id=$1 ORDER BY started_at", [businessId])
    expect(calls.rows).toHaveLength(8)
    expect(calls.rows.some(r => r.status === "FAILED")).toBe(true)
  }, 120_000)
})
