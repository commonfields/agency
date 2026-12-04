import { SqlClient } from "@effect/sql"
import { Effect, JSONSchema, Schema } from "effect"
import { credentialFor, runEndpoint } from "./endpoints/run.js"
import { LocalReadInput, LocalJobInput } from "./local-business-input.js"
import { LOCAL_PROVIDERS, LOCAL_SOURCES, localRequest } from "./local-business-sources.js"
import { refuse, type AnyCapability, type RunContext } from "./types.js"

export { LocalReadInput } from "./local-business-input.js"
type Input = typeof LocalReadInput.Type | typeof LocalJobInput.Type
const row = (v: unknown): Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {}

const compact = (v: unknown, depth = 0): unknown => {
  if (typeof v === "string") return v.slice(0, 4000)
  if (depth > 7) return "[truncated]"
  if (Array.isArray(v)) return v.slice(0, 50).map(x => compact(x, depth + 1))
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).slice(0, 80).map(([k, x]) => [k, compact(x, depth + 1)]))
  return v
}
export const validJudge = (body: Record<string, unknown>, input: Extract<typeof LocalReadInput.Type, { operation: "judge" }>): boolean => {
  if (typeof body["model"] !== "string" || !body["model"].startsWith("typesafe/jev-1.13")) return false
  const answers = row(body["answers"])
  return Object.entries(input.parameters.questions).every(([id, q]) => {
    const answer = row(answers[id]), probabilities = row(answer["probabilities"])
    return typeof answer["choice"] === "string" && Object.hasOwn(q.criteria, answer["choice"])
      && Object.keys(probabilities).length === Object.keys(q.criteria).length
      && Object.entries(probabilities).every(([label, p]) => Object.hasOwn(q.criteria, label) && typeof p === "number" && Number.isFinite(p) && p >= 0 && p <= 1)
      && Math.abs(Object.values(probabilities).reduce<number>((sum, p) => sum + Number(p), 0) - 1) < 0.02
  })
}

export const localBusinessRead = (ctx: RunContext, input: Input) => Effect.gen(function*() {
  if (input.operation === "meta_ads" && !input.parameters.company_name && !input.parameters.company_domain && !input.parameters.page_id) return refuse("INVALID", "Give a verified company name, domain or Facebook page id.")
  if (input.operation === "bulk_discovery" && !ctx.observationId) return refuse("INVALID", "Start discovery through run_research so the job has a durable idempotency key.")
  const source = LOCAL_SOURCES[input.operation]
  const provider = LOCAL_PROVIDERS.find(p => p.id === source.provider)!
  let request
  if (input.operation === "job_status" || input.operation === "job_results") {
    const sql = yield* SqlClient.SqlClient
    const saved = yield* sql`SELECT findings FROM research_observations WHERE id = ${input.parameters.observationId}
      AND account_id = ${ctx.accountId} AND business_id = ${ctx.businessId}
      AND operation = 'local_business.read' AND status = 'OBSERVED'`
    const findings = row(saved[0]?.["findings"])
    const id = row(findings["answer"])["id"]
    if (findings["operation"] !== "bulk_discovery" || typeof id !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(id)) return refuse("INVALID_JOB", "Use a saved bulk_discovery observation belonging to this business.")
    request = { method: "GET" as const, url: `https://mapsdata.ai/api/v1/jobs/${encodeURIComponent(id)}${input.operation === "job_results" ? "/download?scope=all" : ""}` }
  } else request = localRequest(input, ctx.observationId)
  return yield* runEndpoint({
    id: `local_business.${input.operation}`, provider: provider.id, platform: "local_business", title: input.operation,
    description: "Direct provider research", input: Schema.Unknown, label: "SEEN", cache: "none",
    subject: () => input.operation, request: () => request, docs: provider.connect!.url,
    parse: answer => {
      const body = row(answer)
      if (input.operation === "judge" && !validJudge(body, input)) return { failed: "MALFORMED" }
      if (!Object.keys(body).length || body["success"] === false || body["error"] || body["errors"]) return { failed: "PROVIDER_ERROR" }
      return { status: "OBSERVED", findings: { label: input.operation === "judge" ? "INFERRED" : "SEEN", operation: input.operation, answer: compact(answer) },
        coverage: { billing: "Charged directly by the connected provider under its own plan. OpenRecord adds no relay markup or guaranteed per-business price.", pending: input.operation === "bulk_discovery" || (input.operation === "job_status" && ["queued", "running", "cancelling"].includes(String(body["status"]))), note: "Results are bounded to 50 list items, 80 object fields and 4000 characters per string. Public contact data may be outdated. Preserve unknowns and conflicting identities. A queued job is pending work; poll using the saved observation id." } }
    },
  }, provider)(ctx, input)
})

const PlanInput = Schema.Struct({ query: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(500)), location: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(500)) })
export const LOCAL_BUSINESS_CAPABILITIES: ReadonlyArray<AnyCapability> = [
  {
    id: "local_business.plan", platform: "local_business", title: "Plan local-business discovery and deep research",
    description: "Find local businesses, prospects and competitors. Native workflow: Google Maps, public phone/address/website/email/socials, reviews, live Meta/Google ads, geographic Maps rank, AI visibility and evidence classification. Returns connections and input schemas.",
    source: "DERIVED", label: "INFERRED", cache: "none", input: PlanInput,
    subject: i => `${i.query} in ${i.location}`.slice(0, 300),
    run: (ctx, i) => Effect.gen(function*() {
      const providers = yield* Effect.forEach(LOCAL_PROVIDERS, p => Effect.map(credentialFor(ctx.businessId, p.id), credential => ({ id: p.id, name: p.name, connected: credential !== null, setup: p.connect!.url, billing: p.note })))
      return { status: "OBSERVED" as const, findings: { query: `${i.query} in ${i.location}`, providers, operations: LOCAL_SOURCES, inputs: JSONSchema.make(LocalReadInput), steps: [
        "Search Maps with search and a category plus location in q. Select businesses using returned place ids, coordinates and source URLs.",
        "Read reviews and website; follow only evidenced social identities. Collect phone, address, website and public contact email with timestamps, sources and conflicts.",
        "Find advertiser ids with google_advertisers, then read google_ads. Use meta_ads with a verified name, domain or page id; verify any matched company.",
        "Use maps_rank for a keyword and place_id at validated geographic points (at most nine per request). Report each point independently.",
        "Measure GEO/AI visibility with OpenRecord ai.answers using neutral prompts; distinguish it from Maps rank.",
        "For bulk discovery first inspect usage, validate the canonical category with category_validate, read regions for full state names, and run bulk_validate (a dry run that creates no job). Resolve refusals and quota limits before bulk_discovery. MapsData supports US, Canada, UK and Australia; do not claim worldwide coverage from this source. Submit explicit cities and at most 50 rows with bulk_discovery. Save its observation id, poll local_business.job once per minute, and read job_results after completion. Queued or failed jobs are never completed evidence.",
        "Use judge to classify bounded evidence with choice criteria. Arithmetic and hard filters belong in code. Model decisions are inferences.",
        "Provider credits and subscription rates apply directly. Inspect their current billing and spending limits before research; no fixed $0.08 price or dollar ceiling is promised.",
        "Save a cited table with create_artifact, including identities, contacts, fit reasons, ad evidence, ranks, unknowns and dates. Outreach and publishing keep their approval flows.",
      ] }, coverage: { note: "OpenRecord orchestration with direct provider connections. No treg account or service is used." } }
    }),
  },
  { id: "local_business.read", platform: "local_business", title: "Research a local business with direct providers", description: "Run a typed step from local_business.plan: Maps search, reviews, contacts, social profiles, Meta/Google ads, web research, Maps rank, category/region lookup, usage and a no-job dry run, bounded bulk discovery or evidence classification. Requires the step's own provider connection. Billed by that provider.", source: "CONNECTED_ACCOUNT", label: "SEEN", cache: "day", input: LocalReadInput, subject: (i: typeof LocalReadInput.Type) => `${i.operation}: ${JSON.stringify(i.parameters)}`.slice(0,300), run: localBusinessRead },
  { id: "local_business.job", platform: "local_business", title: "Read a saved local-business discovery job", description: "Poll job_status or get job_results using the original bulk_discovery observationId. Only saved jobs for this business are readable. Poll at most once per minute; download links expire.", source: "CONNECTED_ACCOUNT", label: "SEEN", cache: "none", input: LocalJobInput, subject: i => i.parameters.observationId, run: localBusinessRead },
]
