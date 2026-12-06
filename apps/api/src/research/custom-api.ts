import { createHash } from "node:crypto"
import { HttpRouter,HttpServerResponse } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { Effect,Option,Schema } from "effect"
import { BusinessRepository,type Session } from "@openrecord/db"
import type { ToolContext,ToolDeclaration } from "../agent-registry.js"
import type { AgentToolResult } from "../agent-tools.js"
import { JSONSchema } from "effect"
import { decode,json,operatorSessionFor,readJson,type WithSession } from "../record-routes.js"
import { ImportApi,ImportedSpec,customProvider,importOpenApi,operationInput,operationRequest } from "./openapi.js"
import { credentialFor } from "./endpoints/run.js"
import { prepare,scrub,send } from "./endpoints/http.js"
import { compactJson } from "./endpoints/generated.js"
import { ResearchHttp } from "./net.js"
import { refuse,type AnyCapability } from "./types.js"
import { runResearch } from "./tools.js"

const ProviderId = Schema.String.pipe(Schema.pattern(/^custom_[a-z0-9_]{2,30}$/))
const Prepare = Schema.Struct({ provider: ProviderId,revision: Schema.Int.pipe(Schema.positive()),operationId: Schema.String.pipe(Schema.minLength(1),Schema.maxLength(100)),input: Schema.Record({ key: Schema.String,value: Schema.Unknown }),question: Schema.String.pipe(Schema.minLength(10),Schema.maxLength(500)) })
const Approve = Schema.Struct({ requestHash: Schema.String.pipe(Schema.pattern(/^[0-9a-f]{64}$/)) })
const RequestSchema = Schema.Struct({ method: Schema.Literal("GET","POST","PUT","PATCH","DELETE"),url: Schema.String,query: Schema.optional(Schema.Record({ key: Schema.String,value: Schema.String })),body: Schema.optional(Schema.Unknown) })
const canonical = (value: unknown): string => JSON.stringify(value,(_,v: unknown) => v && !Array.isArray(v) && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) : v)
const redact = (value: unknown,secret: string | null): unknown => JSON.parse(JSON.stringify(scrub(value,secret ? [secret,...secret.split(":")] : [])),(key,value: unknown) => /^(?:password|passwd|secret|client_secret|api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|cookie|private[_-]?key|credential)$/i.test(key) ? "[credential removed]" : value)
const sha = (text: string) => createHash("sha256").update(text).digest("hex")
const noStore = { "cache-control": "no-store" }
const load = (accountId: string,provider: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const row = (yield* sql`SELECT name,spec,revision FROM native_provider_specs WHERE account_id=${accountId} AND provider=${provider}`)[0]
  return row ? { name: String(row["name"]),revision: Number(row["revision"]),spec: yield* Schema.decodeUnknown(ImportedSpec)(row["spec"]) } : null
})

export const customRead = (ctx: ToolContext,manifest: { provider: string;operationId: string;providerRevision: number },question: string,input: Record<string,unknown>) => Effect.gen(function*() {
  const entry = yield* load(ctx.accountId,manifest.provider),op = entry?.spec.operations.find(o => o.id === manifest.operationId)
  if (!entry || !op || op.method !== "GET" || entry.revision !== manifest.providerRevision) return { summary: "Imported operation changed or is not a read; inspect and register its current revision",citations: [],data: { status: "STALE_TOOL" } } satisfies AgentToolResult
  const p = customProvider(manifest.provider,entry.name,entry.spec)
  const capability: AnyCapability = { id: `custom.${sha(`${manifest.provider}:${op.id}:${entry.revision}`).slice(0,40)}`,platform: "custom",title: op.title,source: "CONNECTED_ACCOUNT",label: "SEEN",cache: "day",input: operationInput(op,entry.spec.document),subject: () => `${manifest.provider}/${op.id}`,
    description: "Operator-imported direct API read, using this business's explicitly granted credential.",run: (_,args) => Effect.gen(function*() {
      const token = yield* credentialFor(ctx.businessId,manifest.provider,ctx.accountId)
      if (p.auth.kind !== "none" && !token) return refuse("NOT_CONNECTED","Grant this business a credential for the imported provider.")
      const req = operationRequest(entry.spec,op,args),prepared = prepare(p,req,{ secret: token,bearer: null },process.env)
      if ("refused" in prepared) return refuse(prepared.refused,"The imported provider could not be configured.")
      const transport = Option.getOrUndefined(yield* Effect.serviceOption(ResearchHttp))
      const result = yield* Effect.tryPromise(() => send(p,prepared,transport))
      return result.ok ? { status: "OBSERVED" as const,findings: { result: compactJson(redact(result.json,token)) },coverage: { note: "Operator-imported direct API response, shortened. HTTP acknowledgement does not establish the provider's data quality or a business outcome.",provider: manifest.provider,providerRevision: entry.revision } } : refuse(result.failure,"The direct API read failed; no credential or raw vendor diagnostic is returned.")
    }) }
  return yield* runResearch(ctx,{ capability: capability.id,question,input },undefined,capability)
})

export const prepareCustomAction = (ctx: ToolContext,i: typeof Prepare.Type) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(ctx.accountId,ctx.businessId))) return { summary: "Business not in scope",citations: [],data: { status: "NOT_IN_SCOPE" } } satisfies AgentToolResult
  const entry = yield* load(ctx.accountId,i.provider),op = entry?.spec.operations.find(o => o.id === i.operationId)
  if (!entry || !op || op.method === "GET" || entry.revision !== i.revision) return { summary: "Unknown or stale write operation",citations: [],data: { status: "INVALID_INPUT" } } satisfies AgentToolResult
  const secret = yield* credentialFor(ctx.businessId,i.provider,ctx.accountId)
  if (entry.spec.authentication.kind !== "none" && !secret) return { summary: "Connect this business's imported-provider credential",citations: [],data: { status: "NOT_CONNECTED" } } satisfies AgentToolResult
  const parsed = yield* Effect.try(() => operationRequest(entry.spec,op,i.input)).pipe(Effect.either)
  if (parsed._tag === "Left") return { summary: "Arguments do not match the imported operation contract",citations: [],data: { status: "INVALID_INPUT" } } satisfies AgentToolResult
  const request = parsed.right,serialized = canonical(request)
  if ((secret && serialized.includes(secret)) || /"(?:password|secret|api_key|authorization|cookie|private_key)"\s*:/i.test(serialized)) return { summary: "Credential material cannot be stored in an action payload; use the provider's configured authentication",citations: [],data: { status: "INVALID_INPUT" } } satisfies AgentToolResult
  const sql = yield* SqlClient.SqlClient
  const hash = sha(serialized),credentialHash = sha(secret ?? "NO_CREDENTIAL")
  const row = yield* sql.withTransaction(Effect.gen(function*() {
    yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${`custom-action:${ctx.businessId}:${hash}`},0))`
    const existing = (yield* sql`SELECT id,expires_at FROM native_api_actions WHERE account_id=${ctx.accountId} AND business_id=${ctx.businessId} AND request_hash=${hash} AND provider=${i.provider} AND provider_revision=${entry.revision} AND credential_hash=${credentialHash} AND status='PREPARED' AND expires_at>now() ORDER BY created_at DESC LIMIT 1`)[0]
    return existing ?? (yield* sql`INSERT INTO native_api_actions(account_id,business_id,provider,provider_revision,operation_id,request,request_hash,credential_hash,created_by_user_id)
      VALUES(${ctx.accountId},${ctx.businessId},${i.provider},${entry.revision},${op.id},${serialized}::jsonb,${hash},${credentialHash},${ctx.userId}) RETURNING id,expires_at`)[0]!
  }))
  return { summary: "Exact API request prepared; human approval is required in Channels before it can run",citations: [],data: { status: "NEEDS_APPROVAL",actionId: row["id"],requestHash: hash,request,expiresAt: new Date(String(row["expires_at"])).toISOString(),note: "No request sent. Approval binds this exact method, URL, parameters, body, provider revision and credential. Provider fees may apply. A started or ambiguous request is never replayed automatically." } } satisfies AgentToolResult
})

const ListContracts = Schema.Struct({ provider: Schema.optional(ProviderId) })
export const customApiDeclarations: readonly ToolDeclaration[] = [
  { name: "list_custom_api_contracts",description: "List this account's operator-imported direct APIs and revisions. Pass a provider ID to inspect up to 50 reviewed operations with exact input schemas. No credentials or full source documents returned.",parametersJsonSchema: JSONSchema.make(ListContracts) },
  { name: "call_custom_api_read",description: "Run an operator-imported GET operation at its current provider revision, with its exact input schema. Requires a credential explicitly granted to this business when authenticated. Saves normal scoped research evidence. Cannot run writes or select another host.",parametersJsonSchema: JSONSchema.make(Prepare) },
  { name: "prepare_custom_api_action",description: "Prepare an exact operator-imported API write for human approval. This never sends a request. It binds request hash, provider revision and credential for one hour. The agent cannot approve or execute it. Use only for a requested action after reviewing the provider contract and fees.",parametersJsonSchema: JSONSchema.make(Prepare) },
]
export const dispatchCustomApi = (ctx: ToolContext,name: string,raw: unknown) => Effect.gen(function*() {
  if (name === "list_custom_api_contracts") {
    const input = yield* Schema.decodeUnknown(ListContracts,{ onExcessProperty: "error" })(raw)
    if (input.provider) {
      const entry = yield* load(ctx.accountId,input.provider)
      return { summary: "Imported direct API contracts",citations: [],data: { provider: input.provider,revision: entry?.revision ?? null,origin: entry?.spec.origin ?? null,operations: entry?.spec.operations.slice(0,50).map(op => ({ id: op.id,title: op.title,method: op.method,path: op.path,inputSchema: JSONSchema.make(operationInput(op,entry.spec.document)) })),total: entry?.spec.operations.length ?? 0,note: "GET is read-only by the operator's imported contract. Every write requires separate exact approval; import grants no credential." } } satisfies AgentToolResult
    }
    const sql = yield* SqlClient.SqlClient
    return { summary: "Account's imported direct APIs",citations: [],data: { providers: yield* sql`SELECT provider,name,origin,revision,jsonb_array_length(spec->'operations') AS operations FROM native_provider_specs WHERE account_id=${ctx.accountId} ORDER BY name LIMIT 100` } } satisfies AgentToolResult
  }
  const input = yield* Schema.decodeUnknown(Prepare,{ onExcessProperty: "error" })(raw)
  return yield* (name === "call_custom_api_read" ? customRead(ctx,{ provider: input.provider,providerRevision: input.revision,operationId: input.operationId },input.question,input.input) : prepareCustomAction(ctx,input))
})

export const customApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  const scoped = <E,R>(run: (s: Session,p: Readonly<Record<string,string | undefined>>) => Effect.Effect<HttpServerResponse.HttpServerResponse,E,R>) => operator((s: Session) => Effect.gen(function*() {
    const { params: p } = yield* HttpRouter.RouteContext
    if (!p["id"] || !Schema.is(Schema.UUID)(p["id"]) || !(yield* (yield* BusinessRepository).getScoped(s.accountId,p["id"]))) return yield* json(404,{ _tag: "NotFound" })
    if (p["action"] && !Schema.is(Schema.UUID)(p["action"])) return yield* json(404,{ _tag: "NotFound" })
    return yield* run(s,p)
  })).pipe(Effect.catchAll(e => json(typeof e === "object" && e !== null && "_tag" in e && e._tag === "NotAuthenticated" ? 401 : 500,{ _tag: "CustomApiUnavailable" })))
  return HttpRouter.empty.pipe(
    HttpRouter.get("/api/businesses/:id/custom-providers",scoped((s) => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      return yield* json(200,{ providers: yield* sql`SELECT provider,name,origin,revision,spec->'operations' AS operations,spec->'skipped' AS skipped FROM native_provider_specs WHERE account_id=${s.accountId} ORDER BY name LIMIT 100` },noStore)
    }))),
    HttpRouter.post("/api/businesses/:id/custom-providers",scoped((s) => Effect.gen(function*() {
      const input = decode(ImportApi,yield* readJson)
      if (!input) return yield* json(422,{ _tag: "InvalidOpenApiImport" })
      const parsed = yield* Effect.try(() => importOpenApi(input)).pipe(Effect.either)
      if (parsed._tag === "Left") return yield* json(422,{ _tag: "UnsupportedOpenApiContract" })
      const sql = yield* SqlClient.SqlClient
      const rows = yield* sql`INSERT INTO native_provider_specs(account_id,provider,name,origin,spec,created_by_user_id)
        VALUES(${s.accountId},${input.provider},${input.name},${parsed.right.imported.origin},${JSON.stringify({ ...parsed.right.imported,skipped: parsed.right.skipped })}::jsonb,${s.userId})
        ON CONFLICT(account_id,provider) DO UPDATE SET name=EXCLUDED.name,spec=EXCLUDED.spec,revision=CASE WHEN native_provider_specs.spec=EXCLUDED.spec THEN native_provider_specs.revision ELSE native_provider_specs.revision+1 END,updated_at=now()
        WHERE native_provider_specs.origin=EXCLUDED.origin RETURNING revision`
      return yield* json(rows.length ? 201 : 409,rows.length ? { provider: input.provider,revision: rows[0]!["revision"],imported: parsed.right.imported.operations.map(o => ({ id: o.id,title: o.title,method: o.method,path: o.path })),skipped: parsed.right.skipped } : { _tag: "ProviderOriginIsImmutable" },noStore)
    }))),
    HttpRouter.get("/api/businesses/:id/custom-api-actions",scoped((s,p) => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE native_api_actions SET status='AMBIGUOUS',result=${JSON.stringify({ note: "The dispatcher stopped without a confirmed receipt. Inspect the provider before preparing another request. No automatic replay." })}::jsonb WHERE account_id=${s.accountId} AND business_id=${p["id"]} AND status='RUNNING' AND started_at<now()-interval '2 minutes'`
      return yield* json(200,{ actions: yield* sql`SELECT id,provider,operation_id,provider_revision,request,request_hash,status,expires_at,result FROM native_api_actions WHERE account_id=${s.accountId} AND business_id=${p["id"]} ORDER BY created_at DESC LIMIT 30` },noStore)
    }))),
    HttpRouter.post("/api/businesses/:id/custom-api-actions/:action/approve",scoped((s,p) => Effect.gen(function*() {
      const approval = decode(Approve,yield* readJson)
      if (!approval) return yield* json(422,{ _tag: "InvalidApproval" })
      const sql = yield* SqlClient.SqlClient
      // Lock and mark before dispatch. Crashes, timeouts and lost acknowledgements never trigger replay.
      const claim = yield* sql.withTransaction(Effect.gen(function*() {
        const row = (yield* sql`SELECT * FROM native_api_actions WHERE id=${p["action"]} AND account_id=${s.accountId} AND business_id=${p["id"]} FOR UPDATE`)[0]
        if (!row || row["status"] !== "PREPARED" || row["request_hash"] !== approval.requestHash || new Date(String(row["expires_at"])).getTime() <= Date.now()) return null
        const entry = yield* load(s.accountId,String(row["provider"]))
        const secret = yield* credentialFor(p["id"]!,String(row["provider"]),s.accountId)
        const request = yield* Schema.decodeUnknown(RequestSchema)(row["request"])
        if (!entry || entry.revision !== Number(row["provider_revision"]) || sha(secret ?? "NO_CREDENTIAL") !== row["credential_hash"] || sha(canonical(request)) !== approval.requestHash) return null
        yield* sql`UPDATE native_api_actions SET status='RUNNING',started_at=now(),approved_by_user_id=${s.userId} WHERE id=${p["action"]}`
        return { entry,secret,request,provider: String(row["provider"]) }
      }))
      if (!claim) return yield* json(409,{ _tag: "StaleOrConsumedApproval" })
      const provider = customProvider(claim.provider,claim.entry.name,claim.entry.spec),prepared = prepare(provider,{ ...claim.request,query: claim.request.query ?? {} },{ secret: claim.secret,bearer: null },process.env)
      const transport = Option.getOrUndefined(yield* Effect.serviceOption(ResearchHttp))
      const result = "refused" in prepared ? null : yield* Effect.tryPromise(() => send(provider,prepared,transport)).pipe(Effect.orElseSucceed(() => null))
      const status = result?.ok ? "SUCCEEDED" : !result || ["UNAVAILABLE","MALFORMED","REDIRECTED"].includes(result.failure) ? "AMBIGUOUS" : "FAILED"
      const detail = result?.ok ? { response: compactJson(redact(result.json,claim.secret)),note: "Provider HTTP acknowledgement only. Confirm the external outcome separately. This action cannot be replayed." } : { note: "No confirmed successful acknowledgement. An ambiguous result may have reached the provider; inspect it before preparing a new action. This action cannot be replayed." }
      yield* sql`UPDATE native_api_actions SET status=${status},result=${JSON.stringify(detail)}::jsonb,completed_at=now() WHERE id=${p["action"]} AND status IN ('RUNNING','AMBIGUOUS')`
      return yield* json(200,{ status,...detail },noStore)
    }))),
    HttpRouter.del("/api/businesses/:id/custom-api-actions/:action",scoped((s,p) => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      const rows = yield* sql`UPDATE native_api_actions SET status='CANCELLED',completed_at=now() WHERE id=${p["action"]} AND account_id=${s.accountId} AND business_id=${p["id"]} AND status='PREPARED' RETURNING id`
      return yield* json(rows.length ? 200 : 409,rows.length ? { cancelled: true } : { _tag: "NotPrepared" },noStore)
    }))),
  )
}
