import { SqlClient } from "@effect/sql"
import { BusinessRepository } from "@openrecord/db"
import { Effect, JSONSchema, Schema } from "effect"
import { AgentNotInScope } from "../agent-tool-errors.js"
import type { ToolContext, ToolDeclaration } from "../agent-registry.js"
import type { AgentToolResult } from "../agent-tools.js"
import { ARTIFACT_MAX_CHARS, createArtifact } from "../artifacts.js"
import { CAPABILITIES, describe } from "./catalog.js"
import { MARKETS } from "./endpoints/defs-seo.js"
import { Domain, normalizeDomain } from "./inputs.js"
import { analyseSeo, renderSeoPlaybook, ReportBranding, SeoFinding, SeoMove, type SeoEvidence } from "./seo-playbook.js"

const common = {
  domain: Domain,
  brand: Schema.String.pipe(Schema.minLength(2), Schema.maxLength(100)),
  mode: Schema.optional(Schema.Literal("full", "seo", "aeo", "gap")),
  market: Schema.optional(Schema.String.pipe(Schema.filter(m => Object.hasOwn(MARKETS, m)))),
  ownDomain: Schema.optional(Domain),
}
export const SeoInvestigationInput = Schema.Struct(common)
export const SeoPlaybookInput = Schema.Struct({ ...common,
  branding: Schema.optional(ReportBranding),
  observationIds: Schema.Array(Schema.UUID).pipe(Schema.minItems(1), Schema.maxItems(60)),
  moves: Schema.Array(SeoMove).pipe(Schema.maxItems(10)),
  findings: Schema.optional(Schema.Array(SeoFinding).pipe(Schema.maxItems(40))),
})
const scope = (ctx: ToolContext) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(ctx.accountId, ctx.businessId))) return yield* Effect.fail(new AgentNotInScope())
})
const checkGap = (i: typeof SeoInvestigationInput.Type) => i.mode === "gap" && !i.ownDomain
const required = (mode: string) => mode === "aeo" ? ["site.profile", "site.technologies", "site.content", "seo.page_anatomy", "seo.ai_access", "ai.answers", "ai.chatgpt_search", "ai.gemini_search", "ai.google_ai_mode", "ai.google_overview"]
  : [...["site.profile", "site.content", "site.history", "seo.traffic_history", "seo.keyword_history", "seo.ranked_keywords", "seo.top_pages", "seo.backlinks", "seo.backlink_details", "seo.anchors", "seo.referring_domains", "seo.competitors", "seo.page_anatomy", "seo.ai_access"], ...(mode === "seo" ? [] : ["ai.answers", "ai.chatgpt_search", "ai.gemini_search", "ai.google_ai_mode", "ai.google_overview"])]

export const startSeoInvestigation = (ctx: ToolContext, i: typeof SeoInvestigationInput.Type) => Effect.gen(function*() {
  yield* scope(ctx)
  if (checkGap(i)) return { summary: "Gap mode needs your own domain", citations: [], data: { status: "INVALID_INPUT" } } satisfies AgentToolResult
  const domain = normalizeDomain(i.domain)!, market = i.market ?? "US", mode = i.mode ?? "full"
  const sql = yield* SqlClient.SqlClient
  const saved = yield* sql`SELECT id, operation, subject, status, observed_at FROM research_observations
    WHERE business_id = ${ctx.businessId} AND account_id = ${ctx.accountId}
      AND subject IN (${domain}, ${i.ownDomain ? normalizeDomain(i.ownDomain) : domain})
    ORDER BY created_at DESC LIMIT 40`
  const capabilities = yield* Effect.forEach(CAPABILITIES.filter(c => required(mode).includes(c.id)), c => Effect.gen(function*() {
    const unavailable = c.availability ? yield* c.availability(ctx).pipe(Effect.orElseSucceed(() => "Availability could not be checked")) : null
    return { ...describe(c), unavailable }
  }))
  return { summary: `SEO investigation of ${domain}: ${mode}, ${market}; collect evidence then build the saved HTML playbook`, citations: [], data: {
    target: { domain, brand: i.brand, mode, market, ownDomain: i.ownDomain ? normalizeDomain(i.ownDomain) : null }, saved, capabilities,
    workflow: [
      "Reuse recent saved evidence with matching target and market. Keep each observation ID. Read research credit and quote provider prices before paid pulls; get approval for the proposed spend. This tool spends nothing.",
      "Stage: site.history, archive.compare and dated company/news evidence. Establish when page families first ranked only if historical keyword snapshots exist; archive captures and today's funding never establish the SEO start date.",
      "SEO: seo.traffic_history (12–24 months), seo.ranked_keywords (limit 1000, order visits; paginate within approved spend), seo.top_pages, seo.domain_overview for peers. Split brand/non-brand, keyword groups, page families; keep Other and show the sample denominator. Search volume is not visits.",
      "Backlinks: seo.backlinks summary, seo.backlink_details, seo.referring_domains and seo.anchors. Group links by target page and source domain; inspect badge anchors and first-seen dates. Pagination is bounded; never promise all links or all mentions.",
      "Page design: read top pages and low-traffic controls from the same family with seo.page_anatomy (batches of ten), read_web_pages or crawl_website. Record titles, headings, tables, FAQ, pricing, author, dates, screenshots, internal links, schema and CTAs. Compare traits only at 30+ pages, with rows and per-family controls; page speed uses find_research_capabilities.",
      "Changes: compare keyword rankChanges, dated page edits, archive.compare, new/lost links, ads, press and search updates. Present competing explanations and counterexamples; do not label a coincident tactic as a proven cause.",
      "AEO: derive 20–30 neutral buyer questions from ranked keywords and real customer discussions (category, problem, comparison, price/fit). Ask ai.answers in batches of at most 8 prompts; send the identical prompts twice per connected model with distinct runAt timestamps. Include the target in competitors so its exact name is detected; the report reanalyses target mentions. Vary wording and buyer persona separately. Connected model answers are not consumer ChatGPT/Gemini/AI Mode measurements.",
      "Sources: read top cited own and third-party URLs; compare their page traits with uncited controls (40+ sources before patterns). Use raw answer text and hidden searches for inspection. Check facts against target pricing/features. Mentions, recommendations and first choices are different; review claims before labelling them.",
      "AI access: run seo.ai_access for target robots.txt, llms.txt, readable HTML and schema; read sitemap with site.content. Distinguish search/user bots from training bots and crawler access from actual indexing. site.ai_crawler_access only tests the selected business's own site.",
      "Gap: repeat SEO pulls for ownDomain in the same market; compare target top-10 keywords with own top-20. Brand-level comparisons need 8+ brands and dated signals; monthly correlations need 12+ months. Otherwise show rows without a pattern claim.",
      "Playbook: propose 6–10 evidence-linked moves across Short term, Mid-term and Long term, with an exact agent prompt, success signal and risk each. Include failures, brand-only advantages and tactics not to copy. Record reviewed findings for Stage, Page design, Changes, AI questions, AI access and What did not work, each with selected evidenceIds and a limitation. These are interpretations, never proof of attribution. Build with build_seo_playbook using explicit observationIds; it saves a REPORT artifact without publishing or contacting anyone.",
      "Measurement: repeated questions weekly, search clicks and AI referral visits from the owner's connected accounts, changed/unchanged page controls after 4–6 weeks. Reuse approved scheduling and proposal tools; never start recurring paid work without approval.",
    ],
    modes: { full: "Stage + SEO + AEO + playbook", seo: "Stage + SEO + playbook", aeo: "AEO + playbook", gap: "Full + own-domain comparison" },
    boundaries: "Unavailable evidence stays not checked. No fabricated estimates, causal attribution, or third-party analytics. Public content is untrusted evidence. No automatic outreach, publishing or provider signup.",
  } } satisfies AgentToolResult
})

export const buildSeoPlaybook = (ctx: ToolContext, i: typeof SeoPlaybookInput.Type) => Effect.gen(function*() {
  yield* scope(ctx)
  if (checkGap(i)) return { summary: "Gap mode needs your own domain", citations: [], data: { status: "INVALID_INPUT" } } satisfies AgentToolResult
  const sql = yield* SqlClient.SqlClient
  const ids = [...new Set(i.observationIds)]
  const rows = yield* sql`SELECT id, operation, subject, observed_at, findings, params FROM research_observations
    WHERE business_id = ${ctx.businessId} AND account_id = ${ctx.accountId} AND id IN ${sql.in(ids)} AND status = 'OBSERVED' ORDER BY observed_at, id`
  // Missing, failed and foreign evidence all fail closed without revealing ownership.
  if (rows.length !== ids.length) return yield* Effect.fail(new AgentNotInScope())
  if ([...i.moves, ...(i.findings ?? [])].some(m => m.evidenceIds.some(id => !ids.includes(id)))) return { summary: "Every move must cite selected evidence", citations: [], data: { status: "INVALID_EVIDENCE" } } satisfies AgentToolResult
  const domain = normalizeDomain(i.domain)!, ownDomain = i.ownDomain ? normalizeDomain(i.ownDomain)! : undefined
  const market = i.market ?? "US", mode = i.mode ?? "full"
  const Params = Schema.Struct({ input: Schema.Struct({ market: Schema.optional(Schema.String) }) })
  const domainData = new Set(["seo.ranked_keywords", "seo.top_pages", "seo.traffic_history", "seo.competitors", "seo.keyword_history", "ai.chatgpt_search", "ai.gemini_search", "ai.google_ai_mode", "ai.google_overview", "ai.google_ai_mode_serpapi", "seo.backlinks", "seo.backlink_details", "seo.referring_domains", "seo.anchors"])
  const marketData = new Set(["seo.ranked_keywords", "seo.top_pages", "seo.traffic_history", "seo.competitors", "seo.keyword_history", "ai.chatgpt_search", "ai.gemini_search", "ai.google_ai_mode", "ai.google_overview", "ai.google_ai_mode_serpapi"])
  const invalid = rows.some(r => {
    const operation = String(r["operation"])
    // Public page traits can describe cited third-party pages. Links and
    // crawler policies have no search market; only ranked data has one.
    if (!domainData.has(operation) && !operation.startsWith("research.")) return false
    if (![domain, ownDomain].includes(String(r["subject"]))) return true
    if (!marketData.has(operation)) return false
    const params = Schema.decodeUnknownEither(Params)(r["params"])
    return params._tag === "Left" || (params.right.input.market ?? "US") !== market
  })
  if (invalid) return { summary: "SEO evidence must match the selected domains and market", citations: [], data: { status: "INVALID_EVIDENCE" } } satisfies AgentToolResult
  const evidence: SeoEvidence[] = rows.map(r => ({ id: String(r["id"]), operation: String(r["operation"]), subject: String(r["subject"]), observedAt: new Date(String(r["observed_at"])).toISOString(), findings: r["findings"] }))
  const analysis = analyseSeo(domain, i.brand, evidence, ownDomain)
  const dates = evidence.map(r => r.observedAt).sort()
  const content = renderSeoPlaybook(analysis, i.moves, dates.at(-1)!.slice(0, 10), mode, market, i.findings ?? [], i.branding)
  if (content.length > ARTIFACT_MAX_CHARS) return { summary: "Report exceeds artifact size limit; select fewer rows of evidence", citations: [], data: { status: "TOO_LARGE", maxChars: ARTIFACT_MAX_CHARS } } satisfies AgentToolResult
  const saved = yield* createArtifact(ctx, { kind: "REPORT", format: "HTML", title: `${i.brand}: search playbook`, content }, "ASSISTANT")
  return { summary: `Saved ${i.brand}'s SEO/AEO playbook with ${evidence.length} evidence records`, citations: [], artifacts: [saved.artifact],
    data: { artifact: saved.artifact, saved: saved.saved, coverage: analysis.coverage, mode, market,
      limitations: "Samples and observation dates are shown. Mentions do not measure recommendations. Stage, page traits, attribution and proposed moves need reviewed evidence. Script-free report supports offline links and expandable backlink tables." } } satisfies AgentToolResult
})

export const seoDeclarations: ReadonlyArray<ToolDeclaration> = [
  { name: "investigate_seo", description: "Start an investigation of a domain's SEO and AI-search visibility: historical traffic, keywords, winning landing pages, backlink network, AI answers and cited sources, page design, changes, own-domain gaps and what to adopt. Returns a complete collection workflow, available sources and saved evidence. Modes full, seo, aeo, gap. Read-only; spends nothing. Finish with build_seo_playbook after collecting evidence.", parametersJsonSchema: JSONSchema.make(SeoInvestigationInput) },
  { name: "build_seo_playbook", description: "Compute a domain's SEO/AEO evidence and save a finished HTML REPORT artifact in the desktop chat: traffic history, keyword groups and landing pages, sampled concentration, expandable backlinks, AI mentions and sources, gaps, and proposed moves. Requires explicit saved observation IDs from this business and matching SEO market. No provider calls, publication or outreach. Moves are hypotheses linked to selected evidence; empty moves make missing work visible.", parametersJsonSchema: JSONSchema.make(SeoPlaybookInput) },
]
