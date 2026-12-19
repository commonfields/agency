// The content calendar: what goes out, and when, across a business's channels.
//
//   GET  /api/businesses/:id/calendar?from=<ISO>&to=<ISO>   the window's items
//   POST /api/businesses/:id/calendar/approve                approve planned items in one go
//
// Items come from two places:
//   - account actions (LinkedIn posts, review replies, ad changes) planned for
//     a time, scheduled, or already carried out in the window;
//   - campaign briefs: launch and review dates, and deliverables due.
// Proposed actions with no time yet are listed beside the window, so the
// agent and the person can place them.
//
// `from` and `to` are instants with the person's own offset (the apps send
// local midnights); campaign dates, which have no time, are compared with the
// local dates written in them, so a deliverable due "Monday" lands on Monday.
//
// Approving the week only approves items planned for a future time: nothing
// goes out at once from this route, and each item still goes through the
// same approval, read-before-write and read-back as when approved alone.
import { SqlClient } from "@effect/sql"
import { HttpRouter, HttpServerRequest, type HttpServerResponse } from "@effect/platform"
import { BusinessRepository, type Session } from "@openrecord/db"
import { Effect, JSONSchema, Schema } from "effect"
import { approveAction, carryOutAction, type AccountAction } from "./account-actions.js"
import { runChangePublishNow } from "./change-publish.js"
import { decode, json, operatorSessionFor, readJson, type WithSession } from "./record-routes.js"
import type { AgentToolResult } from "./agent-tools.js"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"
import { AgentNotInScope } from "./agent-tool-errors.js"

const PRIVATE = { "cache-control": "no-store" }
const MAX_DAYS = 31
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/

export interface ActionItem {
  readonly source: "ACTION"
  readonly id: string
  readonly kind: AccountAction["kind"]
  /** The platform: linkedin, google_business or google_ads. */
  readonly channel: string
  readonly status: AccountAction["status"]
  /** When it goes out or went out (ISO, UTC). */
  readonly at: string
  readonly title: string
  readonly text: string
  readonly url: string | null
  readonly failure: string | null
}
export interface CampaignItem {
  readonly source: "CAMPAIGN"
  readonly campaignId: string
  readonly campaignTitle: string
  readonly kind: "LAUNCH" | "REVIEW" | "DELIVERABLE"
  readonly title: string
  /** WEBSITE, EMAIL, PAID, SOCIAL or OTHER for a deliverable; null for a campaign date. */
  readonly channel: string | null
  readonly status: string
  /** The local day (YYYY-MM-DD). */
  readonly date: string
}

const s = (v: unknown) => typeof v === "string" ? v : ""
const iso = (v: unknown) => v ? new Date(v as string).toISOString() : null

/** What a person reads for one action, in a line: the same words the Inbox card uses. */
const titleOf = (kind: string, target: Record<string, unknown>) => {
  switch (kind) {
    case "PUBLISH_POST": return `LinkedIn post as ${s(target["authorName"]) || "your account"}`
    case "REPLY_TO_REVIEW": return `Reply to ${s(target["reviewer"]) || "a"} review`
    case "PAUSE_CAMPAIGN": return `Pause the campaign "${s(target["campaignName"])}"`
    case "ENABLE_CAMPAIGN": return `Turn on the campaign "${s(target["campaignName"])}"`
    case "SET_DAILY_BUDGET": return `New daily budget for "${s(target["campaignName"])}"`
    case "CREATE_SEARCH_AD": return `New search ad in "${s(target["adGroupName"])}"`
    default: return kind.replaceAll("_", " ").toLowerCase()
  }
}
const textOf = (kind: string, after: Record<string, unknown>) =>
  (kind === "PUBLISH_POST" ? s(after["text"]) : kind === "REPLY_TO_REVIEW" ? s(after["reply"]) : "").slice(0, 600)

const actionItem = (r: Record<string, unknown>): ActionItem => {
  const target = (r["target"] ?? {}) as Record<string, unknown>, after = (r["after_values"] ?? {}) as Record<string, unknown>
  const result = (r["result"] ?? {}) as Record<string, unknown>
  return {
    source: "ACTION", id: String(r["id"]), kind: r["kind"] as AccountAction["kind"], channel: String(r["provider"]), status: r["status"] as AccountAction["status"],
    at: iso(r["at"])!, title: titleOf(String(r["kind"]), target), text: textOf(String(r["kind"]), after),
    url: typeof result["url"] === "string" ? result["url"] : null, failure: (r["failure"] as string | null) ?? null,
  }
}

/** The window as two instants and the local dates they start and end on. */
export const windowOf = (from: string, to: string) => {
  if (!INSTANT.test(from) || !INSTANT.test(to)) return null
  const a = new Date(from), b = new Date(to)
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime()) || b <= a || b.getTime() - a.getTime() > MAX_DAYS * 86_400_000) return null
  return { from: a, to: b, fromDate: from.slice(0, 10), toDate: to.slice(0, 10) }
}

export const loadCalendar = (accountId: string, businessId: string, window: NonNullable<ReturnType<typeof windowOf>>) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  // Planned or scheduled for the window, or carried out in it (an action with no time counts at when it ran).
  const actions = (yield* sql`SELECT a.*, coalesce(a.scheduled_for, (a.result->>'verifiedAt')::timestamptz, a.decided_at) AS at FROM account_actions a
    WHERE a.account_id = ${accountId} AND a.business_id = ${businessId} AND a.status NOT IN ('REJECTED')
      AND coalesce(a.scheduled_for, CASE WHEN a.status = 'PROPOSED' THEN NULL ELSE coalesce((a.result->>'verifiedAt')::timestamptz, a.decided_at) END)
        >= ${window.from.toISOString()}
      AND coalesce(a.scheduled_for, CASE WHEN a.status = 'PROPOSED' THEN NULL ELSE coalesce((a.result->>'verifiedAt')::timestamptz, a.decided_at) END)
        < ${window.to.toISOString()}
    ORDER BY at, a.created_at LIMIT 200`).map(actionItem)
  const unscheduled = (yield* sql`SELECT a.*, a.created_at AS at FROM account_actions a
    WHERE a.account_id = ${accountId} AND a.business_id = ${businessId} AND a.status = 'PROPOSED' AND a.scheduled_for IS NULL
    ORDER BY a.created_at DESC LIMIT 20`).map(actionItem)
  const campaigns = yield* sql`SELECT id, brief FROM marketing_campaigns WHERE business_id = ${businessId} ORDER BY updated_at DESC LIMIT 100`
  const inWindow = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= window.fromDate && d < window.toDate
  const dated: CampaignItem[] = []
  for (const c of campaigns) {
    const brief = (c["brief"] ?? {}) as { title?: unknown; status?: unknown; launchDate?: unknown; reviewDate?: unknown; tasks?: unknown }
    if (brief.status === "CLOSED") continue
    const base = { source: "CAMPAIGN" as const, campaignId: String(c["id"]), campaignTitle: s(brief.title) || "Untitled campaign" }
    if (inWindow(s(brief.launchDate))) dated.push({ ...base, kind: "LAUNCH", title: `Launch: ${base.campaignTitle}`, channel: null, status: s(brief.status), date: s(brief.launchDate) })
    if (inWindow(s(brief.reviewDate))) dated.push({ ...base, kind: "REVIEW", title: `Review results: ${base.campaignTitle}`, channel: null, status: s(brief.status), date: s(brief.reviewDate) })
    for (const t of Array.isArray(brief.tasks) ? brief.tasks as Array<Record<string, unknown>> : []) {
      if (inWindow(s(t["due"]))) dated.push({ ...base, kind: "DELIVERABLE", title: s(t["title"]), channel: s(t["channel"]) || null, status: s(t["status"]), date: s(t["due"]) })
    }
  }
  dated.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title))
  return { from: window.from.toISOString(), to: window.to.toISOString(), items: actions, campaignItems: dated, unscheduled }
})

/**
 * Approves several planned items at once. Each must still be proposed and
 * planned for a future time; anything else is skipped with why, never sent
 * now. Each is approved exactly as it would be on its own.
 */
export const approvePlanned = (session: Session, businessId: string, ids: ReadonlyArray<string>) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const approved: string[] = [], skipped: Array<{ id: string; reason: string }> = []
  for (const id of ids) {
    const row = (yield* sql`SELECT status, scheduled_for FROM account_actions WHERE id = ${id} AND account_id = ${session.accountId} AND business_id = ${businessId}`)[0]
    if (!row) { skipped.push({ id, reason: "ActionNotFound" }); continue }
    if (row["status"] !== "PROPOSED") { skipped.push({ id, reason: "ActionNotPending" }); continue }
    if (!row["scheduled_for"] || new Date(row["scheduled_for"] as string).getTime() <= Date.now()) { skipped.push({ id, reason: "NotPlannedForLater" }); continue }
    const job = yield* approveAction(session, businessId, id).pipe(Effect.either)
    if (job._tag === "Left") { skipped.push({ id, reason: "reason" in job.left ? String((job.left as { reason: unknown }).reason) : "ActionFailed" }); continue }
    // A time that passed between the check and the approval runs now, as approval alone would.
    if (job.right) yield* runChangePublishNow(job.right, carryOutAction(session.accountId, businessId, id))
    approved.push(id)
  }
  return { approved, skipped }
})

// ---------------------------------------------------------------- agent tool

const ReadCalendar = Schema.Struct({
  /** First day, YYYY-MM-DD (UTC); today when left out. */
  from: Schema.optional(Schema.String.pipe(Schema.pattern(/^\d{4}-\d{2}-\d{2}$/))),
  days: Schema.optional(Schema.Int.pipe(Schema.between(1, MAX_DAYS))),
})
export const calendarDeclarations: ReadonlyArray<ToolDeclaration> = [
  { name: "read_content_calendar", description: `Read the business's content calendar for a window (default: the next 7 days from today, UTC; at most ${MAX_DAYS} days): LinkedIn posts, review replies and ad changes planned, scheduled, published or failed, with their times; campaign launches, reviews and deliverables due; and proposed actions with no time yet. Use it before planning posts, to spread them across the week and avoid two on the same day, and when reporting what went out.`, parametersJsonSchema: JSONSchema.make(ReadCalendar) },
]
export const dispatchCalendar = (ctx: ToolContext, _name: string, raw: unknown) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(ctx.accountId, ctx.businessId))) return yield* Effect.fail(new AgentNotInScope())
  const input = yield* Schema.decodeUnknown(ReadCalendar, { onExcessProperty: "error" })(raw)
  const start = input.from ? `${input.from}T00:00:00Z` : `${new Date().toISOString().slice(0, 10)}T00:00:00Z`
  const end = new Date(new Date(start).getTime() + (input.days ?? 7) * 86_400_000).toISOString().replace(".000Z", "Z")
  const window = windowOf(start, end)
  if (!window) return yield* Effect.fail(new AgentNotInScope())
  const calendar = yield* loadCalendar(ctx.accountId, ctx.businessId, window)
  const n = calendar.items.length + calendar.campaignItems.length
  return { summary: `${n} calendar item${n === 1 ? "" : "s"} from ${window.fromDate}, ${calendar.unscheduled.length} without a time`, citations: [],
    data: { ...calendar, note: "Times are UTC. To plan a post, prepare it with scheduleAt; the person approves it and it goes out then." } } satisfies AgentToolResult
})

// ---------------------------------------------------------------- HTTP

const ApprovePlanned = Schema.Struct({ actionIds: Schema.Array(Schema.String.pipe(Schema.pattern(UUID))).pipe(Schema.minItems(1), Schema.maxItems(50)) })

export const contentCalendarApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  const business = <E, R>(run: (session: Session, businessId: string) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    operator(session => Effect.gen(function*() {
      const { params } = yield* HttpRouter.RouteContext
      const businessId = params["id"] ?? ""
      if (!UUID.test(businessId)) return yield* json(422, { _tag: "InvalidRequest" })
      if (!(yield* (yield* BusinessRepository).getScoped(session.accountId, businessId))) return yield* json(404, { _tag: "BusinessNotFound" })
      return yield* run(session, businessId)
    })).pipe(Effect.catchAll(e => json(typeof e === "object" && e !== null && "_tag" in e && e._tag === "NotAuthenticated" ? 401 : 500, { _tag: "CalendarUnavailable" }, PRIVATE)))
  return HttpRouter.empty.pipe(
    HttpRouter.get("/api/businesses/:id/calendar", business((session, businessId) => Effect.gen(function*() {
      const q = new URL((yield* HttpServerRequest.HttpServerRequest).url, "http://localhost").searchParams
      const window = windowOf(q.get("from") ?? "", q.get("to") ?? "")
      if (!window) return yield* json(422, { _tag: "InvalidRequest", reason: "from and to are ISO instants with an offset, at most 31 days apart" }, PRIVATE)
      return yield* json(200, yield* loadCalendar(session.accountId, businessId, window), PRIVATE)
    }))),
    HttpRouter.post("/api/businesses/:id/calendar/approve", business((session, businessId) => Effect.gen(function*() {
      const input = decode(ApprovePlanned, yield* readJson)
      if (!input) return yield* json(422, { _tag: "InvalidRequest" }, PRIVATE)
      return yield* json(200, yield* approvePlanned(session, businessId, [...new Set(input.actionIds)]), PRIVATE)
    }))),
  )
}
