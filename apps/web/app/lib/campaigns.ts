import type { Campaign } from "@openrecord/contracts"
import { api } from "@/lib/api"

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
}

export interface ExperimentLedgerEntry {
  readonly reviewId: string
  readonly campaignId: string
  readonly title: string
  readonly channel: string
  readonly verdict: "KEEP" | "CHANGE" | "STOP" | "INCONCLUSIVE"
  readonly summary: string
  readonly nextExperiment: { readonly hypothesis: string; readonly change: string }
  readonly decidedAt: string
  readonly evidence: {
    readonly views: number
    readonly inquiries: number
    readonly ga4Sessions: number | null
    readonly ga4KeyEvents: number | null
    readonly stripeCurrentOrders: number | null
    readonly stripePreviousOrders: number | null
    readonly stripeAttributedOrders: number | null
    readonly stripeAttributedRevenue: string | null
  }
}

export interface ExperimentLedger {
  readonly summary: {
    readonly totalDecided: number
    readonly kept: number
    readonly changed: number
    readonly stopped: number
    readonly inconclusive: number
    readonly winRate: number | null
  }
  readonly experiments: ReadonlyArray<ExperimentLedgerEntry>
}

export interface CalendarItem {
  readonly id: string
  readonly kind: string
  readonly provider: string
  readonly status: string
  readonly summary: string
  readonly scheduledFor: string | null
}

export interface ContentCalendar {
  readonly items: ReadonlyArray<CalendarItem>
  readonly campaignItems: ReadonlyArray<{ readonly campaignId: string; readonly campaignTitle: string; readonly kind: string; readonly title: string; readonly date: string }>
  readonly unscheduled: ReadonlyArray<CalendarItem>
}

export const Campaigns = {
  list: (businessId: string) => api<{ campaigns: Campaign[] }>(`/api/businesses/${encodeURIComponent(businessId)}/campaigns`),
  weeklyBrief: (businessId: string) => api<WeeklyGrowthBrief>(`/api/businesses/${encodeURIComponent(businessId)}/weekly-growth-brief`),
  experimentLedger: (businessId: string) => api<ExperimentLedger>(`/api/businesses/${encodeURIComponent(businessId)}/experiment-ledger`),
  calendar: (businessId: string, fromIso: string, toIso: string) =>
    api<ContentCalendar>(`/api/businesses/${encodeURIComponent(businessId)}/calendar?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}`),
  approvePlanned: (businessId: string, actionIds: ReadonlyArray<string>) =>
    api<{ approved: string[]; skipped: Array<{ id: string; reason: string }> }>(
      `/api/businesses/${encodeURIComponent(businessId)}/calendar/approve`,
      { method: "POST", body: JSON.stringify({ actionIds }) },
    ),
  approveBundle: (businessId: string, campaignId: string) =>
    api<{ approved: Array<{ kind: string; id: string }>; skipped: Array<{ kind: string; id: string; reason: string }> }>(
      `/api/businesses/${encodeURIComponent(businessId)}/campaigns/${encodeURIComponent(campaignId)}/bundle/approve`,
      { method: "POST", body: JSON.stringify({}) },
    ),
}
export const campaignsKey = (businessId: string) => `campaigns:${businessId}`

/** The stages a saved plan records. A stage is what the plan says, not proof
 * that anything was delivered; delivery shows per deliverable. */
export const CAMPAIGN_STAGES = [
  { status: "DRAFT", label: "Plan", hint: "The agent drafts the goal, audience, message and deliverables." },
  { status: "ACTIVE", label: "Do the work", hint: "Deliverables are prepared, approved and carried out." },
  { status: "REVIEW", label: "Check results", hint: "Results are compared with the baseline and target." },
  { status: "CLOSED", label: "Decide", hint: "Keep, change or stop, and what to try next." },
] as const

export const campaignStage = (c: Campaign) => Math.max(0, CAMPAIGN_STAGES.findIndex(s => s.status === c.brief.status))

export function deliverableCounts(c: Campaign) {
  const tasks = c.brief.tasks
  return { total: tasks.length, done: tasks.filter(t => t.status === "DONE").length, blocked: tasks.filter(t => t.status === "BLOCKED").length }
}

/** One plain line about a campaign's deliverables. */
export function deliverableSummary(c: Campaign) {
  const { total, done, blocked } = deliverableCounts(c)
  if (!total) return "No deliverables yet"
  const base = `${done} of ${total} ${total === 1 ? "deliverable" : "deliverables"} recorded done`
  return blocked ? `${base}, ${blocked} blocked` : base
}

/** What needs to happen next, highest priority first. */
export function campaignAttention(campaign: Campaign) {
  const b = campaign.brief
  if (b.status === "CLOSED") return { label: "Decided", tone: "done" as const, next: b.nextMove || "Discuss the next experiment with the agent." }
  if (b.tasks.some(t => t.status === "BLOCKED")) return { label: "Blocked", tone: "blocked" as const, next: "Ask the agent to explain the blocked deliverables." }
  if (b.status === "REVIEW") return { label: "Check results", tone: "active" as const, next: "Review the available evidence with the agent." }
  if (b.status === "ACTIVE") return { label: "Doing the work", tone: "active" as const, next: "Check delivery evidence and what remains to be done." }
  return { label: "Planning", tone: "draft" as const, next: "Review the plan and ask the agent to prepare the next step." }
}
