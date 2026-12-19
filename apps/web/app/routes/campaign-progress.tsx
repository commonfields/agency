// Campaigns: one push toward the goal, planned and prepared by the agent and
// approved by you. The list says where each campaign stands and what comes
// next; a campaign opens to its stage, next step, plan, deliverables and
// results. Nothing here is a form; changes go through the agent.
import { useState, type ReactNode } from "react"
import { Link, useParams, useSearchParams } from "react-router"
import { CalendarIcon, ChevronDownIcon, CopyIcon, RocketIcon, SparklesIcon } from "lucide-react"
import { toast } from "sonner"
import type { Campaign, GrowthOpportunity } from "@openrecord/contracts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader, Panel, PanelHeader, StepFlow } from "@/components/page"
import { CampaignDeliverables } from "@/components/campaign-runs"
import { CampaignTimingPanel } from "@/components/campaign-timeline"
import { CAMPAIGN_STAGES, Campaigns, campaignAttention, campaignStage, campaignsKey, type ExperimentLedger, type WeeklyGrowthBrief } from "@/lib/campaigns"
import { campaignBlockers } from "@openrecord/contracts"
import { Growth } from "@/lib/growth"
import { askAgentPath } from "@/lib/nav"
import { useApi } from "@/lib/use-api"
import { cn } from "@/lib/utils"
import { CampaignManualEditor } from "./campaigns"


const continuePrompt = (id: string) => `/marketing Work on campaign ${id}. Read its marketing work queue and current proposals, then prepare the next supported step. Do not publish, send or spend without approval.`
const fromIdeaPrompt = (o: GrowthOpportunity) => `/campaign Plan a campaign for the approved idea "${o.title}" (${o.id}). Use its goal, audience and proposed change. Do not publish, send or spend without approval.`

export function CampaignsPage() {
  const { id = "" } = useParams()
  const [params] = useSearchParams()
  const [tab, setTab] = useState<"today" | "schedule" | "playbook">("today")
  const [approvingId, setApprovingId] = useState<string | null>(null)
  const [weekOffset, setWeekOffset] = useState(0)
  const [approvingWeek, setApprovingWeek] = useState(false)
  const query = useApi(campaignsKey(id), () => Campaigns.list(id), { pollMs: 15000 })
  const brief = useApi(`weekly-brief:${id}`, () => Campaigns.weeklyBrief(id), { pollMs: 30000 })
  const ledger = useApi(`experiment-ledger:${id}`, () => Campaigns.experimentLedger(id), { pollMs: 60000 })
  const weekFrom = new Date(Date.now() + weekOffset * 7 * 86_400_000).toISOString().slice(0, 10) + "T00:00:00Z"
  const weekTo = new Date(Date.now() + (weekOffset + 1) * 7 * 86_400_000).toISOString().slice(0, 10) + "T23:59:59Z"
  const cal = useApi(`calendar:${id}:${weekOffset}`, () => Campaigns.calendar(id, weekFrom, weekTo), { pollMs: 30000 })
  const list = query.data?.campaigns ?? []
  const selectedId = params.get("campaign")
  const selected = list.find(c => c.id === selectedId)
  const base = `/businesses/${id}/campaigns`
  if (params.get("new") === "true") return <div className="space-y-4">
    <Button asChild variant="ghost" size="sm"><Link to={base}>← All campaigns</Link></Button>
    <CampaignManualEditor />
  </div>
  if (selected && params.get("edit") === "true") return <div className="space-y-4">
    <Button asChild variant="ghost" size="sm"><Link to={`${base}?campaign=${selected.id}`}>Back to campaign</Link></Button>
    <CampaignManualEditor key={selected.id} initialCampaign={selected} />
  </div>
  const copySnippet = () => {
    const snippet = brief.data?.attributionSnippet
    if (!snippet) return
    void navigator.clipboard.writeText(snippet).then(() => toast.success("Copied 1-line attribution script"))
  }
  const approveBundle = async (campaignId: string) => {
    setApprovingId(campaignId)
    try {
      const res = await Campaigns.approveBundle(id, campaignId)
      toast.success(res.skipped.length ? `Approved ${res.approved.length}, skipped ${res.skipped.length}` : `Approved & shipped ${res.approved.length} deliverable${res.approved.length === 1 ? "" : "s"}`)
      await Promise.all([brief.reload(), query.reload()])
    } catch {
      toast.error("Could not approve bundle")
    } finally {
      setApprovingId(null)
    }
  }
  return (
    <div className="rise-in w-full space-y-5 pb-8">
      <div className="flex w-full items-start gap-4">
        <div className="min-w-0 flex-1">
          <PageHeader title={selected ? selected.brief.title : "Campaigns"}
            {...(selectedId ? { back: { to: base, label: "Campaigns" } } : {})}
            description={selected ? selected.brief.goal || "Goal not set yet." : "Ship bundles in one click, track real outcomes, and compound on what converts."} />
        </div>
        {selectedId ? null : (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {brief.data?.attributionSnippet ? (
              <Button size="sm" variant="ghost" onClick={copySnippet}><CopyIcon className="size-3.5" />Copy tracking script</Button>
            ) : null}
            <Button asChild size="sm"><Link to={askAgentPath(id, "/campaign")}>Draft with the agent</Link></Button>
            <Button asChild size="sm" variant="outline"><Link to={`${base}?new=true`}>Create campaign brief</Link></Button>
          </div>
        )}
      </div>
      {query.error ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-destructive">Campaigns could not load. {query.data ? "Showing the last loaded version." : ""}</p>
          <Button size="sm" variant="outline" onClick={() => void query.reload()}>Try again</Button>
        </div>
      ) : null}
      {query.loading && !query.data ? <Skeleton className="h-48 rounded-xl" />
        : selected ? <CampaignProgress businessId={id} campaign={selected} />
        : selectedId ? !query.error ? <Panel className="p-6 text-sm text-muted-foreground">This campaign is unavailable. <Link to={base} className="underline">See all campaigns</Link></Panel> : null
        : (
          <div className="space-y-5">
            <div role="tablist" aria-label="Campaign views" className="flex flex-wrap items-center gap-1">
              {(
                [
                  ["today", "Today"],
                  ["schedule", "Schedule"],
                  ["playbook", ledger.data?.summary.totalDecided ? `Playbook (${ledger.data.summary.totalDecided})` : "Playbook"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={tab === k}
                  onClick={() => setTab(k)}
                  className={cn(
                    "h-7 rounded-[6px] px-2.5 text-xs font-medium transition-colors",
                    tab === k ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {tab === "today" ? (
              <div className="space-y-5">
                {brief.data ? <ActionQueuePanel businessId={id} brief={brief.data} approvingId={approvingId} onApprove={approveBundle} /> : null}
                {list.length ? <CampaignAttentionStrip businessId={id} campaigns={list} /> : null}
                {list.length ? <CampaignList businessId={id} campaigns={list} /> : !query.error ? <NoCampaigns businessId={id} /> : null}
              </div>
            ) : tab === "schedule" ? (
              <Panel className="space-y-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="flex items-center gap-2 text-sm font-medium"><CalendarIcon className="size-4" />Content schedule</h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">{weekFrom.slice(0, 10)} to {weekTo.slice(0, 10)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => setWeekOffset(w => w - 1)}>Prev</Button>
                    <Button size="sm" variant="outline" onClick={() => setWeekOffset(0)}>This week</Button>
                    <Button size="sm" variant="outline" onClick={() => setWeekOffset(w => w + 1)}>Next</Button>
                    {(() => {
                      const pendingIds = (cal.data?.items ?? []).filter(i => i.status === "PROPOSED").map(i => i.id)
                      return pendingIds.length > 0 ? (
                        <Button size="sm" disabled={approvingWeek} onClick={async () => {
                          setApprovingWeek(true)
                          try {
                            const r = await Campaigns.approvePlanned(id, pendingIds)
                            toast.success(`Scheduled ${r.approved.length} item${r.approved.length === 1 ? "" : "s"}`)
                            await cal.reload()
                          } catch { toast.error("Could not approve week") } finally { setApprovingWeek(false) }
                        }}>{approvingWeek ? "Approving…" : `Approve the week (${pendingIds.length})`}</Button>
                      ) : null
                    })()}
                  </div>
                </div>
                {cal.loading && !cal.data ? <Skeleton className="h-48 rounded-lg" /> : (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-7">
                    {Array.from({ length: 7 }).map((_, offset) => {
                      const d = new Date(Date.now() + (weekOffset * 7 + offset) * 86_400_000)
                      const iso = d.toISOString().slice(0, 10)
                      const dayLabel = d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })
                      const dayPosts = (cal.data?.items ?? []).filter(i => (i.scheduledFor ?? "").slice(0, 10) === iso)
                      const dayCampaign = (cal.data?.campaignItems ?? []).filter(ci => (ci.date ?? "").slice(0, 10) === iso)
                      const isToday = iso === new Date().toISOString().slice(0, 10)
                      return (
                        <div
                          key={iso}
                          className={cn(
                            "flex min-h-[140px] flex-col gap-1.5 rounded-lg border border-border/70 bg-background/60 p-2.5",
                            isToday && "border-(--chart-primary)/60 bg-(--chart-primary)/[0.03]",
                          )}
                        >
                          <div className="flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                            <span className={isToday ? "text-foreground" : undefined}>{dayLabel}</span>
                            {isToday ? <span className="size-1.5 rounded-full bg-(--chart-primary)" /> : null}
                          </div>
                          {dayPosts.length === 0 && dayCampaign.length === 0 ? (
                            <p className="mt-auto text-[11px] text-muted-foreground/50">—</p>
                          ) : (
                            <div className="space-y-1.5">
                              {dayPosts.map(item => (
                                <div key={item.id} className="rounded-md border border-border bg-card p-2 text-[11px]">
                                  <p className="line-clamp-2 font-medium text-foreground">{item.summary || `${item.provider} ${item.kind}`}</p>
                                  <div className="mt-1 flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
                                    <span>{item.scheduledFor ? item.scheduledFor.slice(11, 16) : ""}</span>
                                    <Badge variant={item.status === "DONE" || item.status === "SCHEDULED" ? "supported" : "secondary"} className="h-4 px-1 text-[9px]">{item.status}</Badge>
                                  </div>
                                </div>
                              ))}
                              {dayCampaign.map((ci, idx) => (
                                <Link
                                  key={`${ci.campaignId}-${idx}`}
                                  to={`${base}?campaign=${ci.campaignId}`}
                                  className="block rounded-md border border-border bg-accent/50 p-2 text-[11px] hover:bg-accent"
                                >
                                  <p className="line-clamp-2 font-medium text-foreground">{ci.title}</p>
                                  <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{ci.campaignTitle}</p>
                                </Link>
                              ))}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </Panel>
            ) : (
              <div className="space-y-5">
                <PlaybookPanel businessId={id} ledger={ledger.data} loading={ledger.loading} />
                {(() => {
                  const learned = list.filter((c) => c.brief.status === "CLOSED" && c.brief.learning.trim().length > 0).slice(0, 4)
                  if (learned.length === 0) return null
                  return (
                    <Panel className="overflow-hidden">
                      <PanelHeader title="Closed campaign notes" description="What you learned from finished campaigns" />
                      <div className="divide-y divide-border/60">
                        {learned.map((cp) => (
                          <div key={cp.id} className="space-y-1 px-5 py-3.5">
                            <div className="flex items-center justify-between gap-2">
                              <Link to={`${base}?campaign=${cp.id}`} className="truncate text-sm font-medium text-foreground hover:underline">
                                {cp.brief.title}
                              </Link>
                              <Badge variant="secondary">{cp.brief.decision}</Badge>
                            </div>
                            <p className="text-[13px] text-muted-foreground">{cp.brief.learning}</p>
                            {cp.brief.nextMove ? <p className="text-xs text-foreground">Next: {cp.brief.nextMove}</p> : null}
                          </div>
                        ))}
                      </div>
                    </Panel>
                  )
                })()}
              </div>
            )}
          </div>
        )}
    </div>
  )
}

function ActionQueuePanel({
  businessId,
  brief,
  approvingId,
  onApprove,
}: {
  businessId: string
  brief: WeeklyGrowthBrief
  approvingId: string | null
  onApprove: (campaignId: string) => Promise<void>
}) {
  return (
    <Panel className="space-y-4 p-5">
      <div>
        <h2 className="text-sm font-medium">Action Queue</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{brief.headline}</p>
      </div>
      {brief.readyToShip.length > 0 ? (
        <div className="divide-y divide-border/60 rounded-lg border border-border/60">
          {brief.readyToShip.map(p => (
            <div key={p.campaignId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{p.title}</p>
                <p className="text-xs text-muted-foreground">{p.note}</p>
              </div>
              <Button size="sm" disabled={approvingId !== null} onClick={() => void onApprove(p.campaignId)}>
                <RocketIcon className="mr-1.5 size-3.5" />
                {approvingId === p.campaignId ? "Approving…" : `Approve & Ship (${p.pendingBundleCount})`}
              </Button>
            </div>
          ))}
        </div>
      ) : null}
      {brief.readyForVerdict.length > 0 ? (
        <div className="divide-y divide-border/60 rounded-lg border border-border/60">
          {brief.readyForVerdict.map(p => (
            <div key={p.campaignId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Badge variant={p.suggestedVerdict === "KEEP" ? "supported" : p.suggestedVerdict === "STOP" ? "wrong" : "secondary"}>{p.suggestedVerdict ?? "REVIEW"}</Badge>
                  <p className="truncate text-sm font-medium">{p.title}</p>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">{p.note}</p>
              </div>
              <Button asChild size="sm" variant="outline">
                <Link to={askAgentPath(businessId, `/campaign-review ${p.title}`)}>Review</Link>
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </Panel>
  )
}

/** Port of desktop's `cp-queue` + `cp-channels`: review-due / blocked / late items and channel progress. */
function CampaignAttentionStrip({ businessId, campaigns }: { businessId: string; campaigns: Campaign[] }) {
  const open = campaigns.filter(c => c.brief.status !== "CLOSED")
  if (!open.length) return null
  const todayIso = new Date().toISOString().slice(0, 10)
  const queue: Array<{ campaignId: string; title: string; tone: "partial" | "wrong"; detail: string }> = []
  for (const c of open) {
    if (c.brief.reviewDate && c.brief.reviewDate <= todayIso) {
      queue.push({ campaignId: c.id, title: c.brief.title || "Untitled campaign", tone: "partial", detail: "Review due: record results and decide" })
    }
    for (const t of c.brief.tasks) {
      if (t.status === "BLOCKED") {
        queue.push({ campaignId: c.id, title: c.brief.title || "Untitled campaign", tone: "wrong", detail: `Blocked: ${t.title}` })
      } else if (t.status !== "DONE" && t.due && t.due < todayIso) {
        queue.push({ campaignId: c.id, title: c.brief.title || "Untitled campaign", tone: "partial", detail: `Late: ${t.title} (due ${t.due})` })
      }
    }
  }
  const channels = [
    ["WEBSITE", "Website"],
    ["EMAIL", "Email"],
    ["PAID", "Paid"],
    ["SOCIAL", "Social"],
    ["OTHER", "Other"],
  ] as const
  const byChannel = channels
    .map(([key, label]) => {
      const tasks = open.flatMap(c => c.brief.tasks).filter(t => t.channel === key)
      if (!tasks.length) return null
      const done = tasks.filter(t => t.status === "DONE").length
      return { key, label, done, total: tasks.length, pct: Math.round((done / tasks.length) * 100) }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)

  if (!queue.length && !byChannel.length) return null
  const base = `/businesses/${businessId}/campaigns`
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel className="overflow-hidden">
        <PanelHeader
          title="Needs attention"
          description={queue.length ? `${queue.length} item${queue.length === 1 ? "" : "s"} across open campaigns` : "Nothing is blocked, late, or waiting on a review"}
        />
        {queue.length ? (
          <ul className="divide-y divide-border/60 px-4 pb-2">
            {queue.slice(0, 6).map((item, idx) => (
              <li key={`${item.campaignId}-${idx}`}>
                <Link to={`${base}?campaign=${item.campaignId}`} className="flex items-center gap-2.5 py-2.5 text-xs hover:underline">
                  <span className={cn("size-1.5 shrink-0 rounded-full", item.tone === "wrong" ? "bg-wrong" : "bg-partial")} />
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">{item.detail}</span>
                  <span className="shrink-0 truncate text-[11px] text-muted-foreground">{item.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-4 pb-4 text-xs text-muted-foreground">All open campaigns are on schedule.</p>
        )}
      </Panel>
      <Panel className="overflow-hidden">
        <PanelHeader title="Deliverables by channel" description="Where the work goes and how much is done" />
        {byChannel.length ? (
          <div className="space-y-3 px-4 pb-4">
            {byChannel.map(ch => (
              <div key={ch.key} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-foreground">{ch.label}</span>
                  <span className="tabular-nums text-muted-foreground">{ch.done} of {ch.total} done</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.08]">
                  <div className="h-full rounded-full bg-(--chart-primary)" style={{ width: `${ch.pct}%` }} />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="px-4 pb-4 text-xs text-muted-foreground">No deliverables on open campaigns yet.</p>
        )}
      </Panel>
    </div>
  )
}

function PlaybookPanel({ businessId, ledger, loading }: { businessId: string; ledger: ExperimentLedger | null | undefined; loading: boolean }) {
  if (loading && !ledger) return <Skeleton className="h-40 rounded-xl" />
  if (!ledger || ledger.summary.totalDecided === 0) {
    return (
      <Panel className="space-y-2 p-6">
        <h2 className="text-sm font-medium">Experiment Ledger</h2>
        <p className="text-xs text-muted-foreground">No decided experiments yet. Ship a campaign, track real GA4 + Stripe outcomes, and record a verdict to build your compounding playbook.</p>
      </Panel>
    )
  }
  const s = ledger.summary
  const rate = s.winRate === null ? "n/a" : `${Math.round(s.winRate * 100)}% keep rate`
  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title="Experiment Ledger"
        description={`${s.totalDecided} decided (${s.kept} keep, ${s.changed} change, ${s.stopped} stop, ${s.inconclusive} inconclusive) · ${rate}`}
      />
      <ul className="divide-y divide-border/60">
        {ledger.experiments.map(e => {
          const metrics: string[] = []
          if (e.evidence.ga4Sessions !== null) metrics.push(`${e.evidence.ga4Sessions} GA4 sessions`)
          if (e.evidence.ga4KeyEvents !== null) metrics.push(`${e.evidence.ga4KeyEvents} key events`)
          if (e.evidence.stripeAttributedOrders && e.evidence.stripeAttributedOrders > 0) {
            metrics.push(`${e.evidence.stripeAttributedOrders} tagged Stripe orders${e.evidence.stripeAttributedRevenue ? ` (${e.evidence.stripeAttributedRevenue})` : ""}`)
          } else if (e.evidence.stripeCurrentOrders !== null) {
            metrics.push(`${e.evidence.stripeCurrentOrders} Stripe orders (prev ${e.evidence.stripePreviousOrders ?? 0})`)
          } else if (e.evidence.views > 0) {
            metrics.push(`${e.evidence.views} views, ${e.evidence.inquiries} inquiries`)
          }
          return (
            <li key={e.reviewId} className="px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge variant={e.verdict === "KEEP" ? "supported" : e.verdict === "STOP" ? "wrong" : "secondary"}>{e.verdict}</Badge>
                  <Link to={`/businesses/${businessId}/campaigns?campaign=${e.campaignId}`} className="text-sm font-medium hover:underline">{e.title}</Link>
                  <span className="text-xs text-muted-foreground">{e.channel} · {e.decidedAt.slice(0, 10)}</span>
                </div>
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">{e.summary}</p>
              {metrics.length ? <p className="mt-1 text-xs font-medium">{metrics.join(" · ")}</p> : null}
              {e.nextExperiment.change ? <p className="mt-1 text-xs text-muted-foreground">Next: {e.nextExperiment.change}</p> : null}
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

function CampaignList({ businessId, campaigns }: { businessId: string; campaigns: Campaign[] }) {
  const base = `/businesses/${businessId}/campaigns`
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "REVIEW" | "DRAFT" | "CLOSED">("ALL")
  const count = (st: "ACTIVE" | "REVIEW" | "DRAFT" | "CLOSED") => campaigns.filter((c) => c.brief.status === st).length
  const shown = statusFilter === "ALL" ? campaigns : campaigns.filter((c) => c.brief.status === statusFilter)
  const todayIso = new Date().toISOString().slice(0, 10)

  const statusLabel = (s: string) => (s === "ACTIVE" ? "Active" : s === "REVIEW" ? "In review" : s === "CLOSED" ? "Closed" : "Draft")
  const statusVariant = (s: string): "supported" | "partial" | "secondary" | "review" =>
    s === "ACTIVE" ? "supported" : s === "REVIEW" ? "partial" : s === "CLOSED" ? "secondary" : "review"
  const stageLabel = (s?: string) => (!s || s === "UNSPECIFIED" ? "Not set" : s.charAt(0) + s.slice(1).toLowerCase())
  const decisionLabel = (d: string) =>
    d === "KEEP" ? "Keep going" : d === "CHANGE" ? "Change it" : d === "STOP" ? "Stop" : d === "INCONCLUSIVE" ? "Inconclusive" : "Not decided"

  return (
    <Panel className="overflow-hidden">
      <PanelHeader title="Portfolio" description="Open a campaign for its brief, deliverables and results">
        <div className="flex flex-wrap items-center gap-0.5">
          {(
            [
              ["ALL", `All ${campaigns.length}`],
              ["ACTIVE", `Active ${count("ACTIVE")}`],
              ["REVIEW", `In review ${count("REVIEW")}`],
              ["DRAFT", `Drafts ${count("DRAFT")}`],
              ["CLOSED", `Closed ${count("CLOSED")}`],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setStatusFilter(k)}
              className={cn(
                "h-7 rounded-[6px] px-2.5 text-xs font-medium transition-colors",
                statusFilter === k ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-foreground/[0.04]",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </PanelHeader>
      {shown.length === 0 ? (
        <p className="p-5 text-xs text-muted-foreground">No campaigns with this status.</p>
      ) : (
        <div className="overflow-x-auto">
          <div className="min-w-[740px]">
            <div className="grid grid-cols-[minmax(0,2fr)_92px_104px_140px_140px_110px] gap-4 px-2 py-2.5 text-xs font-medium text-foreground">
              <span>Campaign</span>
              <span>Status</span>
              <span>Stage</span>
              <span>Timeline</span>
              <span>Deliverables</span>
              <span className="text-right">Readiness</span>
            </div>
            <ul className="flex flex-col">
              {shown.map((c) => {
                const done = c.brief.tasks.filter((t) => t.status === "DONE").length
                const total = c.brief.tasks.length
                const blockers = campaignBlockers(c.brief).length
                const reviewDue = Boolean(c.brief.status !== "CLOSED" && c.brief.reviewDate && c.brief.reviewDate <= todayIso)
                const timelineSub =
                  c.brief.status === "CLOSED"
                    ? "Closed"
                    : reviewDue
                      ? "Review due"
                      : c.brief.reviewDate
                        ? reviewIn(c.brief.reviewDate, todayIso)
                        : ""
                return (
                  <li key={c.id}>
                    <Link
                      to={`${base}?campaign=${c.id}`}
                      className="grid grid-cols-[minmax(0,2fr)_92px_104px_140px_140px_110px] items-center gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <div className="min-w-0">
                        <h2 className="truncate text-sm font-medium text-foreground">{c.brief.title || "Untitled campaign"}</h2>
                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{c.brief.goal || "Goal not set yet"}</p>
                      </div>
                      <div>
                        <Badge variant={statusVariant(c.brief.status)}>{statusLabel(c.brief.status)}</Badge>
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {stageLabel(c.brief.distribution?.funnelStage)}
                      </div>
                      <div className="min-w-0">
                        {!c.brief.launchDate && !c.brief.reviewDate ? (
                          <span className="text-xs text-muted-foreground">Not scheduled</span>
                        ) : (
                          <>
                            <p className="truncate text-xs tabular-nums text-foreground">
                              {monthDay(c.brief.launchDate)} to {monthDay(c.brief.reviewDate)}
                            </p>
                            {timelineSub ? (
                              <p className={cn("truncate text-[11px]", reviewDue ? "text-partial" : "text-muted-foreground")}>
                                {timelineSub}
                              </p>
                            ) : null}
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/[0.06]">
                          <div
                            className="h-full rounded-full bg-(--chart-primary)"
                            style={{ width: `${total > 0 ? (done / total) * 100 : 0}%` }}
                          />
                        </div>
                        <span className="text-xs tabular-nums text-muted-foreground">
                          {done}/{total}
                        </span>
                      </div>
                      <div className="text-right text-xs font-medium">
                        {c.brief.status === "CLOSED" ? (
                          <span className="text-muted-foreground">{decisionLabel(c.brief.decision)}</span>
                        ) : blockers === 0 ? (
                          <span className="text-supported">Brief ready</span>
                        ) : (
                          <span className={c.brief.status === "ACTIVE" ? "text-partial" : "text-muted-foreground"}>
                            {blockers} to do
                          </span>
                        )}
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        </div>
      )}
    </Panel>
  )
}

function HowItWorks() {
  return <StepFlow steps={CAMPAIGN_STAGES.map(s => ({ key: s.status, label: s.label, hint: s.hint, state: "todo" as const }))} />
}

function NoCampaigns({ businessId }: { businessId: string }) {
  const ideas = useApi(`growth-opps:${businessId}`, () => Growth.list(businessId))
  const approved = (ideas.data?.opportunities ?? []).filter(o => o.status === "APPROVED")
  return (
    <div className="space-y-5">
      <Panel className="space-y-4 p-5">
        <div>
          <h2 className="text-sm font-medium">No campaigns yet</h2>
          <p className="mt-1 max-w-prose text-xs leading-relaxed text-muted-foreground">Tell the agent what you want more of. It saves a plan here with the audience, the message and each piece of work, then prepares the work for you to approve. Creating a plan never publishes, sends or spends anything.</p>
        </div>
        <Button asChild size="sm"><Link to={askAgentPath(businessId, "/campaign")}>Plan a campaign with the agent</Link></Button>
      </Panel>
      {approved.length ? (
        <Panel>
          <PanelHeader title="Start from an idea you approved" description="The agent can turn any of these into a campaign plan." />
          <ul className="divide-y divide-border/60 px-4 pb-1">
            {approved.slice(0, 5).map(o => (
              <li key={o.id} className="flex flex-wrap items-center gap-3 py-3">
                <SparklesIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm">{o.title}</p>
                  {o.proposedChange ? <p className="truncate text-xs text-muted-foreground">{o.proposedChange}</p> : null}
                </div>
                <Button asChild size="sm" variant="outline"><Link to={askAgentPath(businessId, fromIdeaPrompt(o))}>Turn into a campaign</Link></Button>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
      <section className="space-y-3">
        <div>
          <h2 className="text-sm font-medium">How a campaign works</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">Every campaign moves through the same four stages. You see each one here.</p>
        </div>
        <HowItWorks />
      </section>
    </div>
  )
}

export function CampaignProgress({ businessId, campaign }: { businessId: string; campaign: Campaign }) {
  const b = campaign.brief
  const attention = campaignAttention(campaign)
  const at = campaignStage(campaign)
  const ask = (message: string) => askAgentPath(businessId, `Read marketing campaign ${campaign.id} and its current run. ${message} Do not invent delivery, measurements or attribution.`)
  const d = b.distribution
  const decision = b.decision === "UNDECIDED" ? "" : b.decision.charAt(0) + b.decision.slice(1).toLowerCase()
  const doneTasks = b.tasks.filter((t) => t.status === "DONE").length
  const totalTasks = b.tasks.length
  const taskPct = totalTasks > 0 ? Math.round((doneTasks / totalTasks) * 100) : 0
  return (
    <div className="space-y-5">
      <StepFlow steps={CAMPAIGN_STAGES.map((s, i) => ({ key: s.status, label: s.label, hint: s.hint, state: i < at || b.status === "CLOSED" ? "done" as const : i === at ? "current" as const : "todo" as const }))} />

      {/* Desktop Brief Summary Grid + Timeline Bar */}
      <Panel className="space-y-4 p-4">
        <div className="grid gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
            <div className="text-[11px] font-medium text-muted-foreground">Status</div>
            <div className="mt-1 flex items-center gap-2">
              <span className="text-sm font-medium capitalize text-foreground">{b.status.toLowerCase()}</span>
              {attention.tone === "blocked" ? <Badge variant="wrong">Blocked</Badge> : null}
            </div>
          </div>
          <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
            <div className="text-[11px] font-medium text-muted-foreground">Channel</div>
            <div className="mt-1 truncate text-sm font-medium text-foreground">{d?.primaryChannel || "Not set"}</div>
          </div>
          <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
            <div className="text-[11px] font-medium text-muted-foreground">Deliverables</div>
            <div className="mt-1 text-sm font-medium tabular-nums text-foreground">
              {totalTasks > 0 ? `${doneTasks} of ${totalTasks} done` : "None planned"}
            </div>
          </div>
          <div className="rounded-lg border border-border/70 bg-muted/20 px-3 py-2.5">
            <div className="text-[11px] font-medium text-muted-foreground">Timeline</div>
            <div className="mt-1 truncate text-sm font-medium tabular-nums text-foreground">
              {b.launchDate || b.reviewDate ? `${b.launchDate || "TBD"} → ${b.reviewDate || "TBD"}` : "Dates not set"}
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Campaign progress</span>
            <span className="tabular-nums font-medium text-foreground">{taskPct}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-foreground/[0.08]">
            <div
              className="h-full rounded-full bg-(--chart-primary) transition-all"
              style={{ width: `${taskPct}%` }}
            />
          </div>
        </div>
      </Panel>

      <CampaignTimingPanel businessId={businessId} campaign={campaign} />

      <Panel className="flex flex-wrap items-center gap-3 p-4">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-2 text-xs text-muted-foreground">Next step{attention.tone === "blocked" ? <Badge variant="wrong">Blocked</Badge> : null}</p>
          <p className="mt-0.5 text-sm">{b.nextMove || attention.next}</p>
        </div>
        <Button asChild size="sm"><Link to={askAgentPath(businessId, continuePrompt(campaign.id))}>Continue with agent</Link></Button>
      </Panel>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <CampaignDeliverables key={`${campaign.id}:${campaign.revision}`} businessId={businessId} campaign={campaign} />
        <Panel>
          <PanelHeader title="The plan" description={`${campaign.created_by_actor === "ASSISTANT" ? "Prepared by the agent" : "Saved plan"}, revision ${campaign.revision}.`}>
            <Button asChild variant="ghost" size="sm"><Link to={`/businesses/${businessId}/campaigns?campaign=${campaign.id}&edit=true`}>Edit details</Link></Button>
          </PanelHeader>
          <dl className="grid gap-4 px-4 pt-2 pb-4">
            <Summary label="Goal" value={b.goal} />
            <Summary label="Who it is for" value={b.audience} />
            <Summary label="Offer" value={b.offer} />
            <Summary label="Message" value={b.message} />
            <Summary label="Main channel" value={d?.primaryChannel ?? ""} />
          </dl>
        </Panel>
      </div>

      <Panel>
        <PanelHeader title="Results" description="What was measured against the target. A change after a campaign is not proof the campaign caused it." />
        <div className="space-y-4 px-4 pt-2 pb-4">
          <dl className="grid gap-4 sm:grid-cols-4">
            <Summary label="Success metric" value={b.metric} />
            <Summary label="Before" value={b.baseline} fallback="No baseline recorded." />
            <Summary label="Target" value={b.target} />
            <Summary label="Review date" value={b.reviewDate} />
          </dl>
          <dl className="grid gap-4">
            <Summary label="What happened" value={b.result} fallback="No results recorded yet. Impact is unknown." />
            {decision ? <Summary label="Decision" value={decision} /> : null}
            {b.learning ? <Summary label="Learning" value={b.learning} /> : null}
          </dl>
          <Button asChild variant="outline" size="sm"><Link to={ask("Review available evidence against the saved target, explain uncertainty, and recommend the next decision for my review.")}>Review results with agent</Link></Button>
        </div>
      </Panel>

      <MoreDetails>
        <dl className="grid gap-4 sm:grid-cols-2">
          <Summary label="Why this channel" value={d?.rationale ?? ""} />
          <Summary label="Hypothesis" value={b.hypothesis} />
          <Summary label="Kind of channel" value={d && d.motion !== "UNSPECIFIED" ? d.motion.toLowerCase().replaceAll("_", " ") : ""} />
          <Summary label="Funnel stage" value={d && d.funnelStage !== "UNSPECIFIED" ? d.funnelStage.toLowerCase() : ""} />
          <Summary label="Where people land" value={d?.destination ?? ""} />
          <Summary label="How often" value={d?.cadence ?? ""} />
          <Summary label="Proposed budget (not approval to spend)" value={d?.budget ?? ""} />
          <Summary label="What counts as a conversion" value={d?.conversionEvent ?? ""} />
          <Summary label="Tracking plan (not yet verified)" value={d?.trackingPlan ?? ""} />
          <Summary label="Owner" value={b.owner} />
          <Summary label="Planned launch" value={b.launchDate} />
          <Summary label="Last saved" value={campaign.updated_at} />
        </dl>
        <p className="mt-4 text-xs text-muted-foreground">These are planning notes. A date or cadence here does not schedule anything, and a budget here does not allow spending.</p>
      </MoreDetails>
    </div>
  )
}

function MoreDetails({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <Panel>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex w-full items-center gap-2 px-4 py-3 text-left text-xs font-medium transition-colors hover:bg-accent">
          <ChevronDownIcon aria-hidden className={cn("size-3.5 text-muted-foreground transition-transform", !open && "-rotate-90")} />
          More plan details
          <span className="font-normal text-muted-foreground">Channel reasoning, budget, tracking and dates</span>
        </CollapsibleTrigger>
        <CollapsibleContent className="px-4 pt-1 pb-4">{children}</CollapsibleContent>
      </Collapsible>
    </Panel>
  )
}

function Summary({ label, value, fallback = "Not set yet." }: { label: string; value: string; fallback?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 whitespace-pre-wrap break-words text-sm leading-relaxed", !value && "text-muted-foreground")}>{value || fallback}</dd>
    </div>
  )
}

/** "Nov 26", as the desktop writes a campaign's dates. */
function monthDay(iso: string | null | undefined): string {
  if (!iso) return "—"
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric" })
}

/** "Review in 9 days", "Review tomorrow". */
function reviewIn(review: string, todayIso: string): string {
  const days = Math.round((new Date(`${review.slice(0, 10)}T00:00:00`).getTime() - new Date(`${todayIso.slice(0, 10)}T00:00:00`).getTime()) / 86_400_000)
  if (!Number.isFinite(days)) return `Review ${review}`
  return days <= 0 ? "Review due" : days === 1 ? "Review tomorrow" : `Review in ${days} days`
}
