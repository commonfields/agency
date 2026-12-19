// Attached images and PDFs against a disposable PostgreSQL: the type comes from
// the bytes, a PDF's text is read at upload, a file is only ever used by the
// person who uploaded it, and a bridge can fetch only files its own running
// job refers to.
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { HttpApp } from "@effect/platform"
import { Effect, Layer, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { AdsProvider, adsConfigFromEnv } from "@openrecord/ads"
import {
  GrowthRepositoriesLive, AgentProposalRepositoryLive,
  AuthRepositoryLive, DiscoveryMatchRepositoryLive, DiscoveryObservationRepositoryLive,
  EvidenceLineageRepositoryLive, InterventionBindingRepositoryLive, InterventionRepositoryLive,
  RecordRepositoryLive, AcquisitionRepositoryLive, SourceTargetRepositoryLive,
} from "@openrecord/db"
import type { FetchInit, HttpTransport } from "@openrecord/representation"
import pg from "pg"
import { makeRouter, RepoLayers } from "./router.js"
import { ResearchHttp } from "./research/net.js"
import { resolveUploads } from "./agent-uploads.js"
import { samplePdf } from "./test-pdf.js"
import { authenticateBridge, createPair, harnessCatalog, harnessJobMedia, pollHarnessJobs, registerBridge } from "./harness-store.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip

suite("attached files (disposable PostgreSQL)", () => {
  let pool: pg.Pool
  const repos = Layer.mergeAll(
    RepoLayers.SetupRepositoryLive, GrowthRepositoriesLive, AgentProposalRepositoryLive,
    AuthRepositoryLive, RecordRepositoryLive, AcquisitionRepositoryLive,
    InterventionRepositoryLive, InterventionBindingRepositoryLive, SourceTargetRepositoryLive,
    EvidenceLineageRepositoryLive, DiscoveryObservationRepositoryLive, DiscoveryMatchRepositoryLive,
    RepoLayers.AssayRepositoryLive,
    RepoLayers.AssayReviewRepositoryLive,
    RepoLayers.BusinessRepositoryLive,
    RepoLayers.FactRepositoryLive,
    RepoLayers.QuestionRepositoryLive,
    RepoLayers.CheckRunRepositoryLive,
    RepoLayers.ObservationRepositoryLive,
    RepoLayers.ClaimRepositoryLive,
    RepoLayers.JudgmentRepositoryLive,
    RepoLayers.ReobservationIntentRepositoryLive,
    RepoLayers.ReobservationRepositoryLive,
    RepoLayers.ProductReadRepositoryLive,
    RepoLayers.DiscoveryScopeRepositoryLive,
    RepoLayers.DiscoveryRunRepositoryLive,
    RepoLayers.DiscoveryFrontierRepositoryLive,
    RepoLayers.SiteTargetRepositoryLive,
    RepoLayers.SiteRunRepositoryLive,
    RepoLayers.SitePageObservationRepositoryLive,
    RepoLayers.SiteFindingRepositoryLive,
    RepoLayers.SiteFindingEventRepositoryLive,
    RepoLayers.SiteFixProposalRepositoryLive,
    RepoLayers.SiteMutationRepositoryLive,
    RepoLayers.SiteVerificationRepositoryLive,
    RepoLayers.SiteOperatorEventRepositoryLive,
    RepoLayers.SiteGscRepositoryLive,
    RepoLayers.GrowthMeasurementRepositoryLive,
  ).pipe(
    Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })),
  )
  const seen: Array<{ url: URL; init: FetchInit }> = []
  const transport: HttpTransport = { lookup: async () => ["93.184.216.34"], fetch: async (raw, init) => {
    const u = new URL(raw); seen.push({ url: u, init })
    const body = { results: [{ trackId: 1, trackName: "Rival Dental", userRatingCount: 10 }] }
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)), peerIp: "93.184.216.34" } } }
  const ads = adsConfigFromEnv({ GA4_TOKEN_ENCRYPTION_KEYS: `k1:${Buffer.alloc(32, 5).toString("base64")}` })
  const layer = Layer.mergeAll(repos, Layer.succeed(ResearchHttp, transport), Layer.succeed(AdsProvider, ads))
  beforeAll(() => { pool = new pg.Pool({ connectionString: url }) })
  afterAll(async () => { await pool.end() })
  const fixture = async () => {
    const accountId = String((await pool.query("INSERT INTO accounts(name) VALUES('TEST connections') RETURNING id")).rows[0].id)
    const userId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id", [`conn-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    const businessId = String((await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST Dental') RETURNING id", [accountId])).rows[0].id)
    const session = String((await pool.query("INSERT INTO sessions(id,account_id,user_id,expires_at,token_digest) SELECT u,$1::uuid,$2::uuid,now()+interval '1 hour',encode(sha256(convert_to(u::text,'UTF8')),'hex') FROM gen_random_uuid() u RETURNING id", [accountId, userId])).rows[0].id)
    return { accountId, userId, businessId, session, ctx: { accountId, userId, businessId } }
  }

  const web = () => HttpApp.toWebHandlerLayer(makeRouter(), layer as never)
  const upload = async (h: ReturnType<typeof web>, f: { businessId: string; session: string }, name: string, bytes: Uint8Array, type = "application/octet-stream") => {
    const r = await h.handler(new Request(`http://localhost/api/businesses/${f.businessId}/agent/uploads?name=${encodeURIComponent(name)}`, { method: "POST", headers: { cookie: `or_session=${f.session}`, "content-type": type }, body: bytes }))
    return { status: r.status, json: await r.json() as Record<string, unknown> }
  }
  const run = <A>(e: Effect.Effect<A, unknown, unknown>) => Effect.runPromise(Effect.provide(e as Effect.Effect<A>, layer as never))

  it("stores images and PDFs by their real type and reads a PDF's text", async () => {
    const f = await fixture(), other = await fixture()
    const h = web()
    try {
      const pdf = await upload(h, f, "Pricing deck.pdf", samplePdf("Team plan 149 per month"))
      expect(pdf).toMatchObject({ status: 201, json: { name: "Pricing deck.pdf", mimeType: "application/pdf", pages: 1, readable: true } })
      const png = await upload(h, f, "../../etc/shot.png", Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]))
      expect(png.json).toMatchObject({ name: ".. .. etc shot.png", mimeType: "image/png" })
      expect((await upload(h, f, "notes.pdf", new TextEncoder().encode("plain text pretending"))).status).toBe(415)
      expect((await upload(h, other, "x.pdf", samplePdf("x"))).status).toBe(201)
      expect((await h.handler(new Request(`http://localhost/api/businesses/${f.businessId}/agent/uploads`, { method: "POST", headers: { cookie: `or_session=${other.session}` }, body: samplePdf("x") }))).status).toBe(404)
      const scope = { accountId: f.accountId, userId: f.userId, businessId: f.businessId }
      const files = await run(resolveUploads(scope, [{ name: "Pricing deck.pdf", type: "application/pdf", text: "Pricing deck.pdf", upload: String(pdf.json["id"]) }, { name: "shot", type: "image/png", text: "shot", upload: String(png.json["id"]) }]))
      expect(files!.media.map(m => m.mimeType)).toEqual(expect.arrayContaining(["application/pdf", "image/png"]))
      expect(files!.attachments[0]!.text).toContain("Team plan 149 per month")
      expect(files!.attachments[0]!.text).toMatch(/^PDF, 1 page\./)
      // Someone else's upload, or one in another business, is never read.
      expect(await run(resolveUploads({ ...scope, userId: other.userId }, [{ name: "x", type: "x", text: "x", upload: String(pdf.json["id"]) }]))).toBeNull()
      expect(await run(resolveUploads({ ...scope, businessId: other.businessId }, [{ name: "x", type: "x", text: "x", upload: String(pdf.json["id"]) }]))).toBeNull()
    } finally { await h.dispose() }
  })

  it("lets a bridge fetch only the files its own running job refers to", async () => {
    const f = await fixture()
    const h = web()
    try {
      const mine = String((await upload(h, f, "deck.pdf", samplePdf("Bridge read"))).json["id"])
      const notInJob = String((await upload(h, f, "other.pdf", samplePdf("Not yours"))).json["id"])
      const scope = { accountId: f.accountId, userId: f.userId, businessId: f.businessId, id: f.session }
      const pair = await run(createPair(scope as never, "TEST laptop"))
      const bridge = await run(authenticateBridge((await run(registerBridge(pair.code))).token))
      await run(pollHarnessJobs(bridge, [{ localId: randomUUID(), driver: "claude", name: "Claude", installed: true, version: "TEST", auth: "authenticated", state: "ready", models: [{ id: "m", name: "M" }] }] as never))
      const instance = (await run(harnessCatalog(scope as never))).instances[0]!
      const id = randomUUID(), lease = randomUUID()
      const input = { system: "S", tools: [], contents: [{ role: "user", parts: [{ text: "Read it" }, { media: { upload: mine, mimeType: "application/pdf", name: "deck.pdf" } }] }] }
      await pool.query("INSERT INTO agent_harness_jobs(id,instance_id,bridge_id,account_id,user_id,business_id,model,input,status,lease) VALUES($1,$2,$3,$4,$5,$6,'m',$7,'RUNNING',$8)",
        [id, instance.id, bridge.id, f.accountId, f.userId, f.businessId, JSON.stringify(input), lease])
      const data = await run(harnessJobMedia(bridge, id, lease, mine))
      expect(data.mimeType).toBe("application/pdf")
      expect(Buffer.from(data.data, "base64").subarray(0, 5).toString()).toBe("%PDF-")
      expect(await run(Effect.flip(harnessJobMedia(bridge, id, lease, notInJob)))).toMatchObject({ reason: "CANCELLED" })
      expect(await run(Effect.flip(harnessJobMedia(bridge, id, randomUUID(), mine)))).toMatchObject({ reason: "CANCELLED" })
    } finally { await h.dispose() }
  })
})
