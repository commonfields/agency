// Research call metering against a disposable PostgreSQL: whose credential
// serves a call (the business's own, a public route, or OpenRecord's platform
// account), the price taken from the account's research credit before a
// platform call and returned when it fails, the refusal with balance and price
// when the credit does not cover it, and the audit log of every call.
import { randomUUID } from "node:crypto"
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest"
import { HttpApp } from "@effect/platform"
import { Effect, Layer, Redacted, Schema } from "effect"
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
import { dispatchToolSpec } from "../../agent-registry.js"
import { makeRouter, RepoLayers } from "../../router.js"
import { AnswerEngines } from "../answers.js"
import { ResearchHttp } from "../net.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip
const PLATFORM = "platform@openrecord.test:platform-secret-123"
const OWN = "agency@example.test:own-secret-456"

suite("research call metering (disposable PostgreSQL)", () => {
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
  let upstream = 200
  let customFailure = false
  const serp = { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [{ type: "organic", rank_group: 1, domain: "rival.com", url: "https://rival.com/", title: "Rival" }] }] }] }
  const apple = { results: [{ trackId: 1, trackName: "Rival", userRatingCount: 10 }] }
  const transport: HttpTransport = { lookup: async () => ["93.184.216.34"], fetch: async (raw, init) => {
    const u = new URL(raw); seen.push({ url: u, init })
    if (u.hostname === "api.example.com" && customFailure) throw new Error("TEST network acknowledgement lost")
    const body = u.hostname === "api.ramp.com" ? u.pathname.endsWith("/token") ? { access_token: `test-bearer-${seen.length}` } : { data: [{ id: "test-transaction" }] } : u.hostname === "api.dataforseo.com" ? serp : apple
    return { status: u.hostname === "api.dataforseo.com" ? upstream : 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)), peerIp: "93.184.216.34" } } }
  const ads = adsConfigFromEnv({ GA4_TOKEN_ENCRYPTION_KEYS: `k1:${Buffer.alloc(32, 5).toString("base64")}` })
  const layer = Layer.mergeAll(repos, Layer.succeed(ResearchHttp, transport), Layer.succeed(AdsProvider, ads))
  const tool = (ctx: { accountId: string; userId: string; businessId: string }, name: string, args: unknown): Promise<any> =>
    Effect.runPromise(Effect.either(Effect.provide(dispatchToolSpec(ctx, name, args) as never, layer) as Effect.Effect<unknown, unknown>))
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

  const env = { key: process.env["OPENRECORD_SEO_DATA_CREDENTIAL"], prices: process.env["RESEARCH_PRICES_MICRO"] }
  afterEach(() => {
    upstream = 200
    customFailure = false
    if (env.key === undefined) delete process.env["OPENRECORD_SEO_DATA_CREDENTIAL"]; else process.env["OPENRECORD_SEO_DATA_CREDENTIAL"] = env.key
    if (env.prices === undefined) delete process.env["RESEARCH_PRICES_MICRO"]; else process.env["RESEARCH_PRICES_MICRO"] = env.prices
  })
  const serpRun = (ctx: { accountId: string; userId: string; businessId: string }, keyword: string) =>
    tool(ctx, "run_research", { capability: "seo.serp", question: "Who ranks for this buyer search right now?", input: { keyword } })
  const credit = async (accountId: string, micro: number) =>
    pool.query("INSERT INTO research_credit_entries(account_id, kind, amount_micro, note) VALUES ($1, 'TOPUP', $2, 'TEST')", [accountId, micro])
  const authOf = (i: number) => String((seen[i]!.init.headers as Record<string, string>)["authorization"])
  const basic = (s: string) => `Basic ${Buffer.from(s).toString("base64")}`

  it("shares credentials only by explicit same-account grants and revokes access durably", async () => {
    const f = await fixture(), foreign = await fixture()
    const sibling = String((await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST sibling') RETURNING id",[f.accountId])).rows[0].id)
    const web = HttpApp.toWebHandlerLayer(makeRouter(),layer as never)
    const call = (method: string,path: string,session: string | null,body?: unknown,origin?: string) => web.handler(new Request(`http://localhost${path}`,{ method, headers: { ...(session ? { cookie: `or_session=${session}` } : {}), ...(body ? { "content-type": "application/json" } : {}), ...(origin ? { origin } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }))
    try {
      expect((await call("GET","/api/shared-research-credentials",null)).status).toBe(401)
      expect((await call("PUT","/api/shared-research-credentials",f.session,{ provider: "seo_data", label: "Agency SEO",credential: OWN },"https://evil.test")).status).toBe(403)
      const saved = await call("PUT","/api/shared-research-credentials",f.session,{ provider: "seo_data",label: "Agency SEO",credential: OWN })
      expect(saved.status).toBe(200)
      const { id } = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.UUID }))(await saved.json())
      const rawList = await (await call("GET","/api/shared-research-credentials",f.session)).json()
      expect(JSON.stringify(rawList)).not.toContain(OWN)
      const list = Schema.decodeUnknownSync(Schema.Struct({ credentials: Schema.Array(Schema.Struct({ id: Schema.UUID,provider: Schema.String,businesses: Schema.Array(Schema.UUID) })) }))(rawList)
      expect(list.credentials[0]).toMatchObject({ id, provider: "seo_data",businesses: [] })
      expect((await serpRun({ ...f.ctx,businessId: sibling },"ungranted key")).right.data.status).toBe("NOT_AVAILABLE")
      expect((await call("PUT",`/api/businesses/${foreign.businessId}/research-credential-grants/${id}`,foreign.session,{})).status).toBe(404)
      expect((await call("PUT",`/api/businesses/${sibling}/research-credential-grants/${id}`,f.session,{})).status).toBe(200)
      expect((await serpRun({ ...f.ctx,businessId: sibling },"granted key")).right.data.status).toBe("OBSERVED")
      expect(authOf(seen.length-1)).toBe(basic(OWN))
      const connection = Schema.decodeUnknownSync(Schema.Struct({ providers: Schema.Array(Schema.Struct({ id: Schema.String,connected: Schema.Boolean,connectionScope: Schema.NullOr(Schema.String) })) }))(await (await call("GET",`/api/businesses/${sibling}/research-connections`,f.session)).json())
      expect(connection.providers.find((p: { id: string }) => p.id === "seo_data")).toMatchObject({ connected: true,connectionScope: "shared" })
      expect((await call("DELETE",`/api/shared-research-credentials/${id}`,foreign.session)).status).toBe(404)
      expect((await call("DELETE",`/api/shared-research-credentials/${id}`,f.session)).status).toBe(200)
      expect((await serpRun({ ...f.ctx,businessId: sibling },"revoked key")).right.data.status).toBe("NOT_AVAILABLE")
      expect((await pool.query("SELECT credential_ciphertext FROM shared_research_credentials WHERE id=$1",[id])).rows[0].credential_ciphertext).toBeNull()
      expect((await pool.query("SELECT count(*) FROM research_credential_grants WHERE credential_id=$1",[id])).rows[0].count).toBe("0")
    } finally { await web.dispose() }
  })

  it("registers scoped native reads and advisory workflows, refuses stale revisions and write-shaped manifests", async () => {
    const f = await fixture(), other = await fixture()
    const web = HttpApp.toWebHandlerLayer(makeRouter(),layer as never)
    const call = (path: string,body: unknown) => web.handler(new Request(`http://localhost${path}`,{ method: "POST",headers: { cookie: `or_session=${f.session}`,"content-type":"application/json" },body: JSON.stringify(body) }))
    try {
      const manifest = { name: "App lookup", description: "Read a public app store record", manifest: { kind: "API_READ", endpointId: "apps.apple.search" } }
      const response = await call(`/api/businesses/${f.businessId}/registered-tools`,manifest)
      expect(response.status).toBe(201)
      const Registered = Schema.Struct({ id: Schema.UUID,revision: Schema.Int })
      const saved = Schema.decodeUnknownSync(Registered)(await response.json())
      const list = await tool(f.ctx,"list_registered_tools",{})
      expect(list.right.data.tools[0]).toMatchObject({ id: saved.id,revision: 1 })
      const args = { toolId: saved.id, revision: 1, question: "What app listings match this business?",arguments: { term: "Rival" } }
      expect((await tool(f.ctx,"call_registered_tool",args)).right.data.status).toBe("OBSERVED")
      expect((await tool(other.ctx,"call_registered_tool",args))._tag).toBe("Left")
      const repeated = Schema.decodeUnknownSync(Registered)(await (await call(`/api/businesses/${f.businessId}/registered-tools`,manifest)).json())
      expect(repeated.revision).toBe(1)
      expect((await call(`/api/businesses/${f.businessId}/registered-tools`,{ ...manifest,description: "Read listings with a revised operator instruction" })).status).toBe(201)
      expect((await tool(f.ctx,"call_registered_tool",args)).right.data.status).toBe("STALE_TOOL")
      expect((await call(`/api/businesses/${f.businessId}/registered-tools`,{ ...manifest,manifest: { kind: "SHELL",command: "curl evil.test" } })).status).toBe(422)
      expect((await call(`/api/businesses/${f.businessId}/registered-tools`,{ ...manifest,manifest: { kind: "API_READ",endpointId: "geo.update_target" } })).status).toBe(422)
      const workflow = Schema.decodeUnknownSync(Registered)(await (await call(`/api/businesses/${f.businessId}/registered-tools`,{ name: "Our app research",description: "Read app listings before writing a comparison",manifest: { kind: "WORKFLOW",instructions: "Read the app listing and state what is unknown.",endpoints: ["apps.apple.search"] } })).json())
      const result = await tool(f.ctx,"call_registered_tool",{ toolId: workflow.id,revision: workflow.revision,question: "Read the registered research workflow" })
      expect(result.right.data.note).toMatch(/grants no credentials/)
      expect((await tool(f.ctx,"read_native_workflow",{ workflow: "growth-analysis" })).right.data.steps.length).toBeGreaterThan(3)
      expect((await tool(f.ctx,"plan_gtm_research",{ objective: "Find relevant companies and confirm who makes the buying decision" })).right.data.steps).toHaveLength(8)
    } finally { await web.dispose() }
  })

  it("refreshes cached access tokens when a shared key is rotated by another process", async () => {
    const f = await fixture(), id = randomUUID()
    const encrypt = (secret: string) => ads.cipher!.encrypt(secret,`shared-research:${f.accountId}:${id}`)
    await pool.query("INSERT INTO shared_research_credentials(id,account_id,provider,label,credential_ciphertext,credential_hint,status,created_by_user_id) VALUES($1,$2,'ramp','TEST shared Ramp',$3,'test','ACTIVE',$4)",[id,f.accountId,encrypt("test_client_123:test_secret_1234567890"),f.userId])
    await pool.query("INSERT INTO research_credential_grants(account_id,business_id,provider,credential_id,granted_by_user_id) VALUES($1,$2,'ramp',$3,$4)",[f.accountId,f.businessId,id,f.userId])
    const run = (from: string) => tool(f.ctx,"run_research",{ capability: "finance.ramp.transactions",question: "Read the connected business card transactions",input: { from,to: "2026-11-30" } })
    const before = seen.length
    expect((await run("2026-11-01")).right.data.status).toBe("OBSERVED")
    const first = authOf(seen.length-1)
    // No local cache invalidation: model an API rotation while this worker stays alive.
    await pool.query("UPDATE shared_research_credentials SET credential_ciphertext=$1 WHERE id=$2",[encrypt("test_client_456:test_secret_0987654321"),id])
    expect((await run("2026-11-02")).right.data.status).toBe("OBSERVED")
    expect(authOf(seen.length-1)).not.toBe(first)
    expect(seen.slice(before).filter(r => r.url.pathname.endsWith("/token"))).toHaveLength(2)
  })

  it("imports direct APIs and dispatches only one exact approved write, rejecting replay, stale keys and foreign scope", async () => {
    const f = await fixture(),foreign = await fixture()
    const web = HttpApp.toWebHandlerLayer(makeRouter(),layer as never)
    const call = (method: string,path: string,body?: unknown,session=f.session) => web.handler(new Request(`http://localhost${path}`,{ method,headers: { cookie: `or_session=${session}`,"content-type": "application/json" },...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
    const base = `/api/businesses/${f.businessId}`
    const schema = { openapi: "3.0.3",servers: [{ url: "https://api.example.com/v1" }],paths: { "/items/{id}": { get: { operationId: "getItem",parameters: [{ name: "id",in: "path",required: true,schema: { type: "string" } }] } },"/items": { post: { operationId: "createItem",requestBody: { content: { "application/json": { schema: { type: "object",properties: { title: { type: "string" } },required: ["title"] } } } } } } } }
    try {
      expect((await call("POST",`${base}/custom-providers`,{ provider: "custom_example",name: "Example",authentication: { kind: "bearer" },spec: schema })).status).toBe(201)
      expect((await call("POST",`${base}/custom-providers`,{ provider: "custom_example",name: "Example",authentication: { kind: "bearer" },spec: { ...schema,servers: [{ url: "https://api.otherexample.com" }] } })).status).toBe(409)
      const saved = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.UUID }))(await (await call("PUT","/api/shared-research-credentials",{ provider: "custom_example",label: "Example direct API",credential: "TEST-CUSTOM-PROVIDER-KEY" })).json())
      expect((await call("PUT",`${base}/research-credential-grants/${saved.id}`,{})).status).toBe(200)
      const registered = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.UUID,revision: Schema.Int }))(await (await call("POST",`${base}/registered-tools`,{ name: "Example item",description: "Read one item from our direct API",manifest: { kind: "CUSTOM_API_READ",provider: "custom_example",providerRevision: 1,operationId: "getItem" } })).json())
      const read = await tool(f.ctx,"call_registered_tool",{ toolId: registered.id,revision: registered.revision,question: "Read the requested item through our direct API",arguments: { path_id: "one" } })
      expect(read).toMatchObject({ _tag: "Right" })
      expect(read.right.data.status).toBe("OBSERVED")
      const before = seen.length
      const input = { provider: "custom_example",revision: 1,operationId: "createItem",input: { body: { title: "Approved item" } },question: "Create the exact requested item after human approval" }
      const prepared = await tool(f.ctx,"prepare_custom_api_action",input)
      const action = Schema.decodeUnknownSync(Schema.Struct({ actionId: Schema.UUID,requestHash: Schema.String }))(prepared.right.data)
      expect((await tool(f.ctx,"prepare_custom_api_action",input)).right.data.actionId).toBe(action.actionId)
      expect(seen.length).toBe(before)
      expect((await call("POST",`${base}/custom-api-actions/${action.actionId}/approve`,{ requestHash: "0".repeat(64) })).status).toBe(409)
      expect((await call("POST",`${base}/custom-api-actions/${action.actionId}/approve`,{ requestHash: action.requestHash },foreign.session)).status).toBe(404)
      const responses = await Promise.all([call("POST",`${base}/custom-api-actions/${action.actionId}/approve`,{ requestHash: action.requestHash }),call("POST",`${base}/custom-api-actions/${action.actionId}/approve`,{ requestHash: action.requestHash })])
      expect(responses.map(r => r.status).sort()).toEqual([200,409])
      expect(seen.length).toBe(before+1)
      expect(seen.at(-1)!.init.method).toBe("POST")
      expect((await call("POST",`${base}/custom-api-actions/${action.actionId}/approve`,{ requestHash: action.requestHash })).status).toBe(409)
      const second = await tool(f.ctx,"prepare_custom_api_action",{ ...input,input: { body: { title: "Second item" } } })
      const stale = Schema.decodeUnknownSync(Schema.Struct({ actionId: Schema.UUID,requestHash: Schema.String }))(second.right.data)
      expect((await call("PUT","/api/shared-research-credentials",{ provider: "custom_example",label: "Example direct API",credential: "TEST-ROTATED-PROVIDER-KEY" })).status).toBe(200)
      expect((await call("POST",`${base}/custom-api-actions/${stale.actionId}/approve`,{ requestHash: stale.requestHash })).status).toBe(409)
      expect(seen.length).toBe(before+1)
      expect(JSON.stringify(await (await call("GET",`${base}/custom-api-actions`)).json())).not.toContain("TEST-CUSTOM-PROVIDER-KEY")
      const third = await tool(f.ctx,"prepare_custom_api_action",{ ...input,input: { body: { title: "Ambiguous item" } } })
      const ambiguous = Schema.decodeUnknownSync(Schema.Struct({ actionId: Schema.UUID,requestHash: Schema.String }))(third.right.data)
      customFailure = true
      const uncertain = await call("POST",`${base}/custom-api-actions/${ambiguous.actionId}/approve`,{ requestHash: ambiguous.requestHash })
      expect(Schema.decodeUnknownSync(Schema.Struct({ status: Schema.String }))(await uncertain.json()).status).toBe("AMBIGUOUS")
      expect((await call("POST",`${base}/custom-api-actions/${ambiguous.actionId}/approve`,{ requestHash: ambiguous.requestHash })).status).toBe(409)
      expect(seen.length).toBe(before+2)
      customFailure = false
      await pool.query("UPDATE native_api_actions SET status='RUNNING',started_at=now()-interval '3 minutes' WHERE id=$1",[stale.actionId])
      expect((await call("GET",`${base}/custom-api-actions`)).status).toBe(200)
      expect((await pool.query("SELECT status FROM native_api_actions WHERE id=$1",[stale.actionId])).rows[0].status).toBe("AMBIGUOUS")
      expect(seen.length).toBe(before+2)
    } finally { await web.dispose() }
  })

  it("imports only operator datasets and exports only this business's evidence with formula protection", async () => {
    const f = await fixture(),foreign = await fixture()
    const web = HttpApp.toWebHandlerLayer(makeRouter(),layer as never)
    const call = (method: string,path: string,body?: unknown,session=f.session) => web.handler(new Request(`http://localhost${path}`,{ method,headers: { cookie: `or_session=${session}`,"content-type": "application/json" },...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
    const base = `/api/businesses/${f.businessId}`
    try {
      const series = Array.from({ length: 10 },(_,i) => ({ date: `2026-11-${String(i+1).padStart(2,"0")}`,treated: 20+i+(i>=5 ? 7 : 0),control: 10+i }))
      const uploaded = await call("POST",`${base}/research-datasets`,{ kind: "SERIES",title: "Measured aggregate series",domain: "example.com",series })
      expect(uploaded.status).toBe(201)
      const { observationId } = Schema.decodeUnknownSync(Schema.Struct({ observationId: Schema.UUID }))(await uploaded.json())
      const report = await tool(f.ctx,"run_research",{ capability: "research.statistics",question: "Compare the measured groups across our intervention",input: { domain: "example.com",observationId,intervention: "2026-11-06" } })
      expect(report.right.data.findings.controlled).toMatchObject({ effect: 7 })
      expect((await tool(f.ctx,"run_research",{ capability: "research.statistics",question: "Refuse attaching another domain to this imported series",input: { domain: "otherexample.com",observationId,intervention: "2026-11-06" } })).right.data.status).toBe("INVALID_INPUT")
      expect((await call("GET",`${base}/research-exports/${observationId}?section=series`,undefined,foreign.session)).status).toBe(404)
      const exported = await call("GET",`${base}/research-exports/${observationId}?section=series`)
      expect(exported.status).toBe(200)
      expect(exported.headers.get("content-type")).toContain("text/csv")
      expect(exported.headers.get("x-export-rows")).toBe("10")
      expect(await exported.text()).toContain('"2026-11-01"')
      expect((await call("GET",`${base}/research-exports/${observationId}?section=unknown`)).status).toBe(422)
    } finally { await web.dispose() }
  })

  it("saves quoted model classifications and candidate fact judgments, refusing invented quotes and foreign evidence", async () => {
    const f = await fixture(),foreign = await fixture(),observationId = randomUUID(),engineId = randomUUID()
    await pool.query("INSERT INTO research_observations(id,account_id,business_id,request_key,source,operation,subject,question,params,status,findings,coverage,observed_at,requested_by_user_id) VALUES($1,$2,$3,$4,'PUBLIC_WEB','site.profile','example.com','TEST source evidence','{}','OBSERVED',$5,'{}',now(),$6)",[observationId,f.accountId,f.businessId,randomUUID().replaceAll('-','')+randomUUID().replaceAll('-',''),JSON.stringify({ text: "Example costs $10." }),f.userId])
    let modelOutput: unknown = { results: [{ observationId,probabilities: [{ category: "pricing",probability: .9 },{ category: "other",probability: .1 }],quote: "Example costs $10.",rationale: "The source states a price",recommendationScore: 0 }] }
    let asks = 0
    const model = Layer.succeed(AnswerEngines,{ list: () => Effect.succeed([{ instanceId: engineId,driver: "fixture",model: "fixture-model",label: "Fixture" }]),ask: () => { asks++; return Effect.succeed({ text: JSON.stringify(modelOutput) }) } })
    const run = (ctx: typeof f.ctx,capability: string,input: unknown): Promise<any> => Effect.runPromise(Effect.either(Effect.provide(dispatchToolSpec(ctx,"run_research",{ capability,question: "Analyze this selected evidence and retain its exact quotes",input }) as never,Layer.merge(layer,model)) as Effect.Effect<unknown,unknown>))
    const input = { domain: "example.com",observationIds: [observationId],categories: ["pricing","other"] }
    const classified = await run(f.ctx,"research.classify_batch",input)
    expect(classified.right.data).toMatchObject({ status: "OBSERVED",findings: { model: { driver: "fixture",model: "fixture-model" },results: [{ quote: "Example costs $10." }] } })
    expect((await run(foreign.ctx,"research.classify_batch",input)).right.data.status).toBe("INVALID_EVIDENCE")
    expect(asks).toBe(1)
    modelOutput = { results: [{ observationId,probabilities: [{ category: "pricing",probability: .9 },{ category: "other",probability: .1 }],quote: "invented evidence",rationale: "A model claim",recommendationScore: .9 }] }
    expect((await run(f.ctx,"research.classify_batch",input)).right.data.status).toBe("INVALID_MODEL_RESPONSE")
    const factId = String((await pool.query("INSERT INTO authoritative_facts(business_id,subject,predicate,value_text,value_type,valid_from) VALUES($1,'Example','price','$10','CURRENCY',now()-interval '1 day') RETURNING id",[f.businessId])).rows[0].id)
    modelOutput = { results: [{ observationId,factId,verdict: "SUPPORTED",quote: "Example costs $10.",rationale: "Matches the approved price" }] }
    expect((await run(f.ctx,"research.fact_judge",{ domain: "example.com",observationIds: [observationId] })).right.data).toMatchObject({ status: "OBSERVED",findings: { results: [{ verdict: "SUPPORTED" }] } })
    expect((await pool.query("SELECT value_text FROM authoritative_facts WHERE id=$1",[factId])).rows[0].value_text).toBe("$10")
    await pool.query("UPDATE research_observations SET findings=$1 WHERE id=$2",[JSON.stringify({ answers: [{ answeredAt: "2020-01-01T00:00:00Z",text: "Example costs $10." }] }),observationId])
    expect((await run(f.ctx,"research.fact_judge",{ domain: "example.com",observationIds: [observationId] })).right.data.status).toBe("INVALID_MODEL_RESPONSE")
    modelOutput = { results: [{ observationId,factId,verdict: "UNKNOWN",quote: "",rationale: "The approved price was not valid at the historical answer date" }] }
    expect((await run(f.ctx,"research.fact_judge",{ domain: "example.com",observationIds: [observationId] })).right.data).toMatchObject({ status: "OBSERVED",findings: { results: [{ verdict: "UNKNOWN" }] } })
  })

  it("quotes configured credit costs separately from unknown direct-provider prices without sending requests", async () => {
    process.env["OPENRECORD_SEO_DATA_CREDENTIAL"] = PLATFORM
    process.env["RESEARCH_PRICES_MICRO"] = "seo.serp=5000"
    const f = await fixture(),before = seen.length
    const quote = await tool(f.ctx,"quote_research_batch",{ calls: [{ capability: "seo.serp",count: 2 },{ capability: "apps.apple.search",count: 1 }] })
    expect(quote.right.data).toMatchObject({ knownPlatformSubtotalMicro: 10000,completeTotalMicro: 10000 })
    const unknown = await tool(f.ctx,"quote_research_batch",{ calls: [{ capability: "not.a.capability",count: 2 }] })
    expect(unknown.right.data.completeTotalMicro).toBeNull()
    expect(unknown.right.data.calls[0].billing).toBe("UNKNOWN_CAPABILITY")
    expect(seen.length).toBe(before)
  })

  it("serves a priced endpoint on the platform account only with credit, charges it, and refunds a failed call", async () => {
    process.env["OPENRECORD_SEO_DATA_CREDENTIAL"] = PLATFORM
    process.env["RESEARCH_PRICES_MICRO"] = "seo.serp=5000"
    const f = await fixture()
    // No credit: refused before anything is sent, with the balance and the price.
    const before = seen.length
    const poor = await serpRun(f.ctx, "dentist near me")
    expect(poor.right.data).toMatchObject({ status: "INSUFFICIENT_BALANCE", balanceMicro: 0, estimatedCostMicro: 5000 })
    expect(seen.length).toBe(before)
    // With credit: served on the platform credential, charged once, recorded.
    await credit(f.accountId, 12_000)
    const ok = await serpRun(f.ctx, "emergency dentist")
    expect(ok.right.data).toMatchObject({ status: "OBSERVED", coverage: { servedBy: expect.stringMatching(/OpenRecord's own provider account/), cost: "$0.0050" } })
    expect(authOf(seen.length - 1)).toBe(basic(PLATFORM))
    expect(JSON.stringify(ok)).not.toContain("platform-secret-123")
    // The same request on the same day reuses the saved result: no second call, no second charge.
    const sent = seen.length
    expect((await serpRun(f.ctx, "emergency dentist")).right.data).toMatchObject({ status: "OBSERVED", reused: true })
    expect(seen.length).toBe(sent)
    // A failed paid call is refunded.
    upstream = 500
    expect((await serpRun(f.ctx, "teeth whitening")).right.data).toMatchObject({ status: "UNAVAILABLE" })
    const calls = (await pool.query("SELECT credential_source, status, failure, cost_micro FROM research_calls WHERE account_id = $1 ORDER BY started_at", [f.accountId])).rows
    expect(calls).toEqual([
      { credential_source: "PLATFORM", status: "SUCCEEDED", failure: null, cost_micro: "5000" },
      { credential_source: "PLATFORM", status: "FAILED", failure: "UNAVAILABLE", cost_micro: "5000" },
    ])
    const ledger = (await pool.query("SELECT kind, amount_micro FROM research_credit_entries WHERE account_id = $1 ORDER BY created_at, kind", [f.accountId])).rows
    expect(ledger.map(r => [r.kind, Number(r.amount_micro)])).toEqual([["TOPUP", 12000], ["CHARGE", -5000], ["CHARGE", -5000], ["REFUND", 5000]])
    // The agent sees the credit and what was spent.
    const c = await tool(f.ctx, "read_research_credit", {})
    expect(c.right.data).toMatchObject({ balanceMicro: 7000, balance: "$0.0070", last30Days: { calls: 2, paidCalls: 2, spentMicro: 5000 } })
    expect(c.right.data.calls[0]).toMatchObject({ endpoint: "seo.serp", servedBy: "PLATFORM", status: "FAILED", refunded: true })
    // Credit for one account is not another's.
    const other = await fixture()
    expect((await serpRun(other.ctx, "emergency dentist")).right.data).toMatchObject({ status: "INSUFFICIENT_BALANCE", balanceMicro: 0 })
  })

  it("prefers the business's own connection, never metered, and never serves an unpriced endpoint on the platform account", async () => {
    process.env["OPENRECORD_SEO_DATA_CREDENTIAL"] = PLATFORM
    process.env["RESEARCH_PRICES_MICRO"] = "seo.serp=5000"
    const f = await fixture()
    // Unpriced endpoint: unavailable even though the platform credential exists.
    const before = seen.length
    expect((await tool(f.ctx, "run_research", { capability: "seo.backlinks", question: "How strong is rival.com's link profile?", input: { domain: "rival.com" } })).right.data).toMatchObject({ status: "NOT_AVAILABLE" })
    expect(seen.length).toBe(before)
    // The business connects its own account: its credential is used and nothing is charged.
    const web = HttpApp.toWebHandlerLayer(makeRouter(), layer as never)
    try {
      const put = await web.handler(new Request(`http://localhost/api/businesses/${f.businessId}/research-connections/seo_data`, {
        method: "PUT", headers: { cookie: `or_session=${f.session}`, "content-type": "application/json" }, body: JSON.stringify({ credential: OWN }) }))
      expect(put.status).toBe(200)
      const own = await serpRun(f.ctx, "family dentist")
      expect(own.right.data).toMatchObject({ status: "OBSERVED", coverage: { servedBy: "the business's own connection" } })
      expect(own.right.data.coverage.cost).toBeUndefined()
      expect(authOf(seen.length - 1)).toBe(basic(OWN))
      expect((await tool(f.ctx, "run_research", { capability: "seo.backlinks", question: "How strong is rival.com's link profile?", input: { domain: "rival.com" } })).right.data.status).not.toBe("NOT_AVAILABLE")
      // Public endpoints are recorded and never charged.
      expect((await tool(f.ctx, "run_research", { capability: "apps.apple.search", question: "Which apps compete with rival in the store?", input: { term: "rival dental" } })).right.data).toMatchObject({ status: "OBSERVED" })
      const rows = (await pool.query("SELECT endpoint, credential_source, cost_micro FROM research_calls WHERE account_id = $1 ORDER BY started_at", [f.accountId])).rows
      expect(rows).toEqual(expect.arrayContaining([{ endpoint: "seo.serp", credential_source: "BUSINESS", cost_micro: "0" }, { endpoint: "apps.apple.search", credential_source: "PUBLIC", cost_micro: "0" }]))
      expect(Number((await pool.query("SELECT count(*) FROM research_credit_entries WHERE account_id = $1", [f.accountId])).rows[0].count)).toBe(0)
      // The credit page shows the balance, this business's calls and what the platform offers at which price.
      const page = await web.handler(new Request(`http://localhost/api/businesses/${f.businessId}/research-credit`, { headers: { cookie: `or_session=${f.session}` } }))
      expect(page.status).toBe(200)
      const json = await page.json() as { balanceMicro: number; calls: unknown[]; offered: Array<{ endpoint: string; priceMicro: number }> }
      expect(json.balanceMicro).toBe(0)
      expect(json.calls.length).toBeGreaterThanOrEqual(3)
      expect(json.offered).toEqual([expect.objectContaining({ endpoint: "seo.serp", priceMicro: 5000 })])
      expect(JSON.stringify(json)).not.toContain("secret")
    } finally { await web.dispose() }
  })

  it("lets only one of two concurrent paid calls spend the last of the credit", async () => {
    process.env["OPENRECORD_SEO_DATA_CREDENTIAL"] = PLATFORM
    process.env["RESEARCH_PRICES_MICRO"] = "seo.serp=5000"
    const f = await fixture()
    await credit(f.accountId, 5000)
    const both = await Promise.all([serpRun(f.ctx, "dentist open sunday"), serpRun(f.ctx, "dentist open saturday")])
    expect(both.map(r => r.right.data.status).sort()).toEqual(["INSUFFICIENT_BALANCE", "OBSERVED"])
    expect(Number((await pool.query("SELECT sum(amount_micro) AS b FROM research_credit_entries WHERE account_id = $1", [f.accountId])).rows[0].b)).toBe(0)
  })

  it("keeps a paid provider off with no platform credential configured", async () => {
    delete process.env["OPENRECORD_SEO_DATA_CREDENTIAL"]
    process.env["RESEARCH_PRICES_MICRO"] = "seo.serp=5000"
    const f = await fixture()
    await credit(f.accountId, 1_000_000)
    const before = seen.length
    expect((await serpRun(f.ctx, "dentist near me")).right.data).toMatchObject({ status: "NOT_AVAILABLE" })
    expect(seen.length).toBe(before)
  })

  it("stops paid calls at the business's monthly limit, leaves other businesses alone, and runs again once it is raised", async () => {
    process.env["OPENRECORD_SEO_DATA_CREDENTIAL"] = PLATFORM
    process.env["RESEARCH_PRICES_MICRO"] = "seo.serp=5000"
    const f = await fixture()
    await credit(f.accountId, 100000)
    const sibling = String((await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST Sibling') RETURNING id", [f.accountId])).rows[0].id)
    await pool.query("INSERT INTO business_research_budgets(business_id, account_id, monthly_limit_micro) VALUES ($1, $2, 12000)", [f.businessId, f.accountId])
    expect((await serpRun(f.ctx, "dentist one")).right.data).toMatchObject({ status: "OBSERVED" })
    // A failed paid call is refunded and does not count against the limit.
    upstream = 500
    expect((await serpRun(f.ctx, "dentist failing")).right.data.status).not.toBe("OBSERVED")
    upstream = 200
    expect((await serpRun(f.ctx, "dentist two")).right.data).toMatchObject({ status: "OBSERVED" })
    // 10000 spent of 12000: the next 5000 call is refused before anything is sent.
    const before = seen.length
    const stopped = await serpRun(f.ctx, "dentist three")
    expect(stopped.right.data).toMatchObject({ status: "BUDGET_REACHED", limitMicro: 12000, spentMicro: 10000, estimatedCostMicro: 5000 })
    expect(seen.length).toBe(before)
    // The credit is untouched by the refusal, and another business on the account still runs.
    expect((await serpRun({ ...f.ctx, businessId: sibling }, "dentist sibling")).right.data).toMatchObject({ status: "OBSERVED" })
    const read = await tool(f.ctx, "read_research_credit", {})
    expect(read.right.data.monthlyBudget).toMatchObject({ limitMicro: 12000, spentMicro: 10000, remainingMicro: 2000 })
    expect(read.right.data.balanceMicro).toBe(100000 - 15000)
    // Removing the limit lets the call run.
    await pool.query("UPDATE business_research_budgets SET monthly_limit_micro = NULL WHERE business_id = $1", [f.businessId])
    expect((await serpRun(f.ctx, "dentist three")).right.data).toMatchObject({ status: "OBSERVED" })
  })
})
