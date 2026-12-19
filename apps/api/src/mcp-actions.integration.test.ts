// Outside MCP servers against a disposable PostgreSQL: the team connects a
// server (checked by listing its tools; credential encrypted, never
// returned); the agent lists its tools and calls only those the server marks
// read-only, inside a session the server assigns, with the credential
// scrubbed from results; private addresses are refused; revoking ends it.
import { readFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { HttpApp } from "@effect/platform"
import { Effect, Layer, Redacted } from "effect"
import { dispatchToolSpec } from "./agent-registry.js"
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

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip

suite("reviewed MCP actions (disposable PostgreSQL)", () => {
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
  const seen: Array<{ url: URL; init: FetchInit; body: any }> = []
  const privateHost = false
  let offline = false
  let uncertain = false
  const TOKEN = "mcp-secret-token-123456"
  const tools = [
    { name: "search_reviews", description: "Search public reviews", inputSchema: { type: "object", properties: { q: { type: "string" } } }, annotations: { readOnlyHint: true } },
    { name: "post_reply", description: "Reply to a review", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
  ]
  const transport: HttpTransport = { lookup: async () => [privateHost ? "10.0.0.5" : "93.184.216.34"], fetch: async (raw, init) => {
    const body = JSON.parse(init.body ?? "{}")
    seen.push({ url: new URL(raw), init, body })
    if (offline || (uncertain && body.method === "tools/call")) throw new Error("TEST transport lost")
    const reply = (result: unknown, headers: Record<string, string> = { "content-type": "application/json" }, sse = false) => ({ status: 200, headers,
      body: new TextEncoder().encode(sse ? `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n\n` : JSON.stringify({ jsonrpc: "2.0", id: body.id, result })), peerIp: "93.184.216.34" })
    if (body.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "reviews" } }, { "content-type": "application/json", "mcp-session-id": "sess-42" })
    if (!body.id) return { status: 202, headers: {}, body: new Uint8Array(0), peerIp: "93.184.216.34" }
    if (body.method === "tools/list") return reply({ tools })
    return reply({ content: [{ type: "text", text: `3 reviews for ${body.params.arguments.q}; token was ${init.headers["authorization"]}` }], isError: false }, { "content-type": "text/event-stream" }, true)
  } }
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

  const tool = (ctx: { accountId: string; userId: string; businessId: string }, name: string, args: unknown): Promise<any> =>
    Effect.runPromise(Effect.either(Effect.provide(dispatchToolSpec(ctx, name, args) as never, layer) as Effect.Effect<unknown, unknown>))
  const web = () => HttpApp.toWebHandlerLayer(makeRouter(), layer as never)
  const send = async (h: ReturnType<typeof web>, path: string, init: { method?: string; session?: string; token?: string; origin?: string; body?: unknown }) => {
    const r = await h.handler(new Request(`http://localhost${path}`, { method: init.method ?? "POST",
      headers: { ...(init.session ? { cookie: `or_session=${init.session}` } : {}), ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...(init.origin ? { origin: init.origin } : {}), ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }) }))
    const text = await r.text()
    return { status: r.status, text, json: text ? JSON.parse(text) : null }
  }

  const connect = async (h: ReturnType<typeof web>, f: Awaited<ReturnType<typeof fixture>>, reviewed: boolean) => {
    const r = await send(h, `/api/businesses/${f.businessId}/mcp-connections`, { session: f.session,
      body: { label: "TEST reviewed", url: "https://mcp.reviews.example.test/mcp", credential: TOKEN, allowReviewedActions: reviewed } })
    expect(r.status).toBe(201)
    return String(r.json.id)
  }
  const writes = () => seen.filter(s => s.body.method === "tools/call").length
  it("requires connection opt-in, freezes an encrypted request, and sends only once after exact owner approval", async () => {
    const f = await fixture(), other = await fixture(), h = web()
    try {
      const ro = await connect(h, f, false)
      const args = { connectionId: ro, tool: "post_reply", arguments: { text: "Approved test" }, purpose: "Reply to the selected review", clientRequestId: randomUUID() }
      const before = writes()
      expect((await tool(f.ctx, "prepare_connected_action", args)).right.data.code).toBe("REVIEWED_ACTIONS_DISABLED")
      const id = await connect(h, f, true)
      args.connectionId = id
      const prepared = (await tool(f.ctx, "prepare_connected_action", args)).right.data
      expect(prepared).toMatchObject({ status: "PREPARED", saved: true })
      expect(writes()).toBe(before)
      const stored = (await pool.query("SELECT * FROM mcp_reviewed_actions WHERE id=$1", [prepared.actionId])).rows[0]
      expect(JSON.stringify(stored)).not.toContain("Approved test")
      expect(JSON.stringify(stored)).not.toContain(TOKEN)
      offline = true
      expect((await tool(f.ctx, "prepare_connected_action", args)).right.data.actionId).toBe(prepared.actionId)
      offline = false
      expect((await tool(f.ctx, "prepare_connected_action", { ...args, arguments: { text: "changed" } })).right.data.code).toBe("REQUEST_ID_CONFLICT")
      const path = `/api/businesses/${f.businessId}/mcp-actions/${prepared.actionId}/approve`
      expect((await send(h, path, { session: other.session, body: { requestHash: prepared.requestHash } })).status).toBe(404)
      expect((await send(h, path, { session: f.session, origin: "https://evil.example", body: { requestHash: prepared.requestHash } })).status).toBe(403)
      expect((await send(h, path, { session: f.session, body: { requestHash: "0".repeat(64) } })).status).toBe(409)
      const approvals = await Promise.all([send(h, path, { session: f.session, body: { requestHash: prepared.requestHash } }),send(h, path, { session: f.session, body: { requestHash: prepared.requestHash } })])
      expect(approvals.map(r=>r.status).sort()).toEqual([200,409])
      const done=approvals.find(r=>r.status===200)!
      expect(done.json.status).toBe("SUCCEEDED")
      expect(done.text).not.toContain(TOKEN)
      expect(writes()).toBe(before + 1)
      expect((await send(h, path, { session: f.session, body: { requestHash: prepared.requestHash } })).status).toBe(409)
      expect(writes()).toBe(before + 1)
      await expect(pool.query("UPDATE mcp_reviewed_actions SET status='PREPARED' WHERE id=$1",[prepared.actionId])).rejects.toThrow(/cannot replay/)
      const migration=await readFile(new URL("../../../packages/db/migrations/0142_reviewed_mcp_actions.sql",import.meta.url),"utf8")
      const revision=(await pool.query("SELECT revision FROM mcp_connections WHERE id=$1",[id])).rows[0].revision
      await pool.query(migration)
      await pool.query(migration)
      expect((await pool.query("SELECT revision FROM mcp_connections WHERE id=$1",[id])).rows[0].revision).toBe(revision)
      expect((await pool.query("SELECT status FROM mcp_reviewed_actions WHERE id=$1",[prepared.actionId])).rows[0].status).toBe("SUCCEEDED")
      expect((await tool(other.ctx, "read_connected_action", { actionId: prepared.actionId })).right.data.action).toBeNull()
    } finally { offline = false; await h.dispose() }
  })
  it("never retries uncertain writes and rejects changed connections and tool contracts", async () => {
    const f = await fixture(), h = web()
    try {
      const id = await connect(h, f, true)
      const prepare = async () => (await tool(f.ctx, "prepare_connected_action", { connectionId: id, tool: "post_reply", arguments: { q: "test" }, purpose: "Update selected issue", clientRequestId: randomUUID() })).right.data
      const approve = (a: { actionId: string; requestHash: string }) => send(h, `/api/businesses/${f.businessId}/mcp-actions/${a.actionId}/approve`, { session: f.session, body: { requestHash: a.requestHash } })
      const a = await prepare(), before = writes()
      uncertain = true
      expect((await approve(a)).json.status).toBe("AMBIGUOUS")
      uncertain = false
      expect(writes()).toBe(before + 1)
      expect((await approve(a)).status).toBe(409)
      const b = await prepare()
      tools[1]!.description = "Changed contract"
      expect((await approve(b)).status).toBe(409)
      expect(writes()).toBe(before + 1)
      const c = await prepare()
      await pool.query("UPDATE mcp_connections SET reviewed_actions=false WHERE id=$1", [id])
      expect((await approve(c)).status).toBe(409)
      expect(writes()).toBe(before + 1)
      expect((await tool(f.ctx, "call_connected_tool", { connectionId: id, tool: "post_reply", arguments: {} })).right.data.status).toBe("NOT_READ_ONLY")
    } finally { uncertain = false; tools[1]!.description = "Reply to a review"; await h.dispose() }
  })
  it("refuses credential arguments and cancels prepared actions without calling the server", async () => {
    const f = await fixture(), h = web()
    try {
      const id = await connect(h, f, true), before = writes()
      const args = { connectionId: id, tool: "post_reply", arguments: { q: TOKEN }, purpose: "Update selected issue", clientRequestId: randomUUID() }
      expect((await tool(f.ctx, "prepare_connected_action", args)).right.data.code).toBe("CREDENTIAL_IN_ARGUMENTS")
      const a = (await tool(f.ctx, "prepare_connected_action", { ...args, arguments: { q: "safe" } })).right.data
      const base = `/api/businesses/${f.businessId}/mcp-actions`
      const list = await send(h, base, { method: "GET", session: f.session })
      expect(list.status).toBe(200)
      expect(list.text).not.toContain(TOKEN)
      expect(list.json.actions[0].request.arguments).toEqual({ q: "safe" })
      expect((await send(h, `${base}/${a.actionId}`, { method: "DELETE", session: f.session })).status).toBe(200)
      expect((await send(h, `${base}/${a.actionId}/approve`, { session: f.session, body: { requestHash: a.requestHash } })).status).toBe(409)
      expect(writes()).toBe(before)
    } finally { await h.dispose() }
  })
})
