// Proactive Weekly Growth Brief: evaluates every active/draft campaign against
// GA4, Stripe (tagged + window), and first-party script attribution, pairs it
// with pending 1-click bundles and the Experiment Ledger's queued next bets,
// and produces a single Monday-morning action brief.
import { HttpRouter } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { BusinessRepository } from "@openrecord/db"
import { decodeRouteId } from "@openrecord/contracts"
import { Effect, JSONSchema, Schema } from "effect"
import { AgentNotInScope } from "./agent-tool-errors.js"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"
import { campaignResults } from "./campaign-results.js"
import { readCampaignBundle } from "./campaign-bundle.js"
import { readExperimentLedger } from "./experiment-ledger.js"
import { attributionSnippet } from "./campaign-attribution.js"
import { json, operatorSessionFor, type WithSession } from "./record-routes.js"

const PRIVATE = { "cache-control": "no-store" }

export interface WeeklyCampaignPulse {
  readonly campaignId: string
  readonly title: string
  readonly status: string
  readonly bucket: "READY_FOR_VERDICT" | "READY_TO_SHIP" | "COLLECTING_DATA"
  readonly pendingBundleCount: number
  readonly views: number
  readonly conversions: number
  readonly stripeTaggedOrders: number
  readonly suggestedVerdict: "KEEP" | "CHANGE" | "STOP" | "INCONCLUSIVE" | null
  readonly note: string
}

export interface WeeklyGrowthBrief {
  readonly businessId: string
  readonly generatedAt: string
  readonly headline: string
  readonly attributionSnippet: string
  readonly readyForVerdict: ReadonlyArray<WeeklyCampaignPulse>
  readonly readyToShip: ReadonlyArray<WeeklyCampaignPulse>
  readonly collectingData: ReadonlyArray<WeeklyCampaignPulse>
  readonly queuedNextExperiments: ReadonlyArray<{ readonly fromCampaign: string; readonly verdict: string; readonly hypothesis: string; readonly change: string }>
  readonly ledgerSummary: {
    readonly totalDecided: number
    readonly kept: number
    readonly changed: number
    readonly stopped: number
    readonly winRate: number | null
  }
}

const scoped = (accountId: string, businessId: string) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(accountId, businessId))) return yield* Effect.fail(new AgentNotInScope())
})

const sumOrders = (totals: { readonly byCurrency: ReadonlyArray<{ readonly orders: number }> } | undefined): number =>
  totals ? totals.byCurrency.reduce((acc, row) => acc + row.orders, 0) : 0

export const buildWeeklyGrowthBrief = (accountId: string, businessId: string) => Effect.gen(function*() {
  yield* scoped(accountId, businessId)
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT id, brief FROM marketing_campaigns
    WHERE business_id = ${businessId} AND COALESCE(brief->>'status', 'DRAFT') <> 'CLOSED'
    ORDER BY updated_at DESC LIMIT 8`

  const readyForVerdict: WeeklyCampaignPulse[] = []
  const readyToShip: WeeklyCampaignPulse[] = []
  const collectingData: WeeklyCampaignPulse[] = []

  for (const row of rows) {
    const campaignId = String(row["id"])
    const brief = row["brief"] && typeof row["brief"] === "object" ? (row["brief"] as Record<string, unknown>) : {}
    const title = typeof brief["title"] === "string" && brief["title"].trim() ? brief["title"].trim() : "Untitled campaign"
    const status = typeof brief["status"] === "string" ? brief["status"] : "DRAFT"

    const [results, bundle] = yield* Effect.all([
      campaignResults({ accountId, businessId }, campaignId).pipe(Effect.orElseSucceed(() => null)),
      readCampaignBundle(accountId, businessId, campaignId).pipe(Effect.orElseSucceed(() => null)),
    ])

    const pendingBundleCount = bundle?.pendingCount ?? 0
    const scriptViews = results?.scriptAttribution?.pageViews ?? 0
    const ga4Views = results?.traffic.status === "READ" ? results.traffic.sessions : 0
    const hostedViews = results?.totals.views ?? 0
    const views = Math.max(scriptViews, ga4Views, hostedViews)

    const scriptConv = results?.scriptAttribution?.conversions ?? 0
    const ga4Conv = results?.traffic.status === "READ" ? results.traffic.keyEvents : 0
    const hostedConv = results?.totals.inquiries ?? 0
    const conversions = Math.max(scriptConv, ga4Conv, hostedConv)

    const stripeTaggedOrders = results?.revenue.status === "READ" ? sumOrders(results.revenue.attributed?.totals) : 0

    if (results?.sufficiency.sufficient && !results.latestReview) {
      const suggestedVerdict: WeeklyCampaignPulse["suggestedVerdict"] =
        stripeTaggedOrders > 0 || conversions >= 5 ? "KEEP"
        : conversions > 0 ? "CHANGE"
        : "STOP"
      readyForVerdict.push({
        campaignId, title, status, bucket: "READY_FOR_VERDICT", pendingBundleCount, views, conversions, stripeTaggedOrders, suggestedVerdict,
        note: `${views} visits, ${conversions} conversions${stripeTaggedOrders > 0 ? `, ${stripeTaggedOrders} tagged Stripe orders` : ""} — enough evidence to decide.`,
      })
    } else if (pendingBundleCount > 0) {
      readyToShip.push({
        campaignId, title, status, bucket: "READY_TO_SHIP", pendingBundleCount, views, conversions, stripeTaggedOrders, suggestedVerdict: null,
        note: `${pendingBundleCount} deliverable${pendingBundleCount === 1 ? "" : "s"} waiting for 1-click bundle approval.`,
      })
    } else {
      collectingData.push({
        campaignId, title, status, bucket: "COLLECTING_DATA", pendingBundleCount, views, conversions, stripeTaggedOrders, suggestedVerdict: null,
        note: results?.sufficiency.reasons[0] ?? "Collecting campaign data.",
      })
    }
  }

  const ledger = yield* readExperimentLedger(accountId, businessId, { limit: 10 })
  const queuedNextExperiments = ledger.experiments
    .filter(e => e.nextExperiment.change.trim().length > 0 || e.nextExperiment.hypothesis.trim().length > 0)
    .slice(0, 3)
    .map(e => ({
      fromCampaign: e.title,
      verdict: e.verdict,
      hypothesis: e.nextExperiment.hypothesis,
      change: e.nextExperiment.change,
    }))

  const parts: string[] = []
  if (readyForVerdict.length) parts.push(`${readyForVerdict.length} ready for verdict`)
  if (readyToShip.length) parts.push(`${readyToShip.length} bundle${readyToShip.length === 1 ? "" : "s"} ready to ship`)
  if (queuedNextExperiments.length) parts.push(`${queuedNextExperiments.length} next experiment${queuedNextExperiments.length === 1 ? "" : "s"} queued`)
  if (!parts.length) parts.push(collectingData.length ? `${collectingData.length} campaign${collectingData.length === 1 ? "" : "s"} collecting data` : "No active campaigns yet — start one with /campaign")

  return {
    businessId,
    generatedAt: new Date().toISOString(),
    headline: parts.join(" · "),
    attributionSnippet: attributionSnippet(businessId),
    readyForVerdict,
    readyToShip,
    collectingData,
    queuedNextExperiments,
    ledgerSummary: {
      totalDecided: ledger.summary.totalDecided,
      kept: ledger.summary.kept,
      changed: ledger.summary.changed,
      stopped: ledger.summary.stopped,
      winRate: ledger.summary.winRate,
    },
  } satisfies WeeklyGrowthBrief
})

export const weeklyGrowthBriefDeclarations: ReadonlyArray<ToolDeclaration> = [{
  name: "read_weekly_growth_brief",
  description: "Run the proactive Weekly Growth Brief across all active campaigns: surfaces campaigns ready for a KEEP/CHANGE/STOP verdict (using GA4, Stripe tagged orders, and 1-line script attribution), pending bundles ready for 1-click approval, and queued next experiments from the Experiment Ledger. Read-only.",
  parametersJsonSchema: JSONSchema.make(Schema.Struct({})),
}]

export const dispatchWeeklyGrowthBrief = (ctx: ToolContext) => Effect.gen(function*() {
  const brief = yield* buildWeeklyGrowthBrief(ctx.accountId, ctx.businessId)
  return { summary: brief.headline, citations: [], data: brief }
})

export const weeklyGrowthBriefApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  return HttpRouter.empty.pipe(
    HttpRouter.get("/api/businesses/:id/weekly-growth-brief", operator(session => Effect.gen(function*() {
      const { params } = yield* HttpRouter.RouteContext
      const businessId = params["id"] ?? ""
      if (decodeRouteId(businessId)._tag === "Left") return yield* json(404, { _tag: "NotFound" }, PRIVATE)
      const brief = yield* buildWeeklyGrowthBrief(session.accountId, businessId)
      return yield* json(200, brief, PRIVATE)
    })).pipe(Effect.catchAll(e => {
      if (typeof e === "object" && e !== null && "_tag" in e && e._tag === "NotAuthenticated") return json(401, { _tag: "NotAuthenticated" }, PRIVATE)
      if (e instanceof AgentNotInScope) return json(404, { _tag: "NotFound" }, PRIVATE)
      return json(503, { _tag: "WeeklyGrowthBriefUnavailable" }, PRIVATE)
    }))),
  )
}
