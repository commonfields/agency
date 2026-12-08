// Campaigns: one push toward the goal, planned and prepared by the agent and
// approved by you. The list says where each campaign stands and what comes
// next; a campaign opens to its stage, next step, plan, deliverables and
// results. Nothing here is a form; changes go through the agent.
import { useState, type ReactNode } from "react"
import { Link, useParams, useSearchParams } from "react-router"
import { CalendarIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, RocketIcon, SparklesIcon } from "lucide-react"
import { toast } from "sonner"
import type { Campaign, GrowthOpportunity } from "@openrecord/contracts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { PageHeader, Panel, PanelHeader, StepFlow } from "@/components/page"
import { CampaignDeliverables } from "@/components/campaign-runs"
import { CAMPAIGN_STAGES, Campaigns, campaignAttention, campaignStage, campaignsKey, deliverableSummary, type ExperimentLedger, type WeeklyGrowthBrief } from "@/lib/campaigns"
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
      <PageHeader title={selected ? selected.brief.title : "Campaigns"}
        {...(selectedId ? { back: { to: base, label: "Campaigns" } } : {})}
        description={selected ? selected.brief.goal || "Goal not set yet." : "Ship bundles in one click, track real outcomes, and compound on what converts."}
        {...(selectedId ? {} : {
          actions: (
            <div className="flex flex-wrap items-center gap-2">
              {brief.data?.attributionSnippet ? (
                <Button size="sm" variant="outline" onClick={copySnippet}><CopyIcon className="mr-1.5 size-3.5" />Copy tracking script</Button>
              ) : null}
              <Button asChild size="sm"><Link to={askAgentPath(id, "/campaign")}>Plan a campaign</Link></Button>
            </div>
          ),
        })} />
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
            <Tabs value={tab} onValueChange={v => setTab(v as "today" | "schedule" | "playbook")}>
              <TabsList>
                <TabsTrigger value="today">Today</TabsTrigger>
                <TabsTrigger value="schedule">Schedule</TabsTrigger>
                <TabsTrigger value="playbook">Playbook{ledger.data?.summary.totalDecided ? ` (${ledger.data.summary.totalDecided})` : ""}</TabsTrigger>
              </TabsList>
            </Tabs>
            {tab === "today" ? (
              <div className="space-y-5">
                {brief.data ? <ActionQueuePanel businessId={id} brief={brief.data} approvingId={approvingId} onApprove={approveBundle} /> : null}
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
                {cal.loading && !cal.data ? <Skeleton className="h-32 rounded-lg" /> : (
                  <div className="space-y-3">
                    {(cal.data?.items.length ?? 0) === 0 && (cal.data?.campaignItems.length ?? 0) === 0 ? (
                      <p className="text-xs text-muted-foreground">Nothing scheduled in this window. Ask the agent to schedule posts or deliverables.</p>
                    ) : (
                      <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
                        {(cal.data?.items ?? []).map(item => (
                          <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                            <div className="min-w-0">
                              <p className="truncate font-medium text-foreground">{item.summary || `${item.provider} ${item.kind}`}</p>
                              <p className="text-muted-foreground">{item.scheduledFor ? item.scheduledFor.replace("T", " ").slice(0, 16) + " UTC" : "Unscheduled"}</p>
                            </div>
                            <Badge variant={item.status === "DONE" || item.status === "SCHEDULED" ? "supported" : "secondary"}>{item.status}</Badge>
                          </li>
                        ))}
                        {(cal.data?.campaignItems ?? []).map((ci, idx) => (
                          <li key={`${ci.campaignId}-${idx}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                            <div className="min-w-0">
                              <p className="truncate font-medium text-foreground">{ci.title} · {ci.campaignTitle}</p>
                              <p className="text-muted-foreground">{ci.date}</p>
                            </div>
                            <Badge variant="outline">{ci.kind}</Badge>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </Panel>
            ) : (
              <PlaybookPanel businessId={id} ledger={ledger.data} loading={ledger.loading} />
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

/** Four small segments: where the saved plan is. */
function StageMeter({ campaign }: { campaign: Campaign }) {
  const at = campaignStage(campaign)
  return (
    <span className="flex items-center gap-1" aria-label={`Stage ${at + 1} of ${CAMPAIGN_STAGES.length}: ${CAMPAIGN_STAGES[at]!.label}`}>
      {CAMPAIGN_STAGES.map((s, i) => <span key={s.status} aria-hidden className={cn("h-1 w-6 rounded-full", i <= at ? "bg-primary" : "bg-muted-foreground/20")} />)}
    </span>
  )
}

function CampaignList({ businessId, campaigns }: { businessId: string; campaigns: Campaign[] }) {
  const base = `/businesses/${businessId}/campaigns`
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "REVIEW" | "DRAFT" | "CLOSED">("ALL")
  const shown = statusFilter === "ALL" ? campaigns : campaigns.filter((c) => c.brief.status === statusFilter)
  const open = campaigns.filter((c) => c.brief.status !== "CLOSED")

  // Funnel coverage (matching desktop `cp-stages`)
  const stages = ["AWARENESS", "CONSIDERATION", "CONVERSION", "ACTIVATION", "RETENTION", "EXPANSION", "REFERRAL"]
  const byStage = stages
    .map((st) => ({
      name: st.charAt(0) + st.slice(1).toLowerCase(),
      count: open.filter((c) => c.brief.distribution?.funnelStage === st).length,
    }))
    .filter((x) => x.count > 0)
  const maxStage = Math.max(1, ...byStage.map((x) => x.count))

  // Deliverables by channel (matching desktop `cp-channels`)
  const channels = [
    ["WEBSITE", "Website"],
    ["EMAIL", "Email"],
    ["PAID", "Paid"],
    ["SOCIAL", "Social"],
    ["OTHER", "Other"],
  ] as const
  const byChannel = channels
    .map(([key, name]) => {
      const all = open.flatMap((c) => c.brief.tasks).filter((t) => t.channel === key)
      const done = all.filter((t) => t.status === "DONE").length
      return { name, done, total: all.length }
    })
    .filter((x) => x.total > 0)

  // Needs attention queue (matching desktop `cp-queue`)
  const todayIso = new Date().toISOString().slice(0, 10)
  const queue: Array<{ id: string; title: string; tone: string; what: string }> = []
  for (const c of open) {
    if (c.brief.reviewDate && c.brief.reviewDate <= todayIso) {
      queue.push({ id: c.id, title: c.brief.title, tone: "bg-partial", what: "Review due: record results and decide" })
    }
    for (const t of c.brief.tasks) {
      if (t.status === "BLOCKED") {
        queue.push({ id: c.id, title: c.brief.title, tone: "bg-wrong", what: `Blocked: ${t.title}` })
      } else if (t.status !== "DONE" && t.due && t.due < todayIso) {
        queue.push({ id: c.id, title: c.brief.title, tone: "bg-partial", what: `Late: ${t.title}, due ${t.due}` })
      }
    }
  }

  return (
    <div className="space-y-5">
      <Panel className="overflow-hidden">
        <PanelHeader title="Portfolio" description="Open a campaign for its brief, deliverables and results">
          <div className="flex flex-wrap items-center gap-0.5">
            {(
              [
                ["ALL", "All"],
                ["ACTIVE", "Active"],
                ["REVIEW", "In review"],
                ["DRAFT", "Draft"],
                ["CLOSED", "Closed"],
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
          <>
            <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)_1rem] gap-6 border-b border-border/60 px-5 py-2.5 text-xs text-muted-foreground md:grid">
              <span>Campaign</span><span>Stage</span><span>Next step</span><span />
            </div>
            <ul className="divide-y divide-border/60">
              {shown.map((c) => {
                const attention = campaignAttention(c)
                return (
                  <li key={c.id}>
                    <Link to={`${base}?campaign=${c.id}`} className="grid items-center gap-3 px-5 py-4 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)_1rem] md:gap-6">
                      <div className="min-w-0">
                        <h2 className="truncate text-sm font-medium">{c.brief.title}</h2>
                        <p className="mt-0.5 truncate text-xs text-muted-foreground">{c.brief.goal || "Goal not set yet"}</p>
                      </div>
                      <div className="space-y-1.5">
                        <span className="flex items-center gap-2">
                          <span className="text-xs font-medium">{CAMPAIGN_STAGES[campaignStage(c)]!.label}</span>
                          {attention.tone === "blocked" ? <Badge variant="wrong">Blocked</Badge> : null}
                        </span>
                        <StageMeter campaign={c} />
                      </div>
                      <div className="min-w-0 text-xs leading-relaxed">
                        <p>{attention.next}</p>
                        <p className="text-muted-foreground">{deliverableSummary(c)}.</p>
                      </div>
                      <ChevronRightIcon aria-hidden className="hidden size-4 text-muted-foreground md:block" />
                    </Link>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </Panel>

      {/* Desktop 3-card portfolio analytics row: Funnel coverage, Deliverables by channel, Needs attention */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel className="overflow-hidden">
          <PanelHeader title="Funnel coverage" description="Open campaigns by the stage they work on" />
          <div className="space-y-3 p-4">
            {byStage.length === 0 ? (
              <p className="text-xs text-muted-foreground">No funnel stage set on open campaigns yet.</p>
            ) : (
              byStage.map((s) => (
                <div key={s.name} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-foreground">{s.name}</span>
                    <span className="tabular-nums text-muted-foreground">{s.count}</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.06]">
                    <div className="h-full rounded-full bg-(--chart-primary)" style={{ width: `${(s.count / maxStage) * 100}%` }} />
                  </div>
                </div>
              ))
            )}
          </div>
        </Panel>

        <Panel className="overflow-hidden">
          <PanelHeader title="Deliverables by channel" description="Where the work goes, and how much is done" />
          <div className="space-y-3 p-4">
            {byChannel.length === 0 ? (
              <p className="text-xs text-muted-foreground">No deliverables on open campaigns yet.</p>
            ) : (
              byChannel.map((ch) => (
                <div key={ch.name} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-foreground">{ch.name}</span>
                    <span className="tabular-nums text-muted-foreground">{ch.done} of {ch.total} done</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.06]">
                    <div className="h-full rounded-full bg-(--chart-primary)" style={{ width: `${(ch.done / ch.total) * 100}%` }} />
                  </div>
                </div>
              ))
            )}
          </div>
        </Panel>

        <Panel className="overflow-hidden">
          <PanelHeader title="Needs attention" description={`${queue.length} items across open campaigns`} />
          <div className="divide-y divide-border/60">
            {queue.length === 0 ? (
              <p className="p-4 text-xs text-muted-foreground">Nothing is blocked, late or waiting on a review.</p>
            ) : (
              queue.slice(0, 6).map((item, idx) => (
                <Link
                  key={`${item.id}-${idx}`}
                  to={`${base}?campaign=${item.id}`}
                  className="flex items-start gap-2.5 px-4 py-2.5 transition-colors hover:bg-accent/50"
                >
                  <span className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", item.tone)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-foreground">{item.what}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">{item.title}</span>
                  </span>
                </Link>
              ))
            )}
          </div>
        </Panel>
      </div>
    </div>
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
  return (
    <div className="space-y-5">
      <StepFlow steps={CAMPAIGN_STAGES.map((s, i) => ({ key: s.status, label: s.label, hint: s.hint, state: i < at || b.status === "CLOSED" ? "done" as const : i === at ? "current" as const : "todo" as const }))} />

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
