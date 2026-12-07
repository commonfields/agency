// Compounding Experiment Ledger: the structured, outcome-backed record of every
// decided marketing campaign and approved growth experiment for one business.
//
// Unlike free-text memory notes, every row in this ledger is anchored to an
// immutable server-stored review snapshot (traffic, inquiries, Stripe revenue
// window, delivery state, sufficiency) and a human-decided verdict (KEEP,
// CHANGE, STOP, INCONCLUSIVE). The ledger is automatically injected into every
// agent turn via loadResumeContext so each next campaign compounds on verified
// wins and avoids repeating stopped bets.
import { HttpRouter } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { BusinessRepository, type Session } from "@openrecord/db"
import { decodeRouteId } from "@openrecord/contracts"
import { Effect, JSONSchema, Schema } from "effect"
import { AgentNotInScope } from "./agent-tool-errors.js"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"
import { json, operatorSessionFor, type WithSession } from "./record-routes.js"

const PRIVATE = { "cache-control": "no-store" }

export type ExperimentVerdict = "KEEP" | "CHANGE" | "STOP" | "INCONCLUSIVE"

export interface ExperimentEvidenceSummary {
  readonly views: number
  readonly inquiries: number
  readonly ga4Sessions: number | null
  readonly ga4KeyEvents: number | null
  readonly stripeCurrentOrders: number | null
  readonly stripePreviousOrders: number | null
  readonly stripePayingCustomers: number | null
  readonly stripeAttributedOrders: number | null
  readonly stripeAttributedRevenue: string | null
  readonly evidenceSufficient: boolean
}

export interface ExperimentLedgerEntry {
  readonly reviewId: string
  readonly campaignId: string
  readonly title: string
  readonly channel: string
  readonly hypothesis: string
  readonly target: string
  readonly verdict: ExperimentVerdict
  readonly summary: string
  readonly nextExperiment: { readonly hypothesis: string; readonly change: string }
  readonly decidedAt: string
  readonly evidence: ExperimentEvidenceSummary
}

export interface ChannelRollup {
  readonly channel: string
  readonly total: number
  readonly kept: number
  readonly changed: number
  readonly stopped: number
  readonly inconclusive: number
}

export interface ExperimentLedger {
  readonly businessId: string
  readonly asOf: string
  readonly summary: {
    readonly totalDecided: number
    readonly kept: number
    readonly changed: number
    readonly stopped: number
    readonly inconclusive: number
    readonly winRate: number | null
    readonly byChannel: ReadonlyArray<ChannelRollup>
  }
  readonly experiments: ReadonlyArray<ExperimentLedgerEntry>
}

const LedgerInput = Schema.Struct({
  verdict: Schema.optional(Schema.Literal("KEEP", "CHANGE", "STOP", "INCONCLUSIVE")),
  channel: Schema.optional(Schema.String.pipe(Schema.minLength(1), Schema.maxLength(80))),
  limit: Schema.optional(Schema.Int.pipe(Schema.between(1, 50))),
})

const scoped = (accountId: string, businessId: string) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(accountId, businessId))) return yield* Effect.fail(new AgentNotInScope())
})

const numOrNull = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)

const sumOrders = (totals: unknown): number | null => {
  if (!totals || typeof totals !== "object") return null
  const byCurrency = (totals as { byCurrency?: unknown }).byCurrency
  if (!Array.isArray(byCurrency)) return null
  return byCurrency.reduce((acc, row) => acc + (typeof (row as { orders?: unknown })?.orders === "number" ? (row as { orders: number }).orders : 0), 0)
}

const formatByCurrency = (totals: unknown): string | null => {
  if (!totals || typeof totals !== "object") return null
  const byCurrency = (totals as { byCurrency?: unknown }).byCurrency
  if (!Array.isArray(byCurrency) || !byCurrency.length) return null
  const parts = byCurrency
    .filter((row): row is { currency: string; net: number } => typeof (row as { currency?: unknown })?.currency === "string" && typeof (row as { net?: unknown })?.net === "number")
    .map(row => `${row.currency} ${Math.round(row.net).toLocaleString("en-US")}`)
  return parts.length ? parts.join(" + ") : null
}

const extractEvidence = (raw: unknown, sufficient: boolean): ExperimentEvidenceSummary => {
  const ev = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const totals = ev["totals"] && typeof ev["totals"] === "object" ? (ev["totals"] as Record<string, unknown>) : {}
  const traffic = ev["traffic"] && typeof ev["traffic"] === "object" ? (ev["traffic"] as Record<string, unknown>) : {}
  const revenue = ev["revenue"] && typeof ev["revenue"] === "object" ? (ev["revenue"] as Record<string, unknown>) : {}
  const revCurrent = revenue["current"] && typeof revenue["current"] === "object" ? (revenue["current"] as Record<string, unknown>) : {}
  const revPrevious = revenue["previous"] && typeof revenue["previous"] === "object" ? (revenue["previous"] as Record<string, unknown>) : {}
  const revAttributed = revenue["attributed"] && typeof revenue["attributed"] === "object" ? (revenue["attributed"] as Record<string, unknown>) : {}
  const revCurrentTotals = revCurrent["totals"] && typeof revCurrent["totals"] === "object" ? (revCurrent["totals"] as Record<string, unknown>) : {}
  return {
    views: numOrNull(totals["views"]) ?? 0,
    inquiries: numOrNull(totals["inquiries"]) ?? 0,
    ga4Sessions: traffic["status"] === "READ" ? numOrNull(traffic["sessions"]) : null,
    ga4KeyEvents: traffic["status"] === "READ" ? numOrNull(traffic["keyEvents"]) : null,
    stripeCurrentOrders: revenue["status"] === "READ" ? sumOrders(revCurrentTotals) : null,
    stripePreviousOrders: revenue["status"] === "READ" ? sumOrders(revPrevious["totals"]) : null,
    stripePayingCustomers: revenue["status"] === "READ" ? numOrNull(revCurrentTotals["payingCustomers"]) : null,
    stripeAttributedOrders: revenue["status"] === "READ" ? sumOrders(revAttributed["totals"]) : null,
    stripeAttributedRevenue: revenue["status"] === "READ" ? formatByCurrency(revAttributed["totals"]) : null,
    evidenceSufficient: sufficient,
  }
}

export const readExperimentLedger = (
  accountId: string,
  businessId: string,
  opts: { readonly verdict?: ExperimentVerdict | undefined; readonly channel?: string | undefined; readonly limit?: number | undefined } = {},
) => Effect.gen(function*() {
  yield* scoped(accountId, businessId)
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT r.id AS review_id, r.campaign_id, r.verdict, r.summary,
      r.next_hypothesis, r.next_change, r.evidence, r.evidence_sufficient, r.decided_at,
      c.brief
    FROM campaign_reviews r
    JOIN marketing_campaigns c ON c.id = r.campaign_id AND c.business_id = r.business_id
    WHERE r.business_id = ${businessId} AND r.status = 'APPROVED'
    ORDER BY r.decided_at DESC NULLS LAST, r.created_at DESC
    LIMIT 100`

  const all: ExperimentLedgerEntry[] = rows.map(row => {
    const brief = row["brief"] && typeof row["brief"] === "object" ? (row["brief"] as Record<string, unknown>) : {}
    const dist = brief["distribution"] && typeof brief["distribution"] === "object" ? (brief["distribution"] as Record<string, unknown>) : {}
    const channel = typeof dist["primaryChannel"] === "string" && dist["primaryChannel"].trim()
      ? dist["primaryChannel"].trim()
      : "Website"
    const verdict = String(row["verdict"]) as ExperimentVerdict
    return {
      reviewId: String(row["review_id"]),
      campaignId: String(row["campaign_id"]),
      title: typeof brief["title"] === "string" && brief["title"].trim() ? brief["title"].trim() : "Untitled campaign",
      channel,
      hypothesis: typeof brief["hypothesis"] === "string" ? brief["hypothesis"].trim() : "",
      target: typeof brief["target"] === "string" ? brief["target"].trim() : "",
      verdict,
      summary: String(row["summary"] ?? "").trim(),
      nextExperiment: {
        hypothesis: String(row["next_hypothesis"] ?? "").trim(),
        change: String(row["next_change"] ?? "").trim(),
      },
      decidedAt: new Date((row["decided_at"] ?? new Date()) as string | Date).toISOString(),
      evidence: extractEvidence(row["evidence"], row["evidence_sufficient"] === true),
    }
  })

  const byChannelMap = new Map<string, { total: number; kept: number; changed: number; stopped: number; inconclusive: number }>()
  let kept = 0, changed = 0, stopped = 0, inconclusive = 0
  for (const e of all) {
    if (e.verdict === "KEEP") kept++
    else if (e.verdict === "CHANGE") changed++
    else if (e.verdict === "STOP") stopped++
    else inconclusive++
    const cur = byChannelMap.get(e.channel) ?? { total: 0, kept: 0, changed: 0, stopped: 0, inconclusive: 0 }
    cur.total++
    if (e.verdict === "KEEP") cur.kept++
    else if (e.verdict === "CHANGE") cur.changed++
    else if (e.verdict === "STOP") cur.stopped++
    else cur.inconclusive++
    byChannelMap.set(e.channel, cur)
  }

  const decisive = kept + changed + stopped
  const channelNeedle = opts.channel?.trim().toLowerCase()
  const filtered = all
    .filter(e => (!opts.verdict || e.verdict === opts.verdict) && (!channelNeedle || e.channel.toLowerCase().includes(channelNeedle)))
    .slice(0, opts.limit ?? 20)

  return {
    businessId,
    asOf: new Date().toISOString(),
    summary: {
      totalDecided: all.length,
      kept,
      changed,
      stopped,
      inconclusive,
      winRate: decisive > 0 ? Math.round((kept / decisive) * 1000) / 1000 : null,
      byChannel: [...byChannelMap.entries()]
        .map(([channel, stats]): ChannelRollup => ({ channel, ...stats }))
        .sort((a, b) => b.total - a.total),
    },
    experiments: filtered,
  } satisfies ExperimentLedger
})

/** Compact structured ledger brief injected into every turn so planning compounds on verified verdicts. */
export const formatExperimentLedger = (ledger: ExperimentLedger): string => {
  if (ledger.summary.totalDecided === 0) return ""
  const s = ledger.summary
  const rate = s.winRate === null ? "n/a" : `${Math.round(s.winRate * 100)}%`
  const lines = [
    `Verified Experiment Ledger (${s.totalDecided} decided: ${s.kept} KEEP, ${s.changed} CHANGE, ${s.stopped} STOP, ${s.inconclusive} INCONCLUSIVE; decisive keep rate ${rate}). Use this before proposing a new campaign: double down on KEEP patterns, never repeat STOP bets without a stated change, and carry forward queued next experiments.`,
  ]
  for (const e of ledger.experiments.slice(0, 6)) {
    const metrics: string[] = []
    if (e.evidence.ga4Sessions !== null) metrics.push(`${e.evidence.ga4Sessions} GA4 sessions`)
    if (e.evidence.ga4KeyEvents !== null) metrics.push(`${e.evidence.ga4KeyEvents} key events`)
    if (e.evidence.views > 0) metrics.push(`${e.evidence.views} views, ${e.evidence.inquiries} inquiries`)
    if (e.evidence.stripeAttributedOrders !== null && e.evidence.stripeAttributedOrders > 0) {
      metrics.push(`${e.evidence.stripeAttributedOrders} tagged Stripe orders${e.evidence.stripeAttributedRevenue ? ` (${e.evidence.stripeAttributedRevenue})` : ""}`)
    } else if (e.evidence.stripeCurrentOrders !== null) {
      metrics.push(`${e.evidence.stripeCurrentOrders} Stripe orders (prev ${e.evidence.stripePreviousOrders ?? 0})`)
    }
    const metricText = metrics.length ? ` [${metrics.join("; ")}]` : ""
    const nextText = e.nextExperiment.change ? ` Next: ${e.nextExperiment.change.slice(0, 120)}` : ""
    lines.push(`- [${e.verdict}] ${e.title} (${e.channel}, ${e.decidedAt.slice(0, 10)})${metricText}: ${e.summary.slice(0, 180)}${nextText}`)
  }
  return lines.join("\n").slice(0, 2200)
}

export const experimentLedgerDeclarations: ReadonlyArray<ToolDeclaration> = [{
  name: "read_experiment_ledger",
  description: "Read the business's structured Experiment Ledger: all human-decided campaign verdicts (KEEP, CHANGE, STOP, INCONCLUSIVE), channel win-rate rollups, immutable GA4/Stripe/page evidence snapshots, and queued next experiments. Read this before planning a new campaign so every next bet compounds on verified outcomes. Read-only.",
  parametersJsonSchema: JSONSchema.make(LedgerInput),
}]

export const dispatchExperimentLedger = (ctx: ToolContext, raw: unknown) => Effect.gen(function*() {
  const input = yield* Schema.decodeUnknown(LedgerInput, { onExcessProperty: "error" })(raw)
  const ledger = yield* readExperimentLedger(ctx.accountId, ctx.businessId, input)
  const s = ledger.summary
  return {
    summary: s.totalDecided === 0
      ? "No decided experiments in the ledger yet"
      : `${s.totalDecided} decided experiment${s.totalDecided === 1 ? "" : "s"} (${s.kept} kept, ${s.changed} changed, ${s.stopped} stopped, ${s.inconclusive} inconclusive)`,
    citations: ledger.experiments.map(e => ({ kind: "campaign_review", id: e.reviewId, text: `${e.verdict}: ${e.title}` })),
    data: ledger,
  }
})

export const experimentLedgerApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  return HttpRouter.empty.pipe(
    HttpRouter.get("/api/businesses/:id/experiment-ledger", operator(session => Effect.gen(function*() {
      const { params } = yield* HttpRouter.RouteContext
      const businessId = params["id"] ?? ""
      if (decodeRouteId(businessId)._tag === "Left") return yield* json(404, { _tag: "NotFound" }, PRIVATE)
      const ledger = yield* readExperimentLedger(session.accountId, businessId)
      return yield* json(200, ledger, PRIVATE)
    })).pipe(Effect.catchAll(e => {
      if (typeof e === "object" && e !== null && "_tag" in e && e._tag === "NotAuthenticated") return json(401, { _tag: "NotAuthenticated" }, PRIVATE)
      if (e instanceof AgentNotInScope) return json(404, { _tag: "NotFound" }, PRIVATE)
      return json(503, { _tag: "ExperimentLedgerUnavailable" }, PRIVATE)
    }))),
  )
}
