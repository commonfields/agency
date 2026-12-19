import { useEffect, useState } from "react"
import { useNavigate, useParams } from "react-router"
import { CheckIcon, ChevronRightIcon, LinkIcon, Maximize2Icon, SearchIcon, TargetIcon } from "lucide-react"
import { useChrome } from "@/components/app-shell"
import { BusinessLogo } from "@/components/business-logo"
import { ProviderLogo } from "@/components/provider-logo"
import { Button } from "@/components/ui/button"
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

interface RealtimePayload {
  activeUsers?: number
  active?: number
  visitors?: number
  pageViews?: number
  views?: number
  countries?: Array<{ code?: string; country?: string; name?: string; users?: number; activeUsers?: number }>
  pages?: Array<{ path?: string; page?: string; title?: string; users?: number; activeUsers?: number }>
}

interface RealtimeResponse extends RealtimePayload {
  realtime?: RealtimePayload | null
}

interface SearchConsoleResponse {
  connected?: boolean
  summary?: {
    clicks?: number
    impressions?: number
    clicksDelta?: number | null
    impressionsDelta?: number | null
  }
  reports?: Array<{
    metrics?: Array<{ label: string; value: string; delta?: number | null }>
  }>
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

function CodePill({ children, icon }: { children: string; icon?: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-[3.5px] bg-foreground/[0.08] px-1.5 py-0.5 align-baseline font-normal text-foreground">
      {icon}
      <span>{children}</span>
    </span>
  )
}

function DeltaChip({ delta }: { delta: number }) {
  const up = delta >= 0
  return (
    <span
      className={
        up
          ? "inline-flex items-center rounded-full bg-supported-soft px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-supported"
          : "inline-flex items-center rounded-full bg-wrong-soft px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-wrong"
      }
    >
      {up ? "+" : ""}
      {Math.round(delta * 100)}%
    </span>
  )
}

function decisionSummary(d: DecisionItem): { key: string; label: string; title: string } {
  switch (d.type) {
    case "AGENT_PROPOSAL":
      return { key: `proposal:${d.proposal?.id ?? d.createdAt}`, label: "Proposal", title: d.proposal?.message || "Agent proposal" }
    case "GROWTH_OPPORTUNITY":
      return { key: `opportunity:${d.opportunity?.id ?? d.createdAt}`, label: "Opportunity", title: d.opportunity?.title || "Growth opportunity" }
    case "WORDPRESS_CHANGE":
      return { key: `wp:${d.change?.id ?? d.createdAt}`, label: "WordPress", title: d.change?.targetTitle || d.change?.rationale || "Site update" }
    case "ACCOUNT_ACTION":
      return { key: `action:${d.action?.id ?? d.createdAt}`, label: (d.action?.kind ?? "action").replace(/_/g, " ").toLowerCase(), title: d.action?.rationale || d.action?.kind || "Account action" }
    default: {
      const anyD = d as { type?: string; createdAt?: string }
      return { key: `decision:${anyD.type ?? "unknown"}:${anyD.createdAt ?? Math.random()}`, label: "Decision", title: "Pending approval" }
    }
  }
}

/** Smooth 3-layer narrowing funnel band matching `apps/desktop/src/ui/agent.rs:home_journey`. */
function JourneyFunnel({
  steps,
}: {
  steps: ReadonlyArray<{ name: string; value: number; delta?: number | null; source: string }>
}) {
  const W = 1000
  const H = 200
  const mid = H / 2
  const n = steps.length
  const top = Math.max(1, steps[0]?.value ?? 1)
  const halves = steps.map((st) => Math.max(1.5, Math.min(0.44 * H, 0.44 * H * Math.sqrt(Math.max(0, st.value) / top))))
  const colW = W / n

  const halfAt = (x: number) => {
    const c = Math.min(n - 1, Math.floor(x / colW))
    const local = x - c * colW
    let from = halves[c]!
    let to = halves[c]!
    let p = 0
    if (local > 0.62 * colW && c + 1 < n) {
      from = halves[c]!
      to = halves[c + 1]!
      p = (local - 0.62 * colW) / (0.76 * colW)
    } else if (local < 0.38 * colW && c > 0) {
      from = halves[c - 1]!
      to = halves[c]!
      p = (local + 0.38 * colW) / (0.76 * colW)
    }
    const clamped = Math.max(0, Math.min(1, p))
    const eased = clamped * clamped * (3 - 2 * clamped)
    return from + (to - from) * eased
  }

  const bandPath = (pad: number) => {
    const upper: string[] = []
    const lower: string[] = []
    for (let k = 0; k <= 120; k++) {
      const x = (k / 120) * W
      const h = halfAt(x) + pad
      const y1 = Math.max(0, Math.min(H, mid - h))
      const y2 = Math.max(0, Math.min(H, mid + h))
      upper.push(`${k === 0 ? "M" : "L"}${x.toFixed(1)},${y1.toFixed(1)}`)
      lower.unshift(`L${x.toFixed(1)},${y2.toFixed(1)}`)
    }
    return `${upper.join(" ")} ${lower.join(" ")} Z`
  }

  const iconOf = (k: number) => {
    if (k === 0) return <SearchIcon className="size-4 text-(--chart-primary)" />
    if (k === 1) return <LinkIcon className="size-4 text-(--chart-primary)" />
    if (k === n - 1) return <CheckIcon className="size-4 text-(--chart-primary)" />
    return <TargetIcon className="size-4 text-(--chart-primary)" />
  }

  return (
    <div className="mt-2 rounded-[14px] border border-border bg-card px-5 py-4.5">
      <div className="grid" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
        {steps.map((st, k) => (
          <div
            key={st.name}
            className={k > 0 ? "flex flex-col items-center gap-1.5 border-l border-border pt-1 pb-3.5" : "flex flex-col items-center gap-1.5 pt-1 pb-3.5"}
          >
            {iconOf(k)}
            <span className="truncate text-[10.5px] font-semibold tracking-[0.6px] uppercase text-foreground">{st.name}</span>
          </div>
        ))}
      </div>

      <div className="relative h-[200px] w-full">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="size-full" aria-hidden>
          <path d={bandPath(26)} fill="var(--chart-primary)" fillOpacity="0.06" />
          <path d={bandPath(13)} fill="var(--chart-primary)" fillOpacity="0.12" />
          <path d={bandPath(0)} fill="var(--chart-primary)" fillOpacity="0.82" />
        </svg>
        <div
          className="pointer-events-none absolute inset-0 grid"
          style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
        >
          {steps.map((st, k) => {
            const share = (st.value / top) * 100
            const shareText = share >= 10 ? `${Math.round(share)}%` : share >= 1 ? `${share.toFixed(1)}%` : `${share.toFixed(2)}%`
            const onBand = halves[k]! > 16
            return (
              <div
                key={st.name}
                className={k > 0 ? "flex items-center justify-center border-l border-border" : "flex items-center justify-center"}
              >
                <span
                  className={onBand ? "text-[22px] font-medium tabular-nums text-white" : "text-[22px] font-medium tabular-nums text-foreground"}
                  style={onBand ? undefined : { transform: `translateY(-${halves[k]! + 26}px)` }}
                >
                  {shareText}
                </span>
              </div>
            )
          })}
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
        {steps.map((st, k) => (
          <div
            key={st.name}
            className={k > 0 ? "flex flex-col items-center gap-1 border-l border-border pt-3.5" : "flex flex-col items-center gap-1 pt-3.5"}
          >
            <div className="flex items-center gap-1.5">
              <span className="text-[13px] font-medium tabular-nums text-foreground">{Math.round(st.value).toLocaleString()}</span>
              {typeof st.delta === "number" ? <DeltaChip delta={st.delta} /> : null}
            </div>
            <span className="text-[11px] text-muted-foreground">{st.source}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Compact dot-matrix world map showing active visitor regions. */
const REGION_DOTS: Record<string, [number, number]> = {
  US: [215, 95], CA: [210, 62], GB: [480, 72], DE: [512, 78], FR: [490, 86],
  NL: [500, 74], ES: [472, 102], IT: [518, 98], SE: [528, 52], IN: [688, 128],
  SG: [755, 162], ID: [785, 178], JP: [840, 102], AU: [825, 208], BR: [322, 185],
}

function WorldTerrainMap({ countries }: { countries: ReadonlyArray<{ code?: string; name?: string; users?: number; activeUsers?: number }> }) {
  return (
    <div className="mt-2 rounded-[14px] border border-border bg-card p-3">
      <svg viewBox="0 0 1000 260" className="h-[220px] w-full" aria-label="Live visitors world map">
        {/* Subtle continental silhouettes */}
        <g fill="currentColor" className="text-foreground/[0.08]">
          <ellipse cx="220" cy="95" rx="95" ry="48" />
          <ellipse cx="320" cy="185" rx="45" ry="52" />
          <ellipse cx="515" cy="82" rx="68" ry="34" />
          <ellipse cx="530" cy="165" rx="52" ry="54" />
          <ellipse cx="705" cy="108" rx="110" ry="52" />
          <ellipse cx="835" cy="205" rx="48" ry="28" />
        </g>
        {countries.slice(0, 8).map((c, idx) => {
          const code = (c.code ?? "").toUpperCase()
          const [cx, cy] = REGION_DOTS[code] ?? [500 + ((idx * 73) % 240) - 120, 105 + ((idx * 31) % 60) - 30]
          const users = c.users ?? c.activeUsers ?? 1
          const r = Math.min(14, Math.max(5, 4 + Math.sqrt(users) * 2))
          return (
            <g key={`${code}-${idx}`}>
              <circle cx={cx} cy={cy} r={r * 2} fill="var(--chart-primary)" fillOpacity="0.18" />
              <circle cx={cx} cy={cy} r={r} fill="var(--chart-primary)" fillOpacity="0.88" />
            </g>
          )
        })}
      </svg>
    </div>
  )
}

export function BusinessHomePage() {
  const { setWorkspace } = useChrome()
  useEffect(() => {
    setWorkspace(true)
    return () => setWorkspace(false)
  }, [setWorkspace])

  const { activeBusiness, businesses } = useWorkspace()
  const { id: paramId } = useParams()
  const navigate = useNavigate()
  const businessId = paramId ?? activeBusiness?.id ?? null
  const brand = activeBusiness?.name ?? "This business"

  const [aiSearch, setAiSearch] = useState<AiSearchResponse | null>(null)
  const [realtime, setRealtime] = useState<RealtimeResponse | null>(null)
  const [searchConsole, setSearchConsole] = useState<SearchConsoleResponse | null>(null)
  const [issues, setIssues] = useState<Issue[]>([])
  const [decisions, setDecisions] = useState<DecisionItem[]>([])

  useEffect(() => {
    if (!businessId) return
    let alive = true
    void api<AiSearchResponse>(`/api/businesses/${businessId}/ai-search?days=30`)
      .then((res) => { if (alive) setAiSearch(res) })
      .catch(() => { if (alive) setAiSearch(null) })
    void api<RealtimeResponse>(`/api/growth/clients/${businessId}/realtime`)
      .then((res) => { if (alive) setRealtime(res) })
      .catch(() => { if (alive) setRealtime(null) })
    void api<SearchConsoleResponse>(`/api/businesses/${businessId}/search-console?days=30`)
      .then((res) => { if (alive) setSearchConsole(res) })
      .catch(() => { if (alive) setSearchConsole(null) })
    void Issues.list(businessId)
      .then((res) => { if (alive) setIssues(Array.isArray(res?.issues) ? res.issues : []) })
      .catch(() => { if (alive) setIssues([]) })
    void Decisions.list()
      .then((res) => { if (alive) setDecisions(Array.isArray(res?.items) ? res.items.filter((d) => d?.business?.id === businessId) : []) })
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

  const scClicks = searchConsole?.summary?.clicks ?? null
  const scImpressions = searchConsole?.summary?.impressions ?? null
  const scClicksDelta = searchConsole?.summary?.clicksDelta ?? null
  const scImpressionsDelta = searchConsole?.summary?.impressionsDelta ?? null

  const rt = realtime?.realtime ?? realtime
  const liveActive = rt?.activeUsers ?? rt?.active ?? null
  const rtCountries = Array.isArray(rt?.countries) ? rt.countries : []
  const wrongCount = issues.filter((i) => i.state === "WRONG").length
  const base = `/businesses/${businessId}`

  const brands = [...(Array.isArray(report?.shareOfVoice) ? report.shareOfVoice : [])]
    .filter((b) => typeof b?.brand === "string" && (b.answers?.d ?? 0) > 0)
    .sort((a, b) => (b.answers?.n ?? 0) - (a.answers?.n ?? 0))
  const topCompetitor = brands.find((b) => !b.isBusiness)
  const firstGap = report?.contentGaps?.[0]

  const journeySteps: Array<{ name: string; value: number; delta?: number | null; source: string }> = []
  if (typeof scImpressions === "number" && scImpressions > 0) {
    journeySteps.push({ name: "Saw you in Google", value: scImpressions, delta: scImpressionsDelta, source: "Search Console" })
  }
  if (typeof scClicks === "number" && scClicks > 0) {
    journeySteps.push({ name: "Clicked through", value: scClicks, delta: scClicksDelta, source: "Search Console" })
  }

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
  if (scClicks === null) {
    attentionItems.push({
      tone: "bg-unknown",
      title: "Search Console is not connected.",
      detail: "Without it there is no SEO picture: the searches you show up for, the clicks and the pages behind them.",
      to: `${base}/channels`,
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
                <div className="mt-1 flex items-center gap-2">
                  <span className="text-[26px] font-medium leading-8 tabular-nums text-foreground">
                    {scClicks !== null ? Math.round(scClicks).toLocaleString() : "—"}
                  </span>
                  {typeof scClicksDelta === "number" ? <DeltaChip delta={scClicksDelta} /> : null}
                </div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                  {scClicks !== null ? "Clicks from Google" : "Connect Search Console"}
                </div>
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

            {/* Written read: In AI answers, Where answers get their facts, In Google search */}
            {report || scImpressions !== null ? (
              <div className="max-w-[820px] space-y-4 py-2">
                {h?.mentioned?.d ? (
                  <div className="space-y-1.5">
                    <h2 className="text-[21px] font-semibold leading-7 tracking-[-0.3px] text-foreground">In AI answers</h2>
                    <p className="text-[15.5px] leading-[27px] text-foreground/78">
                      Asked about what you sell, AI assistants name{" "}
                      <CodePill
                        icon={
                          <BusinessLogo
                            name={brand}
                            websiteUrl={activeBusiness?.websiteUrl}
                            iconUrl={activeBusiness?.iconUrl}
                            size={14}
                          />
                        }
                      >
                        {brand}
                      </CodePill>{" "}
                      in <CodePill>{`${h.mentioned.n} of ${h.mentioned.d}`}</CodePill> answers
                      {typeof h.averagePosition === "number" ? (
                        <>
                          , usually around position <CodePill>{position}</CodePill>.
                        </>
                      ) : (
                        "."
                      )}
                      {(report?.engines ?? []).filter((e) => typeof e?.engine === "string" && (e?.brandMentioned?.d ?? 0) > 0).length > 1 ? (
                        <>
                          {" "}
                          By assistant:{" "}
                          {(report?.engines ?? [])
                            .filter((e) => typeof e?.engine === "string" && (e?.brandMentioned?.d ?? 0) > 0)
                            .slice(0, 3)
                            .map((e, idx) => (
                              <span key={e.engine}>
                                {idx > 0 ? ", " : ""}
                                <CodePill icon={<ProviderLogo bare provider={e.engine.split(" ")[0] ?? e.engine} className="size-3.5" />}>
                                  {e.engine}
                                </CodePill>{" "}
                                in {e.brandMentioned.n} of {e.brandMentioned.d}
                              </span>
                            ))}
                          .
                        </>
                      ) : null}
                      {topCompetitor ? (
                        <>
                          {" "}
                          The brand named most is{" "}
                          <CodePill
                            icon={<BusinessLogo name={topCompetitor.brand} domain={topCompetitor.officialHost} size={14} />}
                          >
                            {topCompetitor.brand}
                          </CodePill>
                          , in{" "}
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
                      {report?.citations?.competitorSites?.n ? (
                        <>
                          , while competitor sites are cited in{" "}
                          <CodePill>{`${report.citations.competitorSites.n} of ${report.citations.competitorSites.d}`}</CodePill>
                        </>
                      ) : null}
                      .
                      {report?.citations?.topDomains?.length ? (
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

                {typeof scImpressions === "number" ? (
                  <div className="space-y-1.5">
                    <h2 className="text-[21px] font-semibold leading-7 tracking-[-0.3px] text-foreground">In Google search</h2>
                    <p className="text-[15.5px] leading-[27px] text-foreground/78">
                      In <CodePill>Google</CodePill>, {brand} was seen{" "}
                      <CodePill>{Math.round(scImpressions).toLocaleString()}</CodePill> times
                      {typeof scClicks === "number" ? (
                        <>
                          {" "}
                          and clicked <CodePill>{Math.round(scClicks).toLocaleString()}</CodePill> times
                          {typeof scClicksDelta === "number"
                            ? ` (${scClicksDelta >= 0 ? "up" : "down"} ${Math.round(Math.abs(scClicksDelta) * 100)}% on the period before)`
                            : ""}
                        </>
                      ) : null}
                      .
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* On the site now + World terrain map */}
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
                <>
                  <p className="max-w-[820px] text-[15.5px] leading-[27px] text-foreground/78">
                    <CodePill>{Math.round(liveActive).toLocaleString()}</CodePill>{" "}
                    {liveActive === 1 ? "person is" : "people are"} on the site right now
                    {rtCountries.length ? (
                      <>
                        . Most are in{" "}
                        {rtCountries.slice(0, 3).map((c, idx, arr) => (
                          <span key={c.name ?? c.country ?? idx}>
                            {idx > 0 ? (idx + 1 === arr.length ? " and " : ", ") : ""}
                            {countryFlag(c.code)} {c.name ?? c.country} (<CodePill>{String(Math.round(c.users ?? c.activeUsers ?? 0))}</CodePill>)
                          </span>
                        ))}
                      </>
                    ) : null}
                    .
                  </p>
                  <WorldTerrainMap countries={rtCountries} />
                </>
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
              {journeySteps.length >= 2 ? (
                <JourneyFunnel steps={journeySteps} />
              ) : (
                <p className="max-w-[820px] text-[15.5px] leading-[27px] text-foreground/78">
                  There are not enough sources connected to follow people from seeing you to paying. Search Console shows who sees and clicks, a goal counts what they do, and Stripe counts who pays.
                </p>
              )}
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
