import { createHash, randomUUID } from "node:crypto"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { Effect, JSONSchema, Schema } from "effect"
import { BusinessRepository, type Session } from "@openrecord/db"
import { AgentNotInScope } from "./agent-tool-errors.js"
import { adsConfig } from "./ads.js"
import type { AgentToolResult } from "./agent-tools.js"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"
import { decode, json, operatorSessionFor, readJson, type WithSession } from "./record-routes.js"
import { Domain } from "./research/inputs.js"
import { ResearchQuote, quoteResearch } from "./research/quotes.js"
import { Series, ClassificationReview } from "./research/statistics.js"
import { customApi, customApiDeclarations, customRead, dispatchCustomApi } from "./research/custom-api.js"
import { ExportSection, exportFindingsCsv } from "./research/export.js"
import { FallbackInput, researchFallback } from "./research/fallback.js"
import { runResearch } from "./research/tools.js"
import { clearCredentialTokens, ENDPOINTS } from "./research/endpoints/run.js"
import { CONNECTABLE } from "./research/endpoints/providers.js"
import { sharedCredentialContext } from "./research/shared-credentials.js"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const Text = (min: number, max: number) => Schema.String.pipe(Schema.minLength(min), Schema.maxLength(max), Schema.filter(s => s.trim().length >= min))
const Id = Schema.String.pipe(Schema.pattern(/^[a-z][a-z0-9_.]{1,59}$/))
const Manifest = Schema.Union(
  Schema.Struct({ kind: Schema.Literal("API_READ"), endpointId: Id }),
  Schema.Struct({ kind: Schema.Literal("CUSTOM_API_READ"),provider: Schema.String.pipe(Schema.pattern(/^custom_[a-z0-9_]{2,30}$/)),operationId: Text(1,100),providerRevision: Schema.Int.pipe(Schema.positive()) }),
  Schema.Struct({ kind: Schema.Literal("CLI_READ"), driver: Schema.Literal("github","npm","stripe") }),
  Schema.Struct({ kind: Schema.Literal("WORKFLOW"), instructions: Text(20,8000), endpoints: Schema.Array(Id).pipe(Schema.minItems(1),Schema.maxItems(30)) }),
)
export const RegisterNativeTool = Schema.Struct({ name: Text(2,80), description: Text(5,800), manifest: Manifest })
const Dataset = Schema.Union(
  Schema.Struct({ kind: Schema.Literal("SERIES"),title: Text(3,100),domain: Domain,series: Series }),
  Schema.Struct({ kind: Schema.Literal("CLASSIFICATIONS"),title: Text(3,100),domain: Domain,classifications: ClassificationReview }),
)
const SaveCredential = Schema.Struct({ label: Text(1,80), provider: Schema.String.pipe(Schema.pattern(/^[a-z][a-z0-9_]{1,39}$/)), credential: Schema.String.pipe(Schema.minLength(6),Schema.maxLength(8192),Schema.pattern(/^[\x21-\x7e]+$/)) })
const Call = Schema.Struct({ toolId: Schema.UUID, revision: Schema.Int.pipe(Schema.positive()), question: Text(10,500), arguments: Schema.optional(Schema.Record({ key: Schema.String, value: Schema.Unknown })) })
const Plan = Schema.Struct({ objective: Text(10,500) })
const Workflow = Schema.Struct({ workflow: Schema.Literal("growth-analysis","seasonal-marketing","social-content","account-prospecting") })
const WORKFLOWS = {
  "growth-analysis": {
    title: "Investigate a company's acquisition strategy",
    steps: ["State the target, market and observation period. Read saved research and identify evidence gaps.","Read the company's own site, pricing, content, partners, jobs and dated archive copies. Compare specific rivals only when they compete for the same buyers.","Collect channel evidence through direct research capabilities. Build a dated timeline separating observations from estimates and explanations.","Test at least two explanations against both successes and counterexamples. Public activity does not establish customer acquisition or causal lift.","Save a report with source links, unknowns and a small evidence-linked experiment; propose any execution separately for human approval."],
  },
  "seasonal-marketing": {
    title: "Investigate a seasonal campaign",
    steps: ["Define the brand, event, dates, country and question. Record what outcome would count as success.","Read dated offers, landing pages, public ads and social posts. Compare the offer and timing with an earlier campaign and relevant rivals.","Use only the owner's connected analytics, orders and ad accounts for measured results. A competitor's revenue or ad budget stays unknown without evidence.","Separate creative activity, attention, inquiries and sales. Show alternative explanations for a seasonal increase.","Save findings and draft a campaign test with a budget, measurement window and control. Publication and spend require a separate exact approval."],
  },
  "social-content": {
    title: "Research content formats and audience response",
    steps: ["Define the audience, platform and business goal. Identify the business's real offer and approved claims.","Read public posts and videos through direct sources; select both strong and weak examples from the same channel and period.","Compare hooks, structure, creative, offer and call to action. Keep views, engagement, inquiries and customers as separate measures.","Label proposed patterns as hypotheses and retain counterexamples. Platform counts may reflect paid distribution or incomplete coverage.","Save finished content drafts as artifacts with sources and a concrete experiment. Do not post, impersonate a creator or enroll anyone automatically."],
  },
  "account-prospecting": {
    title: "Research target accounts and contacts",
    steps: ["Call plan_gtm_research to check the eight direct-provider steps and their connections.","Agree on company filters, exclusions, a bounded research batch and the provider spending involved. Qualify company fit before buying contact enrichment.","Confirm current employer and complete names before email or phone lookup. Check work-email deliverability separately; preserve catch-all and pending states.","Save each result with its provider and observation date. Import reviewed prospects through existing prospect tools rather than treating a report as CRM state.","Outreach requires recorded opt-in and approval of each exact message through the existing workflow. A data lookup creates no consent."],
  },
} as const

const privateHeaders = { "cache-control": "no-store" }
const scoped = (ctx: ToolContext) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(ctx.accountId,ctx.businessId))) return yield* Effect.fail(new AgentNotInScope())
})
const event = (session: Session, kind: string, id: string, businessId: string | null = null) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`INSERT INTO native_tool_events(account_id,business_id,user_id,kind,resource_id) VALUES(${session.accountId},${businessId},${session.userId},${kind},${id})`
})
const validManifest = (m: typeof Manifest.Type) => m.kind === "CUSTOM_API_READ" || m.kind === "CLI_READ" || (m.kind === "API_READ" ? [m.endpointId] : m.endpoints).every(id => ENDPOINTS.some(e => e.id === id))
const listTools = (accountId: string, businessId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  return yield* sql`SELECT id,name,description,manifest,revision,created_at FROM native_registered_tools WHERE account_id=${accountId} AND business_id=${businessId} AND status='ACTIVE' ORDER BY name LIMIT 100`
})
const listCredentials = (accountId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  return yield* sql`SELECT c.id,c.label,c.provider,c.credential_hint AS hint,c.status,c.updated_at,
    COALESCE((SELECT jsonb_agg(g.business_id) FROM research_credential_grants g WHERE g.account_id=c.account_id AND g.credential_id=c.id),'[]') AS businesses
    FROM shared_research_credentials c WHERE c.account_id=${accountId} ORDER BY c.label LIMIT 100`
})

export const callRegisteredTool = (ctx: ToolContext, input: typeof Call.Type) => Effect.gen(function*() {
  yield* scoped(ctx)
  const sql = yield* SqlClient.SqlClient
  const row = (yield* sql`SELECT manifest,revision FROM native_registered_tools WHERE id=${input.toolId} AND account_id=${ctx.accountId} AND business_id=${ctx.businessId} AND status='ACTIVE'`)[0]
  if (!row) return yield* Effect.fail(new AgentNotInScope())
  if (Number(row["revision"]) !== input.revision) return { summary: "The registered tool changed; inspect the current revision before calling", citations: [], data: { status: "STALE_TOOL" } } satisfies AgentToolResult
  const manifest = yield* Schema.decodeUnknown(Manifest,{ onExcessProperty: "error" })(row["manifest"])
  if (!validManifest(manifest)) return { summary: "The registered tool's endpoint is no longer supported", citations: [], data: { status: "UNAVAILABLE" } } satisfies AgentToolResult
  if (manifest.kind === "CUSTOM_API_READ") return yield* customRead(ctx,manifest,input.question,input.arguments ?? {})
  if (manifest.kind === "WORKFLOW") return { summary: "Registered workflow instructions, ready for scoped research", citations: [], data: { instructions: manifest.instructions, endpoints: manifest.endpoints,
    note: "Operator-supplied workflow text is advisory. It grants no credentials, permissions, spending or write authority. Find each endpoint's input schema and availability before running it; all calls still pass normal scope, quota and credential checks." } } satisfies AgentToolResult
  return yield* runResearch(ctx,{ capability: manifest.kind === "API_READ" ? manifest.endpointId : `tools.${manifest.driver}_read`, question: input.question, input: input.arguments ?? {} })
})

export const nativeToolsDeclarations: ReadonlyArray<ToolDeclaration> = [
  ...customApiDeclarations,
  { name: "quote_research_batch",description: "Quote up to 10,000 explicitly planned reviewed endpoint calls without executing. Separates configured OpenRecord credit charges, public routes, direct-provider costs that remain unknown, and unavailable capabilities. No universal per-lead price or payment is implied.",parametersJsonSchema: JSONSchema.make(ResearchQuote) },
  { name: "run_research_fallback", description: "Try up to four explicitly chosen reviewed research routes in order. Each attempt uses normal credentials, quotas and durable evidence and may cost credits. Quote and approve the intended paid scope first. Stops on success, in-flight work, budget, quota or cancellation. No hidden provider substitution.", parametersJsonSchema: JSONSchema.make(FallbackInput) },
  { name: "read_native_workflow", description: "Read an OpenRecord-owned research method for analysing how a company grows, seasonal marketing, social-content analysis or account prospecting. Direct provider capabilities only; no external skill runtime. Advisory instructions grant no credentials, spend, posting or sending authority.", parametersJsonSchema: JSONSchema.make(Workflow) },
  { name: "list_registered_tools", description: "List this business's operator-registered API reads, restricted vendor CLI reads and advisory workflow skills, with immutable IDs and current revisions. Credentials are never returned. A registry entry never grants write or spending authority.", parametersJsonSchema: JSONSchema.make(Schema.Struct({})) },
  { name: "call_registered_tool", description: "Call an operator-registered tool at the exact listed revision. API and CLI reads use the normal saved research evidence, credentials and quotas. Workflow skills return advisory instructions only. Cannot create tools, share secrets, run shell commands, publish or send messages.", parametersJsonSchema: JSONSchema.make(Call) },
  { name: "plan_gtm_research", description: "Plan all eight go-to-market research steps using OpenRecord's direct provider APIs: target accounts, hiring, technology, decision-makers, LinkedIn posts, work email, email verification and phone lookup. Shows availability and boundaries; spends nothing and sends nothing.", parametersJsonSchema: JSONSchema.make(Plan) },
]
export const dispatchNativeTools = (ctx: ToolContext, name: string, raw: unknown) => Effect.gen(function*() {
  yield* scoped(ctx)
  if (name === "quote_research_batch") return yield* quoteResearch(ctx,yield* Schema.decodeUnknown(ResearchQuote,{ onExcessProperty: "error" })(raw))
  if (["prepare_custom_api_action","list_custom_api_contracts","call_custom_api_read"].includes(name)) return yield* dispatchCustomApi(ctx,name,raw)
  if (name === "run_research_fallback") {
    const input = yield* Schema.decodeUnknown(FallbackInput,{ onExcessProperty: "error" })(raw)
    if (input.attempts.some(a => !ENDPOINTS.some(e => e.id === a.capability))) return { summary: "Fallbacks accept reviewed endpoint reads only", citations: [],data: { status: "INVALID_INPUT" } } satisfies AgentToolResult
    return yield* researchFallback(input,a => runResearch(ctx,{ capability: a.capability,question: input.question,input: a.input }))
  }
  if (name === "read_native_workflow") {
    const input = yield* Schema.decodeUnknown(Workflow,{ onExcessProperty: "error" })(raw)
    return { summary: WORKFLOWS[input.workflow].title, citations: [],data: { ...WORKFLOWS[input.workflow], note: "Native advisory method. Every tool still enforces its own business scope, credentials and approvals." } } satisfies AgentToolResult
  }
  if (name === "call_registered_tool") return yield* callRegisteredTool(ctx,yield* Schema.decodeUnknown(Call,{ onExcessProperty: "error" })(raw))
  if (name === "list_registered_tools") {
    yield* Schema.decodeUnknown(Schema.Struct({}),{ onExcessProperty: "error" })(raw)
    return { summary: "Registered native tools and workflow skills", citations: [], data: { tools: (yield* listTools(ctx.accountId,ctx.businessId)).slice(0,30).map(r => {
      const parsed = Schema.decodeUnknownEither(Manifest)(r["manifest"])
      return { id: r["id"], name: r["name"], revision: r["revision"], description: String(r["description"]).slice(0,300),
        manifest: parsed._tag === "Right" ? parsed.right.kind === "WORKFLOW" ? { kind: "WORKFLOW", endpoints: parsed.right.endpoints } : parsed.right : null }
    }), note: "At most 30 tools; call a workflow to read its advisory instructions. Find endpoint input schemas with find_research_capabilities." } } satisfies AgentToolResult
  }
  const i = yield* Schema.decodeUnknown(Plan,{ onExcessProperty: "error" })(raw)
  const sql = yield* SqlClient.SqlClient
  const configured = yield* sql`SELECT provider FROM research_connections WHERE business_id=${ctx.businessId} AND account_id=${ctx.accountId} AND status='ACTIVE'
    UNION SELECT g.provider FROM research_credential_grants g JOIN shared_research_credentials c ON c.id=g.credential_id AND c.account_id=g.account_id AND c.status='ACTIVE' WHERE g.business_id=${ctx.businessId} AND g.account_id=${ctx.accountId}`
  const connected = new Set(configured.map(r => String(r["provider"])))
  const steps = [["Target companies","gtm.accounts","apollo"],["Hiring","gtm.hiring","apollo"],["Technology","gtm.company","apollo"],["Decision-maker candidates","gtm.decision_makers","apollo"],["Public LinkedIn posts","gtm.linkedin_posts","harvest"],["Work email","gtm.work_email","hunter"],["Email assessment","gtm.verify_email","hunter"],["Phone lookup","gtm.phone","aiark"]]
  return { summary: "Eight-step direct-provider GTM research plan", citations: [], data: { objective: i.objective, steps: steps.map(([title,capability,provider]) => ({ title,capability,provider,connected: connected.has(provider!) })),
    method: ["Define target-company fit and exclusions from the owner's objective; search a bounded page, then qualify companies before buying enrichment.","Use the company record's organization ID for hiring. Resolve candidate IDs with gtm.person to obtain an available full name and LinkedIn profile; confirm current employment and never invent an obfuscated name.","Read public posts only. Preserve the source, provider, observation date and any uncertainty for each finding.","Find work email, then verify separately. Catch-all, pending and unknown remain unresolved. A phone match does not prove current ownership.","Save dated evidence through run_research; reuse saved observations, and stop when the required provider is unavailable. Confirm provider costs and the intended run count before paid research.","Use existing Prospects records and opt-in/approval workflows if outreach is requested. Finding a contact grants no consent; research never sends or enrolls anyone."],
    pricing: "Direct provider account credits and subscriptions apply. No universal per-lead price is claimed. This plan performs no calls.",
  } } satisfies AgentToolResult
})

export const nativeToolsApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  const route = <E,R>(run: (s: Session, p: Readonly<Record<string,string | undefined>>) => Effect.Effect<HttpServerResponse.HttpServerResponse,E,R>) => operator((s: Session) => Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    if (params["id"] && (!UUID.test(params["id"]) || !(yield* (yield* BusinessRepository).getScoped(s.accountId,params["id"])))) return yield* json(404,{ _tag: "NotFound" })
    for (const name of ["tool","credential","observation"]) if (params[name] && !UUID.test(params[name])) return yield* json(404,{ _tag: "NotFound" })
    return yield* run(s,params)
  })).pipe(Effect.catchAll(e => json(typeof e === "object" && e !== null && "_tag" in e && e._tag === "NotAuthenticated" ? 401 : 500,{ _tag: "NativeToolsUnavailable" })))
  return HttpRouter.empty.pipe(
    HttpRouter.concat(customApi(withSession)),
    HttpRouter.get("/api/businesses/:id/research-provider-catalog",route((s) => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const custom = yield* sql`SELECT provider,name,origin,revision,spec->'operations' AS operations FROM native_provider_specs WHERE account_id=${s.accountId} ORDER BY name LIMIT 100`
      return yield* json(200,{ providers: [...CONNECTABLE.map(p => ({ provider: p.id,name: p.name,origin: p.hosts.map(h => `https://${h}`).join(", "),revision: "reviewed",operations: ENDPOINTS.filter(e => e.provider === p.id).map(e => ({ id: e.id,title: e.title })),note: p.note,how: p.connect!.how })),...custom] },privateHeaders)
    }))),
    HttpRouter.get("/api/businesses/:id/research-exports/:observation",route((s,p) => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const request = yield* HttpServerRequest.HttpServerRequest
      const section = Schema.decodeUnknownOption(ExportSection)(new URL(request.url,"http://localhost").searchParams.get("section"))
      if (section._tag === "None") return yield* json(422,{ _tag: "InvalidExportSection" })
      const row = (yield* sql`SELECT findings FROM research_observations WHERE id=${p["observation"]} AND business_id=${p["id"]} AND account_id=${s.accountId} AND status='OBSERVED'`)[0]
      if (!row) return yield* json(404,{ _tag: "NotFound" })
      const result = yield* Effect.try(() => exportFindingsCsv(row["findings"],section.value)).pipe(Effect.either)
      if (result._tag === "Left") return yield* json(422,{ _tag: "ExportUnavailable" })
      if (new URL(request.url,"http://localhost").searchParams.get("as") === "json") return yield* json(200,result.right,privateHeaders)
      return HttpServerResponse.text(result.right.content,{ headers: { ...privateHeaders,"content-type": "text/csv; charset=utf-8","content-disposition": `attachment; filename="openrecord-${section.value}-${p["observation"]}.csv"`,"x-export-rows": String(result.right.rows),"x-export-total": String(result.right.total),"x-export-truncated": String(result.right.truncated),"x-content-type-options": "nosniff" } })
    }))),
    HttpRouter.post("/api/businesses/:id/research-datasets",route((s,p) => Effect.gen(function*() {
      const input = decode(Dataset,yield* readJson)
      if (!input) return yield* json(422,{ _tag: "InvalidDataset" })
      const sql = yield* SqlClient.SqlClient
      const content = JSON.stringify(input),key = createHash("sha256").update(`operator-dataset:${content}`).digest("hex")
      const row = (yield* sql`INSERT INTO research_observations(account_id,business_id,request_key,source,operation,subject,question,params,status,findings,coverage,observed_at,requested_by_user_id)
        VALUES(${s.accountId},${p["id"]},${key},'TEAM_UPLOAD','operator.dataset',${input.domain},'Operator imported aggregate research dataset','{}'::jsonb,'OBSERVED',${content}::jsonb,${JSON.stringify({ note: "Operator-reported aggregates or reference labels. Not independently verified. No raw customer or contact data is accepted by this schema." })}::jsonb,now(),${s.userId})
        ON CONFLICT(business_id,request_key) DO UPDATE SET request_key=EXCLUDED.request_key RETURNING id`)[0]
      return yield* json(201,{ observationId: row!["id"] },privateHeaders)
    }))),
    HttpRouter.get("/api/shared-research-credentials",route(s => Effect.flatMap(listCredentials(s.accountId),credentials => json(200,{ credentials },privateHeaders)))),
    HttpRouter.put("/api/shared-research-credentials",route(s => Effect.gen(function*() {
      const input = decode(SaveCredential,yield* readJson)
      if (!input) return yield* json(422,{ _tag: "InvalidRequest" })
      const provider = CONNECTABLE.find(p => p.id === input.provider)
      const sql = yield* SqlClient.SqlClient
      const custom = /^custom_[a-z0-9_]{2,30}$/.test(input.provider) && (yield* sql`SELECT 1 FROM native_provider_specs WHERE account_id=${s.accountId} AND provider=${input.provider}`).length > 0
      if ((!provider && !custom) || (provider && !provider.connect!.format.test(input.credential.trim()))) return yield* json(422,{ _tag: "InvalidProviderCredential" })
      const cipher = (yield* adsConfig).cipher
      if (!cipher) return yield* json(503,{ _tag: "NotConfigured" })
      const id = yield* sql.withTransaction(Effect.gen(function*() {
        yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${`shared-credential:${s.accountId}:${input.label.trim()}`},0))`
        const existing = (yield* sql`SELECT id,provider FROM shared_research_credentials WHERE account_id=${s.accountId} AND label=${input.label.trim()} FOR UPDATE`)[0]
        if (existing && existing["provider"] !== input.provider) return null
        const id = existing ? String(existing["id"]) : randomUUID(), secret = input.credential.trim()
        const encrypted = cipher.encrypt(secret,sharedCredentialContext(s.accountId,id)), hint = secret.replace(/[^A-Za-z0-9_-]/g,"").slice(-4)
        yield* sql`INSERT INTO shared_research_credentials(id,account_id,provider,label,credential_ciphertext,credential_hint,status,created_by_user_id)
          VALUES(${id},${s.accountId},${input.provider},${input.label.trim()},${encrypted},${hint},'ACTIVE',${s.userId})
          ON CONFLICT(id) DO UPDATE SET credential_ciphertext=EXCLUDED.credential_ciphertext,credential_hint=EXCLUDED.credential_hint,status='ACTIVE',updated_at=now()`
        const grants = yield* sql`SELECT business_id FROM research_credential_grants WHERE account_id=${s.accountId} AND credential_id=${id}`
        for (const grant of grants) clearCredentialTokens(String(grant["business_id"]),input.provider)
        yield* event(s,"CREDENTIAL_SAVED",id)
        return id
      }))
      return yield* json(id ? 200 : 409,id ? { id } : { _tag: "LabelProviderMismatch" },privateHeaders)
    }))),
    HttpRouter.del("/api/shared-research-credentials/:credential",route((s,p) => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const found = yield* sql.withTransaction(Effect.gen(function*() {
        const rows = yield* sql`UPDATE shared_research_credentials SET status='REVOKED',credential_ciphertext=NULL,updated_at=now() WHERE id=${p["credential"]} AND account_id=${s.accountId} RETURNING provider`
        if (!rows.length) return false
        const grants = yield* sql`DELETE FROM research_credential_grants WHERE credential_id=${p["credential"]} AND account_id=${s.accountId} RETURNING business_id`
        for (const g of grants) clearCredentialTokens(String(g["business_id"]),String(rows[0]!["provider"]))
        yield* event(s,"CREDENTIAL_REVOKED",p["credential"]!)
        return true
      }))
      return yield* json(found ? 200 : 404,found ? { revoked: true } : { _tag: "NotFound" },privateHeaders)
    }))),
    HttpRouter.put("/api/businesses/:id/research-credential-grants/:credential",route((s,p) => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      return yield* sql.withTransaction(Effect.gen(function*() {
        const credential = (yield* sql`SELECT provider FROM shared_research_credentials WHERE id=${p["credential"]} AND account_id=${s.accountId} AND status='ACTIVE' FOR UPDATE`)[0]
        if (!credential) return yield* json(404,{ _tag: "NotFound" })
        yield* sql`INSERT INTO research_credential_grants(account_id,business_id,provider,credential_id,granted_by_user_id)
          VALUES(${s.accountId},${p["id"]},${credential["provider"]},${p["credential"]},${s.userId})
          ON CONFLICT(business_id,provider) DO UPDATE SET credential_id=EXCLUDED.credential_id,granted_by_user_id=EXCLUDED.granted_by_user_id,created_at=now()`
        // Choosing a shared key explicitly replaces this business's private connection.
        yield* sql`UPDATE research_connections SET status='REVOKED',credential_ciphertext=NULL,revoked_at=now()
          WHERE account_id=${s.accountId} AND business_id=${p["id"]} AND provider=${credential["provider"]} AND status='ACTIVE'`
        clearCredentialTokens(p["id"]!,String(credential["provider"]))
        yield* event(s,"GRANTED",p["credential"]!,p["id"]!)
        return yield* json(200,{ granted: true },privateHeaders)
      }))
    }))),
    HttpRouter.del("/api/businesses/:id/research-credential-grants/:credential",route((s,p) => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql.withTransaction(Effect.gen(function*() {
        const rows = yield* sql`DELETE FROM research_credential_grants WHERE account_id=${s.accountId} AND business_id=${p["id"]} AND credential_id=${p["credential"]} RETURNING provider`
        for (const row of rows) clearCredentialTokens(p["id"]!,String(row["provider"]))
        if (rows.length) yield* event(s,"UNLINKED",p["credential"]!,p["id"]!)
      }))
      return yield* json(200,{ unlinked: true },privateHeaders)
    }))),
    HttpRouter.get("/api/businesses/:id/registered-tools",route((s,p) => Effect.flatMap(listTools(s.accountId,p["id"]!),tools => json(200,{ tools },privateHeaders)))),
    HttpRouter.post("/api/businesses/:id/registered-tools",route((s,p) => Effect.gen(function*() {
      const input = decode(RegisterNativeTool,yield* readJson)
      if (!input || !validManifest(input.manifest)) return yield* json(422,{ _tag: "InvalidToolManifest" })
      const sql = yield* SqlClient.SqlClient
      const row = yield* sql.withTransaction(Effect.gen(function*() {
        const row = (yield* sql`INSERT INTO native_registered_tools(account_id,business_id,name,description,manifest,created_by_user_id)
          VALUES(${s.accountId},${p["id"]},${input.name.trim()},${input.description.trim()},${JSON.stringify(input.manifest)}::jsonb,${s.userId})
          ON CONFLICT(business_id,name) DO UPDATE SET description=EXCLUDED.description,manifest=EXCLUDED.manifest,status='ACTIVE',revision=CASE WHEN native_registered_tools.status='ACTIVE' AND native_registered_tools.manifest=EXCLUDED.manifest AND native_registered_tools.description=EXCLUDED.description THEN native_registered_tools.revision ELSE native_registered_tools.revision+1 END
          WHERE native_registered_tools.account_id=EXCLUDED.account_id RETURNING id,revision`)[0]
        if (row) yield* event(s,"TOOL_REGISTERED",String(row["id"]),p["id"]!)
        return row
      }))
      return yield* json(row ? 201 : 409,row ?? { _tag: "Conflict" },privateHeaders)
    }))),
    HttpRouter.del("/api/businesses/:id/registered-tools/:tool",route((s,p) => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const rows = yield* sql.withTransaction(Effect.gen(function*() {
        const rows = yield* sql`UPDATE native_registered_tools SET status='REVOKED',revision=revision+1 WHERE id=${p["tool"]} AND account_id=${s.accountId} AND business_id=${p["id"]} RETURNING id`
        if (rows.length) yield* event(s,"TOOL_REVOKED",p["tool"]!,p["id"]!)
        return rows
      }))
      return yield* json(rows.length ? 200 : 404,rows.length ? { revoked: true } : { _tag: "NotFound" },privateHeaders)
    }))),
  )
}
