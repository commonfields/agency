import { useEffect, useState } from "react"
import { useNavigate } from "react-router"
import { ChevronRightIcon, Maximize2Icon } from "lucide-react"
import { useChrome } from "@/components/app-shell"
import { BusinessLogo } from "@/components/business-logo"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Decisions, Issues, api, type DecisionItem, type Issue } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import { useWorkspace } from "@/lib/workspace"

interface Frac {
  n: number
  d: number
  share?: number | null
}

interface AiSearchResponse {
  days?: number
  tracking?: {
    running?: boolean
    lastRunAt?: string | null
    nextRunAt?: string | null
    prompts?: Array<{ id: string }>
  }
  report?: {
    headline?: {
      visibilityScore?: number | null
      mentioned?: Frac
      averagePosition?: number | null
      answersCitingOwnSite?: Frac
      negativeMentions?: number
    }
    engines?: Array<{ engine: string; brandMentioned: Frac }>
    shareOfVoice?: Array<{
      brand: string
      isBusiness?: boolean
      officialHost?: string | null
      answers: Frac
      averagePosition?: number | null
    }>
    perQuestion?: Array<{ prompt: string; brandMentioned: Frac }>
    citations?: {
      competitorSites?: Frac
      topDomains?: Array<{ domain: string; citations: number }>
    }
    fanOut?: Array<{ query: string }>
    contentGaps?: Array<{
      prompt: string
      competitorsNamed?: string[]
      sourcesCited?: string[]
      closestOwnPage?: string | null
    }>
    trend?: Array<{ brandMentioned: number; answers: number }>
  } | null
}

interface RealtimeResponse {
  activeUsers?: number
  active?: number
  visitors?: number
  pageViews?: number
  views?: number
  countries?: Array<{ code?: string; country?: string; name?: string; users?: number; activeUsers?: number }>
  pages?: Array<{ path?: string; page?: string; users?: number; activeUsers?: number }>
}

function fracText(f?: Frac | null): string {
  if (!f || !f.d) return "—"
  if (typeof f.share === "number") return `${Math.round(f.share)}%`
  return `${f.n} of ${f.d}`
}

function countryFlag(code?: string): string {
  if (!code || code.length !== 2) return ""
  return code
    .toUpperCase()
    .split("")
    .map((c) => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65))
    .join("")
}

function CodePill({ children }: { children: string }) {
  return (
    <span className="rounded-[3.5px] bg-foreground/[0.08] px-1.5 py-0.5 font-normal text-foreground">
      {children}
    </span>
  )
}

function decisionSummary(d: DecisionItem): { key: string; label: string; title: string } {
  switch (d.type) {
    case "AGENT_PROPOSAL":
      return { key: `proposal:${d.proposal.id}`, label: "Proposal", title: d.proposal.message }
    case "GROWTH_OPPORTUNITY":
      return { key: `opportunity:${d.opportunity.id}`, label: "Opportunity", title: d.opportunity.title }
    case "WORDPRESS_CHANGE":
      return { key: `wp:${d.change.id}`, label: "WordPress", title: d.change.targetTitle || d.change.rationale || "Site update" }
    case "ACCOUNT_ACTION":
      return { key: `action:${d.action.id}`, label: d.action.kind.replace(/_/g, " ").toLowerCase(), title: d.action.rationale || d.action.kind }
  }
}

export function BusinessHomePage() {
  const { setWorkspace } = useChrome()
  useEffect(() => {
    setWorkspace(true)
    return () => setWorkspace(false)
  }, [setWorkspace])
  const { activeBusiness, businesses } = useWorkspace()
  const navigate = useNavigate()
  const businessId = activeBusiness?.id ?? null
  const brand = activeBusiness?.name ?? "This business"

  const [aiSearch, setAiSearch] = useState<AiSearchResponse | null>(null)
  const [realtime, setRealtime] = useState<RealtimeResponse | null>(null)
  const [issues, setIssues] = useState<Issue[]>([])
  const [decisions, setDecisions] = useState<DecisionItem[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!businessId) return
    let alive = true
    setLoading(true)
    void api<AiSearchResponse>(`/api/businesses/${businessId}/ai-search?days=30`)
      .then((res) => { if (alive) setAiSearch(res) })
      .catch(() => { if (alive) setAiSearch(null) })
      .finally(() => { if (alive) setLoading(false) })
    void api<RealtimeResponse>(`/api/growth/clients/${businessId}/realtime`)
      .then((res) => { if (alive) setRealtime(res) })
      .catch(() => { if (alive) setRealtime(null) })
    void Issues.list(businessId)
      .then((res) => { if (alive) setIssues(res.issues) })
      .catch(() => { if (alive) setIssues([]) })
    void Decisions.list()
      .then((res) => { if (alive) setDecisions(res.items.filter((d) => d.business.id === businessId)) })
      .catch(() => { if (alive) setDecisions([]) })
    return () => {
      alive = false
    }
  }, [businessId])

  if (!businessId) return null

  const report = aiSearch?.report ?? null
  const h = report?.headline
  const score = typeof h?.visibilityScore === "number" ? String(Math.round(h.visibilityScore)) : "—"
  const named = fracText(h?.mentioned)
  const position = typeof h?.averagePosition === "number" ? `#${h.averagePosition.toFixed(1)}` : "—"
  const cited = fracText(h?.answersCitingOwnSite)
  const days = Math.max(1, aiSearch?.days ?? 30)

  const liveActive = realtime?.activeUsers ?? realtime?.active ?? null
  const wrongCount = issues.filter((i) => i.state === "WRONG").length
  const base = `/businesses/${businessId}`

  const brands = [...(report?.shareOfVoice ?? [])]
    .filter((b) => (b.answers?.d ?? 0) > 0)
    .sort((a, b) => b.answers.n - a.answers.n)
  const topCompetitor = brands.find((b) => !b.isBusiness)
  const firstGap = report?.contentGaps?.[0]

  const competitorNews = topCompetitor
    ? `${topCompetitor.brand} showed up in ${topCompetitor.answers.n} of ${Math.max(topCompetitor.answers.d, topCompetitor.answers.n)} answers${typeof topCompetitor.averagePosition === "number" ? ` around position ${topCompetitor.averagePosition.toFixed(1)}` : ""}.`
    : "No competitor mentions are saved yet."

  const ownSite = h?.answersCitingOwnSite
  const yourNews = report
    ? `${ownSite?.d ? `The site was cited in ${ownSite.n} of ${ownSite.d} answers.` : "Citations of the site are not measured yet."} ${
        !h?.negativeMentions
          ? "None of the saved answers read as negative."
          : h.negativeMentions === 1
            ? "1 saved answer reads as negative."
            : `${h.negativeMentions} saved answers read as negative.`
      }`
    : `Nothing saved yet about how answers describe ${brand}.`

  const improvementNews = firstGap
    ? `Buyers ask "${firstGap.prompt}" and the answers name ${firstGap.competitorsNamed?.length ? firstGap.competitorsNamed.join(", ") : "other brands"} instead.`
    : wrongCount > 0
      ? `${wrongCount} saved answers still disagree with an approved fact.`
      : "No gap is waiting in the saved answers."

  const attentionItems: Array<{ tone: string; title: string; detail: string; to: string }> = []
  if (wrongCount > 0) {
    attentionItems.push({
      tone: "bg-wrong",
      title: `${wrongCount} ${wrongCount === 1 ? "AI answer gets" : "AI answers get"} a fact about ${brand} wrong.`,
      detail: "They contradict facts you approved, and buyers repeat what assistants tell them. Correcting the page the answer draws on is the quickest fix.",
      to: `${base}/issues`,
    })
  }
  if (topCompetitor && h?.mentioned && topCompetitor.answers.n > h.mentioned.n) {
    attentionItems.push({
      tone: "bg-partial",
      title: `${topCompetitor.brand} is named more often than you.`,
      detail: `It appears in ${topCompetitor.answers.n} of ${Math.max(topCompetitor.answers.d, topCompetitor.answers.n)} answers against ${h.mentioned.n} of ${h.mentioned.d} for ${brand}. The questions where it wins are the ones to write for.`,
      to: `${base}/ai-search`,
    })
  }
  if ((h?.negativeMentions ?? 0) > 0) {
    const n = h?.negativeMentions ?? 0
    attentionItems.push({
      tone: "bg-partial",
      title: `${n} ${n === 1 ? "answer reads" : "answers read"} as negative.`,
      detail: "Read what they say and which sources they lean on: a review or forum thread is often behind it.",
      to: `${base}/ai-search`,
    })
  }
  if (ownSite && ownSite.d > 0 && ownSite.n < ownSite.d * 0.25) {
    attentionItems.push({
      tone: "bg-unknown",
      title: "Answers rarely use your site.",
      detail: `It is a source in only ${ownSite.n} of ${ownSite.d} answers. Pages that state prices, features and comparisons plainly are the ones assistants quote.`,
      to: `${base}/ai-search`,
    })
  }
  if (liveActive === null) {
    attentionItems.push({
      tone: "bg-unknown",
      title: "Google Analytics is not connected.",
      detail: "Connect it to see visitors, the live map and the journey from first visit to paying.",
      to: `${base}/channels`,
    })
  }

  const nextStepPrompt = firstGap
    ? `Buyers ask "${firstGap.prompt}" and AI answers name ${firstGap.competitorsNamed?.length ? firstGap.competitorsNamed.join(", ") : "other brands"} instead of ${brand}. Look at what those answers cite and propose the page or change that would get ${brand} named there, for me to approve.`
    : null

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3 px-3 pb-3 lg:flex-row">
      {/* Left column: Inset paper panel ("Where you stand") */}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto rounded-2xl bg-foreground/[0.025] dark:bg-foreground/[0.035]">
        {loading ? (
          <div className="space-y-4 p-7 lg:px-12 lg:py-8">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-14 w-80" />
            <Skeleton className="h-24 w-full max-w-2xl" />
            <Skeleton className="h-28 w-full" />
          </div>
        ) : (
          <div className="max-w-[1000px] space-y-5 px-6 pt-6 pb-12 lg:px-12 lg:pt-8">
            <div className="flex items-center gap-2">
              <span className="size-2 rounded-full bg-foreground" />
              <span className="text-sm font-medium text-foreground">{brand}</span>
            </div>

            <h1 className="pt-1 text-[42px] font-[650] leading-[1.1] tracking-[-1.2px] text-foreground lg:text-[56px] lg:leading-[62px] lg:tracking-[-1.4px]">
              Where you stand
            </h1>

            {/* Lead takeaway */}
            <div className="space-y-2">
              <p className="text-[19px] leading-[30px] text-foreground">
                {!report ? (
                  `${brand} has not been checked in AI answers yet. The first check fills this page with where you stand and what to do next.`
                ) : !h?.mentioned?.d ? (
                  `How often AI answers name ${brand} is not measured yet.`
                ) : (
                  <>
                    <strong className="font-semibold">
                      {brand} is named in <CodePill>{named}</CodePill> of AI answers
                    </strong>{" "}
                    over the last {days} days.
                    {typeof h.averagePosition === "number" ? (
                      <>
                        {" "}
                        When named, you land around position <CodePill>{position}</CodePill>.
                      </>
                    ) : null}
                  </>
                )}
              </p>
              {aiSearch?.tracking?.running ? (
                <p className="text-xs text-muted-foreground">
                  Asking the tracked questions now. This page updates when the answers are in.
                </p>
              ) : aiSearch?.tracking?.lastRunAt ? (
                <p className="text-xs text-muted-foreground">
                  Checked {relativeTime(aiSearch.tracking.lastRunAt)}
                  {aiSearch.tracking.prompts?.length ? ` across ${aiSearch.tracking.prompts.length} questions` : ""}.
                </p>
              ) : null}
            </div>

            {/* 4-stat strip: AEO, GEO, SEO, Live */}
            <div className="grid grid-cols-2 pt-2 sm:grid-cols-4">
              <div className="py-3.5 pr-4">
                <div className="text-xs font-medium text-muted-foreground">AEO</div>
                <div className="mt-1 text-[26px] font-medium leading-8 tabular-nums text-foreground">{named}</div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">Named in AI answers</div>
              </div>
              <div className="border-l border-border px-4 py-3.5">
                <div className="text-xs font-medium text-muted-foreground">GEO</div>
                <div className="mt-1 text-[26px] font-medium leading-8 tabular-nums text-foreground">{cited}</div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">Answers citing your site</div>
              </div>
              <div className="border-l border-border px-4 py-3.5">
                <div className="text-xs font-medium text-muted-foreground">SEO</div>
                <div className="mt-1 text-[26px] font-medium leading-8 tabular-nums text-foreground">—</div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">Connect Search Console</div>
              </div>
              <div className="border-l border-border px-4 py-3.5">
                <div className="text-xs font-medium text-muted-foreground">Live</div>
                <div className="mt-1 text-[26px] font-medium leading-8 tabular-nums text-foreground">
                  {liveActive !== null ? Math.round(liveActive).toLocaleString() : "—"}
                </div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                  {liveActive !== null ? "On the site now" : "Connect Google Analytics"}
                </div>
              </div>
            </div>

            {/* Written read: In AI answers & Where answers get their facts */}
            {report ? (
              <div className="max-w-[820px] space-y-4 py-2">
                {h?.mentioned?.d ? (
                  <div className="space-y-1.5">
                    <h2 className="text-[21px] font-semibold leading-7 tracking-[-0.3px] text-foreground">In AI answers</h2>
                    <p className="text-[15.5px] leading-[27px] text-foreground/78">
                      Asked about what you sell, AI assistants name <CodePill>{brand}</CodePill> in{" "}
                      <CodePill>{`${h.mentioned.n} of ${h.mentioned.d}`}</CodePill> answers
                      {typeof h.averagePosition === "number" ? (
                        <>
                          , usually around position <CodePill>{position}</CodePill>.
                        </>
                      ) : (
                        "."
                      )}
                      {topCompetitor ? (
                        <>
                          {" "}
                          The brand named most is <CodePill>{topCompetitor.brand}</CodePill>, in{" "}
                          <CodePill>{`${topCompetitor.answers.n} of ${Math.max(topCompetitor.answers.d, topCompetitor.answers.n)}`}</CodePill>.
                        </>
                      ) : null}
                    </p>
                  </div>
                ) : null}

                {ownSite?.d ? (
                  <div className="space-y-1.5">
                    <h2 className="text-[21px] font-semibold leading-7 tracking-[-0.3px] text-foreground">
                      Where answers get their facts
                    </h2>
                    <p className="text-[15.5px] leading-[27px] text-foreground/78">
                      Your site is a source in <CodePill>{`${ownSite.n} of ${ownSite.d}`}</CodePill> answers
                      {report.citations?.competitorSites?.n ? (
                        <>
                          , while competitor sites are cited in{" "}
                          <CodePill>{`${report.citations.competitorSites.n} of ${report.citations.competitorSites.d}`}</CodePill>
                        </>
                      ) : null}
                      .
                      {report.citations?.topDomains?.length ? (
                        <>
                          {" "}
                          The answers lean most on{" "}
                          {report.citations.topDomains.slice(0, 3).map((d, idx, arr) => (
                            <span key={d.domain}>
                              {idx > 0 ? (idx + 1 === arr.length ? " and " : ", ") : ""}
                              <a
                                href={`https://${d.domain}`}
                                target="_blank"
                                rel="noreferrer"
                                className="text-foreground underline underline-offset-2"
                              >
                                {d.domain}
                              </a>
                            </span>
                          ))}
                          .
                        </>
                      ) : null}
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* On the site now */}
            <section className="space-y-2.5 pt-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[21px] font-semibold leading-7 tracking-[-0.3px] text-foreground">On the site now</h2>
                {liveActive !== null ? (
                  <button
                    type="button"
                    onClick={() => navigate(`${base}/results/realtime`)}
                    className="inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    Realtime <ChevronRightIcon className="size-3" />
                  </button>
                ) : null}
              </div>
              {liveActive === null ? (
                <div className="space-y-3">
                  <p className="max-w-[820px] text-[15.5px] leading-[27px] text-foreground/78">
                    Google Analytics is not connected, so there is no live picture yet: who is on the site, where they are and what they read. Connect it and the map fills in.
                  </p>
                  <Button variant="outline" size="sm" onClick={() => navigate(`${base}/channels`)}>
                    Connect Google Analytics
                  </Button>
                </div>
              ) : (
                <p className="max-w-[820px] text-[15.5px] leading-[27px] text-foreground/78">
                  <CodePill>{Math.round(liveActive).toLocaleString()}</CodePill>{" "}
                  {liveActive === 1 ? "person is" : "people are"} on the site right now
                  {realtime?.countries?.length ? (
                    <>
                      . Most are in{" "}
                      {realtime.countries.slice(0, 3).map((c, idx, arr) => (
                        <span key={c.name ?? c.country ?? idx}>
                          {idx > 0 ? (idx + 1 === arr.length ? " and " : ", ") : ""}
                          {countryFlag(c.code)} {c.name ?? c.country} (<CodePill>{String(Math.round(c.users ?? c.activeUsers ?? 0))}</CodePill>)
                        </span>
                      ))}
                    </>
                  ) : null}
                  .
                </p>
              )}
            </section>

            {/* Who AI answers name */}
            <section className="space-y-3 pt-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[21px] font-semibold leading-7 tracking-[-0.3px] text-foreground">Who AI answers name</h2>
                <button
                  type="button"
                  onClick={() => navigate(`${base}/ai-search`)}
                  className="inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  Report <ChevronRightIcon className="size-3" />
                </button>
              </div>
              {brands.length === 0 ? (
                <p className="max-w-[820px] text-[15.5px] leading-[27px] text-foreground/78">
                  {brand} has no checked answers yet. Once the first check runs, this shows which brands AI assistants put forward and where you rank among them.
                </p>
              ) : (
                <div className="space-y-3.5 pt-1">
                  <div className="text-xs font-medium text-muted-foreground">Share of answers that name each brand</div>
                  <div className="space-y-3.5">
                    {brands.slice(0, 5).map((b, idx) => {
                      const share = b.answers.n / Math.max(1, b.answers.d)
                      const matchedBiz = b.isBusiness
                        ? activeBusiness
                        : businesses.find((x) => x.name.toLowerCase() === b.brand.toLowerCase())
                      return (
                        <div key={b.brand} className="space-y-1.5">
                          <div className="flex items-center gap-2.5">
                            <BusinessLogo
                              name={b.brand}
                              websiteUrl={matchedBiz?.websiteUrl}
                              iconUrl={matchedBiz?.iconUrl}
                              domain={b.officialHost}
                              size={26}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-sm font-medium text-foreground">
                                {b.isBusiness ? `${b.brand} (you)` : b.brand}
                              </div>
                              <div className="truncate text-[11px] text-muted-foreground">
                                {b.answers.n} of {b.answers.d} answers
                                {typeof b.averagePosition === "number" ? `, around #${b.averagePosition.toFixed(1)}` : ""}
                              </div>
                            </div>
                            <span className="text-[15px] font-medium tabular-nums text-foreground">
                              {Math.round(share * 100)}%
                            </span>
                          </div>
                          <div className="h-1 w-full overflow-hidden rounded-full bg-foreground/[0.06]">
                            <div
                              className="h-full rounded-full transition-all"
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
                </div>
              )}
            </section>

            {/* The journey (Desktop SVG smooth narrowing funnel) */}
            <section className="space-y-2.5 pt-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[21px] font-semibold leading-7 tracking-[-0.3px] text-foreground">The journey</h2>
                <button
                  type="button"
                  onClick={() => navigate(`${base}/results/funnel`)}
                  className="inline-flex h-6.5 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  Funnel <ChevronRightIcon className="size-3" />
                </button>
              </div>
              <p className="max-w-[820px] text-[15.5px] leading-[27px] text-foreground/78">
                Search Console shows who sees and clicks, a goal counts what they do, and Stripe counts who pays. Open Funnel to see the full conversion path.
              </p>
            </section>

            {/* Pay attention to */}
            <section className="space-y-2.5 pt-2">
              <h2 className="text-[21px] font-semibold leading-7 tracking-[-0.3px] text-foreground">Pay attention to</h2>
              <p className="max-w-[820px] text-[15.5px] leading-[27px] text-foreground/78">
                {attentionItems.length === 0
                  ? "Nothing needs you right now. The answers, the site and search are all where they should be."
                  : `${attentionItems.length} ${attentionItems.length === 1 ? "thing" : "things"} the numbers point at, the most pressing first. Each opens where it is fixed.`}
              </p>
              {attentionItems.length > 0 ? (
                <div className="space-y-1 pt-1">
                  {attentionItems.map((item) => (
                    <button
                      key={item.title}
                      type="button"
                      onClick={() => navigate(item.to)}
                      className="-mx-3 flex w-[calc(100%+1.5rem)] max-w-[860px] items-start gap-3 rounded-[10px] px-3 py-2.5 text-left transition-colors hover:bg-foreground/[0.04]"
                    >
                      <span className={`mt-2.5 size-2 shrink-0 rounded-full ${item.tone}`} />
                      <span className="min-w-0 flex-1 text-[15.5px] leading-[27px] text-foreground/78">
                        <strong className="font-semibold text-foreground">{item.title}</strong> {item.detail}
                      </span>
                      <ChevronRightIcon className="mt-2 size-3.5 shrink-0 text-muted-foreground" />
                    </button>
                  ))}
                </div>
              ) : null}
            </section>

            {/* Your next step */}
            {firstGap && nextStepPrompt ? (
              <div className="space-y-2 rounded-[14px] border border-border bg-card px-6 py-5.5 shadow-(--card-shadow)">
                <div className="flex items-center gap-2">
                  <span className="size-2 rounded-full bg-(--chart-primary)" />
                  <span className="text-xs font-medium text-muted-foreground">Your next step</span>
                </div>
                <h3 className="text-[22px] font-semibold leading-[30px] tracking-[-0.3px] text-foreground">
                  Get into the answers you&apos;re missing
                </h3>
                <p className="text-sm leading-[22px] text-muted-foreground">
                  Buyers ask &ldquo;{firstGap.prompt}&rdquo; and the answers name{" "}
                  <strong className="font-semibold text-foreground">
                    {firstGap.competitorsNamed?.length ? firstGap.competitorsNamed.join(", ") : "other brands"}
                  </strong>
                  , not {brand}.
                  {firstGap.closestOwnPage
                    ? ` Your closest page is ${firstGap.closestOwnPage}, and the answers do not use it yet.`
                    : " No page on your site answers it yet."}
                </p>
                <div className="pt-2">
                  <Button
                    size="sm"
                    onClick={() => navigate(`${base}/agent?prompt=${encodeURIComponent(nextStepPrompt)}`)}
                  >
                    Ask the agent to do this
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Right column: Score card, 3 report cards, and Inbox */}
      <aside className="flex w-full shrink-0 flex-col px-1 pt-1 lg:w-[440px] lg:min-h-0">
        <div className="space-y-2.5">
          {/* Visibility score card */}
          <div className="rounded-[14px] border border-border bg-card px-4.5 pt-4 pb-4.5 shadow-(--card-shadow)">
            <div className="flex items-center gap-2.5">
              <span
                aria-hidden
                className="size-[26px] shrink-0 rounded-full"
                style={{
                  background: "linear-gradient(45deg, #b85b72 0%, #7d5bbf 50%, #4f6fe0 100%)",
                }}
              />
              <span className="min-w-0 flex-1 text-sm font-medium text-foreground">Visibility score</span>
              <span className="text-[32px] font-semibold leading-9 tracking-[-0.6px] tabular-nums text-supported">
                {score}
              </span>
            </div>
            <div className="mt-4 border-t border-border pt-4">
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <div className="text-[22px] font-medium leading-7 tabular-nums text-foreground">{named}</div>
                  <div className="text-xs text-muted-foreground">Named</div>
                </div>
                <div>
                  <div className="text-[22px] font-medium leading-7 tabular-nums text-foreground">{position}</div>
                  <div className="text-xs text-muted-foreground">Position</div>
                </div>
                <div>
                  <div className="text-[22px] font-medium leading-7 tabular-nums text-foreground">{cited}</div>
                  <div className="text-xs text-muted-foreground">Cited</div>
                </div>
              </div>
            </div>
          </div>

          <div className="h-1.5" />

          {/* 3 Report cards */}
          <button
            type="button"
            onClick={() => navigate(`${base}/ai-search`)}
            className="flex w-full flex-col gap-1.5 rounded-xl border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-accent/50"
          >
            <div className="flex w-full items-center gap-2.5">
              <span className="size-1.5 shrink-0 rounded-full bg-[#4f6fe0]" />
              <span className="min-w-0 flex-1 text-sm font-medium text-foreground">Competitor news</span>
              <Maximize2Icon className="size-3.5 text-muted-foreground" />
            </div>
            <p className="pl-4 text-xs leading-[18px] text-muted-foreground">{competitorNews}</p>
          </button>

          <button
            type="button"
            onClick={() => navigate(`${base}/ai-search`)}
            className="flex w-full flex-col gap-1.5 rounded-xl border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-accent/50"
          >
            <div className="flex w-full items-center gap-2.5">
              <span className="size-1.5 shrink-0 rounded-full bg-[#b85b72]" />
              <span className="min-w-0 flex-1 text-sm font-medium text-foreground">Your news</span>
              <Maximize2Icon className="size-3.5 text-muted-foreground" />
            </div>
            <p className="pl-4 text-xs leading-[18px] text-muted-foreground">{yourNews}</p>
          </button>

          <button
            type="button"
            onClick={() => navigate(`${base}/issues`)}
            className="flex w-full flex-col gap-1.5 rounded-xl border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-accent/50"
          >
            <div className="flex w-full items-center gap-2.5">
              <span className="size-1.5 shrink-0 rounded-full bg-[#b7832f]" />
              <span className="min-w-0 flex-1 text-sm font-medium text-foreground">Improvement</span>
              <Maximize2Icon className="size-3.5 text-muted-foreground" />
            </div>
            <p className="pl-4 text-xs leading-[18px] text-muted-foreground">{improvementNews}</p>
          </button>
        </div>

        {/* Home Inbox */}
        <div className="flex min-h-0 flex-1 flex-col gap-2 pt-7">
          <div className="flex h-7 items-center justify-between">
            <h2 className="text-base font-semibold text-foreground">Inbox</h2>
            <span className="text-xs text-muted-foreground">
              {decisions.length === 0
                ? "Nothing waiting"
                : decisions.length === 1
                  ? "1 waiting"
                  : `${decisions.length} waiting`}
            </span>
          </div>
          {decisions.length === 0 ? (
            <p className="text-xs leading-[18px] text-muted-foreground">
              Nothing is waiting on you. Work the agent prepares for your approval shows up here.
            </p>
          ) : (
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
              {decisions.map((d) => {
                const item = decisionSummary(d)
                return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => navigate(`${base}/inbox`)}
                  className="flex w-full flex-col gap-1 rounded-xl border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-accent/50"
                >
                  <div className="flex w-full items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="truncate">{item.label}</span>
                    <span className="shrink-0">{d.createdAt ? relativeTime(d.createdAt) : ""}</span>
                  </div>
                  <div className="line-clamp-2 text-sm font-medium text-foreground">{item.title}</div>
                </button>
                )
              })}
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
