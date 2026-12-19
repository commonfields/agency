import { useState } from "react"
import { Link, useNavigate, useParams } from "react-router"
import { PlayIcon, SparklesIcon } from "lucide-react"
import { toast } from "sonner"
import { BusinessLogo } from "@/components/business-logo"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Panel, PanelHeader } from "@/components/page"
import { IssueStateBadge } from "@/components/status"
import { api, type IssueWithEvidence } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import { useApi } from "@/lib/use-api"
import { useWorkspace } from "@/lib/workspace"
import { cn } from "@/lib/utils"
import { IssuesPage } from "./issues"

interface Frac {
  readonly n: number
  readonly d: number
  readonly share?: number | null
}

interface AiSearchResponse {
  readonly brand: string
  readonly competitors: ReadonlyArray<string>
  readonly engines: ReadonlyArray<{ readonly id: string; readonly label: string; readonly model: string }>
  readonly tracking: {
    readonly enabled: boolean
    readonly running: boolean
    readonly lastRunAt: string | null
    readonly nextRunAt: string | null
    readonly prompts: ReadonlyArray<string>
  }
  readonly days: number
  readonly report: {
    readonly headline?: {
      readonly visibilityScore?: number | null
      readonly mentioned?: Frac
      readonly averagePosition?: number | null
      readonly answersCitingOwnSite?: Frac
      readonly negativeMentions?: number
    }
    readonly engines?: ReadonlyArray<{ readonly engine: string; readonly brandMentioned: Frac }>
    readonly shareOfVoice?: ReadonlyArray<{
      readonly brand: string
      readonly isBusiness?: boolean
      readonly officialHost?: string | null
      readonly answers: Frac
      readonly averagePosition?: number | null
    }>
    readonly perQuestion?: ReadonlyArray<{ readonly prompt: string; readonly brandMentioned: Frac }>
    readonly citations?: {
      readonly competitorSites?: Frac
      readonly topDomains?: ReadonlyArray<{ readonly domain: string; readonly citations: number }>
    }
    readonly fanOut?: ReadonlyArray<{ readonly query: string }>
    readonly contentGaps?: ReadonlyArray<{
      readonly prompt: string
      readonly competitorsNamed?: ReadonlyArray<string>
      readonly sourcesCited?: ReadonlyArray<string>
      readonly closestOwnPage?: string | null
    }>
    readonly trend?: ReadonlyArray<{ readonly date?: string; readonly brandMentioned: number; readonly answers: number }>
  } | null
  readonly method: string
}

function fracText(f?: Frac | null): string {
  if (!f || !f.d) return "—"
  if (typeof f.share === "number") return `${Math.round(f.share)}%`
  return `${f.n} of ${f.d}`
}

function VisibilityTrendChart({ points }: { points: ReadonlyArray<{ readonly date?: string; readonly brandMentioned: number; readonly answers: number }> }) {
  const W = 720
  const H = 140
  const ratios = points.map((p) => (p.answers > 0 ? p.brandMentioned / p.answers : 0))
  const coords = ratios.map((r, i) => ({
    x: (i / Math.max(1, ratios.length - 1)) * W,
    y: H - 10 - r * (H - 24),
  }))
  const line = coords.map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ")
  const area = `${line} L${W},${H} L0,${H} Z`
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-[140px] w-full" aria-label="Visibility share over time">
      <defs>
        <linearGradient id="ai-vis-grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--chart-primary)" stopOpacity="0.24" />
          <stop offset="100%" stopColor="var(--chart-primary)" stopOpacity="0.01" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#ai-vis-grad)" />
      <path d={line} fill="none" stroke="var(--chart-primary)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function AiSearchPage() {
  const { id = "" } = useParams()
  const navigate = useNavigate()
  const { activeBusiness, businesses } = useWorkspace()
  const [aiTab, setAiTab] = useState<"visibility" | "accuracy" | "discovery">("visibility")
  const [selectedIssue, setSelectedIssue] = useState<IssueWithEvidence | null>(null)
  const [days, setDays] = useState<7 | 28 | 90>(28)
  const [starting, setStarting] = useState(false)

  const query = useApi(
    `ai-search:${id}:${days}`,
    () => api<AiSearchResponse>(`/api/businesses/${encodeURIComponent(id)}/ai-search?days=${days}`),
    { pollMs: 20000 },
  )

  const runNow = async () => {
    setStarting(true)
    try {
      await api(`/api/businesses/${encodeURIComponent(id)}/ai-search/run`, { method: "POST" })
      toast.success("AI visibility check started")
      await query.reload()
    } catch (e) {
      const tag = (e as { body?: { _tag?: string } })?.body?._tag
      toast.error(tag === "NoSubscriptionConnected" ? "Connect an AI subscription in Settings > Agent first" : "Could not start AI search run")
    } finally {
      setStarting(false)
    }
  }

  const data = query.data
  const report = data?.report ?? null
  const h = report?.headline
  const brands = [...(report?.shareOfVoice ?? [])]
    .filter((b) => (b.answers?.d ?? 0) > 0)
    .sort((a, b) => b.answers.n - a.answers.n)

  return (
    <div className="rise-in w-full space-y-5 pb-8">
      {/* Desktop AI Reach 3-tab chip bar: Visibility | Accuracy | Discovery */}
      <div role="tablist" aria-label="AI Reach" className="flex flex-wrap items-center gap-1 pb-1">
        {(
          [
            { key: "visibility", label: "Visibility" },
            { key: "accuracy", label: "Accuracy" },
            { key: "discovery", label: "Discovery" },
          ] as const
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={aiTab === t.key}
            onClick={() => setAiTab(t.key)}
            className={cn(
              "inline-flex h-6 items-center rounded-[6px] px-2 text-xs transition-colors",
              aiTab === t.key ? "bg-foreground/[0.06] font-medium text-foreground" : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {aiTab === "accuracy" ? (
        <>
          <IssuesPage onSelectIssue={setSelectedIssue} />
          <Dialog open={selectedIssue !== null} onOpenChange={(o) => { if (!o) setSelectedIssue(null) }}>
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[680px]">
              {selectedIssue ? (
                <>
                  <DialogHeader>
                    <div className="flex flex-wrap items-center gap-2 pr-6">
                      <IssueStateBadge state={selectedIssue.state} />
                      <span className="text-xs text-muted-foreground">
                        {selectedIssue.provider}{selectedIssue.observed_model ? ` · ${selectedIssue.observed_model}` : ""}
                      </span>
                      <span className="text-xs text-muted-foreground">· {relativeTime(selectedIssue.collected_at)}</span>
                    </div>
                    <DialogTitle className="pt-1 text-base leading-snug">
                      {selectedIssue.question_prompt || selectedIssue.claim_text}
                    </DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4 pt-2 text-sm">
                    <div className="rounded-lg border border-border bg-muted/25 p-3.5">
                      <div className="text-xs font-medium text-muted-foreground">What the AI assistant said</div>
                      <p className="mt-1 whitespace-pre-wrap leading-relaxed text-foreground">{selectedIssue.claim_text}</p>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                      <Button variant="outline" size="sm" onClick={() => setSelectedIssue(null)}>Close</Button>
                      <Button asChild size="sm">
                        <Link to={`/businesses/${id}/issues/${selectedIssue.claim_id}`}>Open full issue detail</Link>
                      </Button>
                    </div>
                  </div>
                </>
              ) : null}
            </DialogContent>
          </Dialog>
        </>
      ) : aiTab === "discovery" ? (
        <Panel className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-medium text-foreground">AI Discovery</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">Measured AI answer checks and AI-referred visits over the selected period.</p>
            </div>
            <Button asChild size="sm" variant="outline">
              <Link to={`/businesses/${id}/results/ai-discovery`}>Full Analytics view</Link>
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div className="rounded-lg border border-border bg-background/60 p-3.5">
              <p className="text-xs text-muted-foreground">Tracked questions</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{data?.tracking.prompts.length ?? 0}</p>
            </div>
            <div className="rounded-lg border border-border bg-background/60 p-3.5">
              <p className="text-xs text-muted-foreground">Connected AI engines</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{data?.engines.length ?? 0}</p>
            </div>
            <div className="rounded-lg border border-border bg-background/60 p-3.5">
              <p className="text-xs text-muted-foreground">Site citation rate</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{fracText(h?.answersCitingOwnSite)}</p>
            </div>
          </div>
        </Panel>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              {data?.tracking.running
                ? "Asking the tracked questions now…"
                : data?.tracking.lastRunAt
                  ? `Last checked ${relativeTime(data.tracking.lastRunAt)}.`
                  : "Not checked yet."}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-0.5">
                {([7, 28, 90] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDays(d)}
                    className={cn(
                      "h-7 rounded-[6px] px-2.5 text-xs font-medium transition-colors",
                      days === d ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-foreground/[0.04]",
                    )}
                  >
                    {d} days
                  </button>
                ))}
              </div>
              <Button size="sm" disabled={starting || data?.tracking.running} onClick={() => void runNow()}>
                <PlayIcon className="mr-1.5 size-3.5" />
                {data?.tracking.running ? "Checking…" : "Check now"}
              </Button>
            </div>
          </div>

          {query.loading && !data ? (
            <Skeleton className="h-56 rounded-xl" />
          ) : data && report ? (
            <div className="space-y-5">
              {/* Headline 4-KPI strip */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Panel className="p-4">
                  <p className="text-xs text-muted-foreground">Visibility score</p>
                  <p className="mt-1.5 text-2xl font-semibold tabular-nums text-supported">
                    {typeof h?.visibilityScore === "number" ? Math.round(h.visibilityScore) : "—"}
                  </p>
                </Panel>
                <Panel className="p-4">
                  <p className="text-xs text-muted-foreground">Named in AI answers</p>
                  <p className="mt-1.5 text-2xl font-semibold tabular-nums">{fracText(h?.mentioned)}</p>
                </Panel>
                <Panel className="p-4">
                  <p className="text-xs text-muted-foreground">Average position</p>
                  <p className="mt-1.5 text-2xl font-semibold tabular-nums">
                    {typeof h?.averagePosition === "number" ? `#${h.averagePosition.toFixed(1)}` : "—"}
                  </p>
                </Panel>
                <Panel className="p-4">
                  <p className="text-xs text-muted-foreground">Answers citing your site</p>
                  <p className="mt-1.5 text-2xl font-semibold tabular-nums">{fracText(h?.answersCitingOwnSite)}</p>
                </Panel>
              </div>

              {/* Visibility trend area chart (matching desktop `area_trend`) */}
              {(report.trend?.length ?? 0) >= 2 ? (
                <Panel className="overflow-hidden">
                  <PanelHeader title="Visibility trend" description="Share of AI answers naming your brand over time" />
                  <div className="p-5">
                    <VisibilityTrendChart points={report.trend!} />
                  </div>
                </Panel>
              ) : null}

              {/* Share of voice leaderboard */}
              {brands.length > 0 ? (
                <Panel className="overflow-hidden">
                  <PanelHeader title="Share of voice" description="Brands named most often in AI answers across your tracked questions" />
                  <div className="space-y-3.5 p-5">
                    {brands.map((b, idx) => {
                      const share = b.answers.n / Math.max(1, b.answers.d)
                      const matched = b.isBusiness
                        ? activeBusiness
                        : businesses.find((x) => x.name.toLowerCase() === b.brand.toLowerCase())
                      return (
                        <div key={b.brand} className="space-y-1.5">
                          <div className="flex items-center gap-2.5">
                            <BusinessLogo
                              name={b.brand}
                              websiteUrl={matched?.websiteUrl}
                              iconUrl={matched?.iconUrl}
                              domain={b.officialHost}
                              size={24}
                            />
                            <div className="min-w-0 flex-1">
                              <span className="text-sm font-medium text-foreground">
                                {b.isBusiness ? `${b.brand} (you)` : b.brand}
                              </span>
                              <span className="ml-2 text-xs text-muted-foreground">
                                {b.answers.n} of {b.answers.d}
                                {typeof b.averagePosition === "number" ? ` · #${b.averagePosition.toFixed(1)}` : ""}
                              </span>
                            </div>
                            <span className="text-sm font-medium tabular-nums">{Math.round(share * 100)}%</span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.06]">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.min(100, Math.max(0, share * 100))}%`,
                                backgroundColor: b.isBusiness ? "var(--chart-primary)" : ["#2b8a8f", "#b7832f", "#7d5bbf", "#b85b72", "#5d8a4a"][idx % 5],
                              }}
                            />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </Panel>
              ) : null}

              {/* Engines + Fan-out searches */}
              <div className="grid gap-4 lg:grid-cols-2">
                <Panel className="overflow-hidden">
                  <PanelHeader title="By AI assistant" description="How often each connected assistant names your brand" />
                  <div className="divide-y divide-border/60">
                    {(report.engines ?? []).length === 0 ? (
                      <p className="p-4 text-xs text-muted-foreground">No per-engine breakdown recorded yet.</p>
                    ) : (
                      (report.engines ?? []).map((e) => (
                        <div key={e.engine} className="flex items-center justify-between px-4 py-2.5 text-sm">
                          <span className="font-medium">{e.engine}</span>
                          <span className="tabular-nums text-muted-foreground">
                            {e.brandMentioned.n} of {e.brandMentioned.d} ({fracText(e.brandMentioned)})
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </Panel>

                <Panel className="overflow-hidden">
                  <PanelHeader title="What the AI searched for" description="Web queries the models ran before answering" />
                  <div className="divide-y divide-border/60">
                    {(report.fanOut ?? []).length === 0 ? (
                      <p className="p-4 text-xs text-muted-foreground">No web search queries recorded yet.</p>
                    ) : (
                      (report.fanOut ?? []).slice(0, 8).map((q) => (
                        <div key={q.query} className="px-4 py-2.5 text-xs text-foreground">
                          {q.query}
                        </div>
                      ))
                    )}
                  </div>
                </Panel>
              </div>

              {/* Content gaps */}
              {(report.contentGaps ?? []).length > 0 ? (
                <Panel className="overflow-hidden">
                  <PanelHeader title="Content gaps" description="Questions where competitors are named instead of you" />
                  <div className="divide-y divide-border/60">
                    {(report.contentGaps ?? []).map((g) => {
                      const who = g.competitorsNamed?.length ? g.competitorsNamed.join(", ") : "other brands"
                      const prompt = `Buyers ask "${g.prompt}" and AI answers name ${who} instead of ${data.brand}. Look at what those answers cite and propose the page or change that would get ${data.brand} named there, for me to approve.`
                      return (
                        <div key={g.prompt} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-foreground">{g.prompt}</p>
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              Competitors named: {who}
                              {g.closestOwnPage ? ` · Closest page: ${g.closestOwnPage}` : ""}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => navigate(`/businesses/${id}/agent?prompt=${encodeURIComponent(prompt)}`)}
                          >
                            Ask agent to fix
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                </Panel>
              ) : null}

              {/* Top cited domains */}
              {(report.citations?.topDomains ?? []).length > 0 ? (
                <Panel className="overflow-hidden">
                  <PanelHeader title="Sources answers lean on" description="Domains cited most often across checked answers" />
                  <div className="divide-y divide-border/60">
                    {(report.citations?.topDomains ?? []).slice(0, 10).map((d) => (
                      <div key={d.domain} className="flex items-center justify-between px-4 py-2.5 text-sm">
                        <a href={`https://${d.domain}`} target="_blank" rel="noreferrer" className="font-medium hover:underline">
                          {d.domain}
                        </a>
                        <span className="text-xs tabular-nums text-muted-foreground">{d.citations} citations</span>
                      </div>
                    ))}
                  </div>
                </Panel>
              ) : null}
            </div>
          ) : (
            <Panel className="space-y-3 p-6 text-center">
              <SparklesIcon className="mx-auto size-5 text-muted-foreground" />
              <p className="text-sm font-medium">No AI answers yet</p>
              <p className="mx-auto max-w-md text-xs text-muted-foreground">
                Run the first check to measure how often AI assistants name your brand, what sources they cite, and where competitors show up instead.
              </p>
            </Panel>
          )}
        </>
      )}
    </div>
  )
}
