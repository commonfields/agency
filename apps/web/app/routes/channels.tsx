// Channels: the accounts the agent works through, grouped by what it does
// with them. Each row says what the agent gets from the account and has one
// button. Google and Meta sign in straight away; Stripe and WordPress open a
// short form in the row. Extra data sources and access settings live on their
// own tab so the accounts stay readable.
import { useState, type ReactNode } from "react"
import { Link, useLocation, useParams, useSearchParams } from "react-router"
import { LoaderCircleIcon, RefreshCwIcon } from "lucide-react"
import { AD_PROVIDER_NAME, type ChannelProvider } from "@openrecord/contracts"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader } from "@/components/page"
import { useAskAgent } from "@/components/workspace-agent"
import { ChannelMark } from "@/components/channel-mark"
import { SearchConsoleSetup } from "@/components/search-console"
import { AdAccountsSetup } from "@/components/ad-accounts"
import { RevenueSetup } from "@/components/revenue"
import { WordPressSetup } from "@/components/wordpress"
import { AiAnswerTracking } from "@/components/ai-answer-tracking"
import { AiTrafficUpload } from "@/components/ai-traffic"
import { ResearchConnections } from "@/components/research-connections"
import { AgentAccess, LiveTrafficFeed, ToolServers } from "@/components/agent-access"
import { ADS_CALLBACK_COPY, Ads, adsError } from "@/lib/ads"
import { Revenue } from "@/lib/revenue"
import { SearchConsole, searchConsoleError, siteLabel } from "@/lib/search-console"
import { WordPress } from "@/lib/wordpress-api"
import { Channels } from "@/lib/setup"
import { useApi } from "@/lib/use-api"
import { useWorkspace } from "@/lib/workspace"
import { cn } from "@/lib/utils"
import { PluginsPanel } from "@/components/plugins-panel"

type State = "connected" | "choose" | "reconnect" | "available" | "unavailable"
type Group = "measure" | "ads" | "website"
const TOOL_ANCHORS = ["ai-answer-tracking", "ai-traffic", "ai-traffic-feed", "tool-servers", "plugins", "agent-access"]

export function ChannelsPage() {
  const { id = "" } = useParams()
  const { activeBusiness } = useWorkspace()
  const name = activeBusiness?.name ?? "this business"
  const [params] = useSearchParams()
  const { hash } = useLocation()
  const sc = useApi(`channels-sc:${id}`, () => SearchConsole.status(id))
  const ads = useApi(`channels-ads:${id}`, () => Ads.status(id))
  const revenue = useApi(`channels-revenue:${id}`, () => Revenue.status(id))
  const wordpress = useApi(`channels-wp:${id}`, () => WordPress.status(id))
  const inventory = useApi(`channels:${id}`, () => Channels.get(id))
  // Coming back from Google or Meta lands here with the row to finish open.
  const [open, setOpen] = useState<string | null>(() => params.get("google") || hash === "#search-console" ? "google" : hash && hash !== "#ads" ? hash.slice(1) : null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ row: string; text: string } | null>(null)
  const toggle = (row: string) => setOpen(o => (o === row ? null : row))
  // Links to a tool section (#plugins, #agent-access, ...) open its tab.
  const [tab, setTab] = useState(() => params.get("tab") === "tools" || TOOL_ANCHORS.includes(hash.slice(1)) ? "tools" : "accounts")
  const ask = useAskAgent(id)
  const adsCallback = params.get("ads") ? ADS_CALLBACK_COPY[params.get("ads") ?? ""] : null

  const signIn = async (row: string, start: () => Promise<{ authorizationUrl: string }>, describe: (e: unknown) => string) => {
    setBusy(row); setError(null)
    try { window.location.assign((await start()).authorizationUrl) } catch (e) { setError({ row, text: describe(e) }); setBusy(null) }
  }

  const statuses = [sc, ads, revenue, wordpress]
  const loading = statuses.some(status => status.loading && !status.data)
  const rows: AccountRow[] = []
  const failed: Array<{ key: string; group: Group; title: string; retry: () => void }> = []

  // Google Search and Analytics share one Google sign-in.
  if (sc.data) {
    const s = sc.data
    const readable = s?.connections.filter(c => c.status === "ACTIVE" && c.searchConsole) ?? []
    const upgradable = s?.connections.find(c => c.status === "ACTIVE" && !c.searchConsole) ?? s?.connections.find(c => c.status === "REAUTHORIZATION_REQUIRED")
    const state: State = !s?.configured ? "unavailable" : s.binding ? "connected" : readable.length ? "choose" : upgradable ? "reconnect" : "available"
    rows.push({ key: "google", group: "measure", mark: "search-console", title: "Google Search Console", purpose: "See which Google searches bring people to your site.",
      identity: s?.binding ? siteLabel(s.binding.siteUrl) : upgradable?.googleEmail ?? null, state,
      connect: () => void signIn("google", () => SearchConsole.connect(id, upgradable?.id ?? null), searchConsoleError),
      setup: <><SearchConsoleSetup businessId={id} bare onChange={() => { void sc.reload(); void inventory.reload() }} /><MeasurementNote inventory={inventory.data?.inventory ?? null} /></> })
  } else if (sc.error) failed.push({ key: "google", group: "measure", title: "Google Search Console", retry: () => void sc.reload() })

  // Google Business Profile, Google Ads and Meta share the ads sign-in flow.
  if (ads.data) {
    const a = ads.data
    const PURPOSE: Record<ChannelProvider, string> = {
      google_business: "Calls, directions, searches and reviews from your Google listing.",
      google_ads: "What your Search, YouTube and Display ads cost and bring in.",
      meta: "What your Facebook and Instagram ads cost and bring in.",
      linkedin: "Approved posts on your company page or profile, and how page posts do.",
    }
    for (const provider of ["google_business", "google_ads", "meta"] as const) {
      const platform = a.providers[provider]
      const bound = a.bindings.filter(b => b.provider === provider)
      const signIns = a.connections.filter(c => c.provider === provider)
      const active = signIns.filter(c => c.status === "ACTIVE")
      const expired = signIns.filter(c => c.status === "REAUTHORIZATION_REQUIRED")
      const state: State = !platform.configured ? "unavailable" : bound.length ? "connected" : active.length ? "choose" : expired.length ? "reconnect" : "available"
      rows.push({ key: provider, group: "ads", mark: provider, title: AD_PROVIDER_NAME[provider], purpose: PURPOSE[provider],
        identity: bound.length ? bound.map(b => b.name).join(", ") : null, state,
        connect: () => void signIn(provider, () => Ads.connect(id, provider), adsError),
        setup: <AdAccountsSetup businessId={id} only={provider} bare onChange={() => void ads.reload()} /> })
    }
  } else if (ads.error) failed.push({ key: "ads", group: "ads", title: "Ads and Google listings", retry: () => void ads.reload() })

  // Pasted keys: the row opens the short form instead of leaving the app.
  if (revenue.data) {
    const { configured, connection } = revenue.data
    const state: State = !configured ? "unavailable" : connection?.status === "ACTIVE" ? "connected" : connection?.status === "REVOKED" ? "reconnect" : "available"
    rows.push({ key: "revenue", group: "measure", mark: "stripe", title: "Stripe", purpose: "Revenue and new customers, so results are counted in money.",
      identity: connection?.status === "ACTIVE" ? connection.displayName : null, state, connect: () => toggle("revenue"),
      setup: <RevenueSetup businessId={id} bare onChange={() => void revenue.reload()} /> })
  } else if (revenue.error) failed.push({ key: "revenue", group: "measure", title: "Stripe", retry: () => void revenue.reload() })
  if (wordpress.data) {
    const { configured, connection } = wordpress.data
    const state: State = !configured ? "unavailable" : connection?.status === "ACTIVE" ? "connected" : connection?.status === "REVOKED" ? "reconnect" : "available"
    rows.push({ key: "wordpress", group: "website", mark: "wordpress", title: "WordPress", purpose: "Improve pages and publish posts, with your approval for each change.",
      identity: connection?.status === "ACTIVE" ? connection.siteName || connection.siteUrl : null, state, connect: () => toggle("wordpress"),
      setup: <WordPressSetup businessId={id} bare onChange={() => void wordpress.reload()} /> })
  } else if (wordpress.error) failed.push({ key: "wordpress", group: "website", title: "WordPress", retry: () => void wordpress.reload() })

  const profiles = inventory.data?.inventory.channels.filter(c => c.key.startsWith("profile:")) ?? []
  const off = rows.filter(r => r.state === "unavailable")
  const needs = rows.filter(r => r.state === "reconnect" || r.state === "choose")
  const toolsOpen = tab === "tools"

  return (
    <div className="rise-in flex w-full flex-col gap-5 pb-[72px]">
      <div className="flex w-full items-start gap-4">
        <div className="min-w-0 flex-1">
          <PageHeader title="Channels" description={`The accounts your agent works through for ${name}. It reads results from them and changes nothing until you approve it.`} />
        </div>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => statuses.forEach(st => void st.reload())}>
          {loading ? <LoaderCircleIcon className="animate-spin" /> : <RefreshCwIcon />}{loading ? "Checking…" : "Check again"}
        </Button>
      </div>
      {adsCallback ? <p role="status" className={cn("text-sm", adsCallback.ok ? "text-muted-foreground" : "text-wrong")}>{adsCallback.text}</p> : null}

      {loading && !rows.length ? (
        <div className="flex flex-col gap-3"><p className="text-xs text-muted-foreground">Checking your accounts.</p><Skeleton className="h-16 rounded-lg" /><Skeleton className="h-16 rounded-lg" /><Skeleton className="h-16 rounded-lg" /></div>
      ) : (
        <>
          {/* 1. What the agent can do right now: a figure per job, ruled like Home's strip. */}
          <div className="flex w-full flex-wrap">
            {JOBS.map((j, i) => <Job key={j.key} job={j} rows={rows.filter(r => r.group === j.key)} first={i === 0} />)}
          </div>

          {/* 2. What needs a person. */}
          {needs.length || failed.length ? (
            <div className="flex w-full flex-col gap-2.5">
              <h2 className="text-sm font-medium text-foreground">Needs you</h2>
              {needs.map(r => (
                <Callout key={r.key} tone={r.state === "reconnect" ? "bg-wrong" : "bg-partial"}
                  title={r.state === "reconnect" ? `${r.title} stopped working` : `${r.title} is signed in but not set up`}
                  body={r.state === "reconnect" ? "Its sign-in expired or was revoked, so the agent no longer reads it. Signing in again restores it." : "Pick the site or account this business uses, and the agent starts reading it."}
                  action={<Button size="sm" onClick={r.state === "reconnect" ? r.connect : () => setOpen(r.key)}>{r.state === "reconnect" ? "Reconnect" : "Finish setup"}</Button>} />
              ))}
              {failed.map(f => (
                <Callout key={f.key} tone="bg-partial" title={`${f.title} could not be checked`} body="Its status did not load. Check again in a moment."
                  action={<Button size="sm" variant="outline" onClick={f.retry}>Check again</Button>} />
              ))}
            </div>
          ) : null}

          {/* 3. The accounts, by the job they do. */}
          {JOBS.map(j => {
            const usable = rows.filter(r => r.group === j.key && r.state !== "unavailable")
            if (!usable.length) return null
            return (
              <section key={j.key} className="flex w-full flex-col gap-3.5 py-2">
                <div className="flex flex-col gap-0.5">
                  <h2 className="text-sm font-medium text-foreground">{j.title}</h2>
                  <p className="text-xs text-muted-foreground">{j.sub}</p>
                </div>
                <ul className="flex w-full flex-col divide-y divide-foreground/[0.07]">
                  {usable.map(r => (
                    <ChannelRow key={r.key} row={r} open={open === r.key} busy={busy === r.key} error={error?.row === r.key ? error.text : null} onToggle={() => toggle(r.key)} />
                  ))}
                </ul>
              </section>
            )
          })}

          {/* Research sources and the agent's other tools. */}
          <section className="flex w-full flex-col gap-3.5 py-2">
            <div className="flex w-full items-start gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <h2 className="text-sm font-medium text-foreground">Research sources</h2>
                <p className="text-xs text-muted-foreground">More data the agent can research with, on your own account. It only reads.</p>
              </div>
              <div className="flex shrink-0 gap-2">
                <Button size="sm" variant="outline" onClick={() => ask("Use local_business.plan to help me find and research local businesses. First establish the category, location and my goal. Show the research scope, direct provider connections and billing before running paid lookups. Save the cited findings as an artifact.")}>Research local businesses</Button>
                <Button size="sm" variant="outline" onClick={() => setTab(toolsOpen ? "accounts" : "tools")}>Registered tools</Button>
              </div>
            </div>
            <ResearchConnections businessId={id} />
            {toolsOpen ? (
              <div className="flex w-full flex-col gap-6 pt-2">
                <ToolSection id="ai-answer-tracking" title="Check AI answers on a schedule" sub="Choose your buyer questions and how often to check them. Uses your connected AI subscriptions."><AiAnswerTracking businessId={id} /></ToolSection>
                <ToolSection id="ai-traffic" title="See visits from AI assistants" sub="Import a website log to count AI referrals and crawler visits."><AiTrafficUpload businessId={id} /></ToolSection>
                <ToolSection id="plugins" title="Choose guidance for your business" sub="Turn on specialist marketing guidance. This does not connect accounts or grant permission to act."><PluginsPanel businessId={id} /></ToolSection>
                <ToolSection id="tool-servers" title="Advanced connections for your technical team" sub="You do not need these to use OpenRecord. Keep credentials private and review each connection's access.">
                  <div className="flex flex-col gap-3"><ToolServers businessId={id} /><LiveTrafficFeed businessId={id} /><AgentAccess businessId={id} /></div>
                </ToolSection>
              </div>
            ) : null}
          </section>

          {/* Profiles the homepage links to, as chips. */}
          {profiles.length ? (
            <section className="flex w-full flex-col gap-3.5 py-2">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-sm font-medium text-foreground">Found on your website</h2>
                <p className="text-xs text-muted-foreground">Profiles your homepage links to. The agent reads them in research but cannot post there.</p>
              </div>
              <ul className="flex flex-wrap gap-2">
                {profiles.map(p => (
                  <li key={p.key}>
                    <a href={p.identity?.startsWith("http") ? p.identity : undefined} target="_blank" rel="noreferrer noopener"
                      className="inline-flex h-[26px] items-center gap-1.5 rounded-full bg-accent/70 px-2.5 text-xs text-foreground shadow-(--control-shadow) transition-colors hover:bg-accent">
                      <ChannelMark channelKey={p.key} className="size-3.5" />{p.label}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {/* What this workspace cannot connect yet, said once. */}
          {off.length ? (
            <div className="flex w-full items-center gap-3.5 py-3.5">
              <div className="flex shrink-0 items-center gap-2">{off.map(r => <Mark key={r.key} mark={r.mark} size={26} />)}</div>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="text-[13px] text-foreground">{names(off.map(r => r.title))} cannot be connected on this workspace yet</p>
                <p className="text-xs text-muted-foreground">Its sign-in is not switched on for this OpenRecord workspace. Whoever runs your OpenRecord can turn it on; then you connect your own account here.</p>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}

type AccountRow = { key: string; group: Group; mark: string; title: string; purpose: string; identity: string | null; state: State; connect: () => void; setup: ReactNode }

const JOBS: ReadonlyArray<{ key: Group; title: string; sub: string; can: string; cannot: string }> = [
  { key: "measure", title: "Measure results", sub: "So the agent can tell what is working, from real numbers.", can: "Reading real numbers", cannot: "Cannot count results yet" },
  { key: "ads", title: "Ads and listings", sub: "The agent reads results and prepares changes for you to approve.", can: "Reading and preparing changes", cannot: "Cannot see ads or listings yet" },
  { key: "website", title: "Your website", sub: "The agent drafts page changes and posts; each one waits for your approval.", can: "Preparing page changes and posts", cannot: "Cannot change the website yet" },
]

/** "Google Search Console and Stripe". */
function names(list: string[]) {
  if (list.length < 2) return list[0] ?? ""
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`
}

/** One job the agent does through accounts: how much of it is connected, in a sentence. */
function Job({ job, rows, first }: { job: (typeof JOBS)[number]; rows: AccountRow[]; first: boolean }) {
  const on = rows.filter(r => r.state === "connected").map(r => r.title)
  const broken = rows.filter(r => r.state === "reconnect" || r.state === "choose").map(r => r.title)
  const open = rows.filter(r => r.state === "available").map(r => r.title)
  const possible = rows.filter(r => r.state !== "unavailable").length
  const [tone, headline] = broken.length ? ["bg-partial", `${names(broken)} needs you`]
    : on.length ? ["bg-supported", `${job.can} through ${names(on)}`]
    : possible === 0 ? ["bg-muted-foreground", "Not switched on for this workspace"]
    : ["bg-muted-foreground", job.cannot]
  const more = broken.length ? (on.length ? `${names(on)} still works.` : "Nothing works here until it is fixed.")
    : open.length && on.length ? `${names(open)} would add more.`
    : open.length ? `Connect ${names(open)} to start.` : null
  return (
    <div className={cn("flex min-w-[200px] flex-1 basis-0 flex-col gap-2 py-3.5", first ? "pr-[18px]" : "border-l border-border px-[18px]")}>
      <div className="flex w-full items-center gap-2">
        <span className={cn("size-2 shrink-0 rounded-full", tone)} />
        <span className="min-w-0 flex-1 text-xs font-medium text-muted-foreground">{job.title}</span>
        <span className="text-[11px] text-muted-foreground tabular-nums">{on.length} of {possible} connected</span>
      </div>
      <p className="line-clamp-3 text-sm font-medium text-foreground">{headline}</p>
      {more ? <p className="line-clamp-2 text-xs text-muted-foreground">{more}</p> : null}
    </div>
  )
}

/** A highlighted finding with an optional action, as the desktop's `kit::callout`. */
function Callout({ tone, title, body, action }: { tone: string; title: string; body: string; action?: ReactNode }) {
  return (
    <div className="flex w-full items-center gap-3.5 px-[18px] py-3.5">
      <span className={cn("h-9 w-[3px] shrink-0 rounded-sm", tone)} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="text-xs text-muted-foreground">{body}</p>
      </div>
      {action}
    </div>
  )
}

function Mark({ mark, size }: { mark: string; size: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center rounded-lg bg-accent/70 shadow-(--control-shadow)" style={{ width: size, height: size }}>
      <ChannelMark channelKey={mark} className={size > 30 ? "size-5" : "size-3.5"} />
    </span>
  )
}

function ToolSection({ id, title, sub, children }: { id: string; title: string; sub: string; children: ReactNode }) {
  return (
    <section id={id} className="flex w-full scroll-mt-20 flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <p className="text-xs text-muted-foreground">{sub}</p>
      </div>
      {children}
    </section>
  )
}

/** One account: its mark and name, whether it is connected and to what, what
 * the agent gets from it, and the one action its state calls for. */
function ChannelRow({ row, open, busy, error, onToggle }: { row: AccountRow; open: boolean; busy: boolean; error: string | null; onToggle: () => void }) {
  const [dot, stateText, label, primary] =
    row.state === "connected" ? ["bg-supported", row.identity ? `Connected to ${row.identity}` : "Connected", open ? "Done" : "Manage", false]
    : row.state === "choose" ? ["bg-partial", "Signed in, setup not finished", open ? "Close" : "Finish setup", true]
    : row.state === "reconnect" ? ["bg-wrong", "Sign-in expired", "Reconnect", true]
    : ["bg-muted-foreground/50", "Not connected", open ? "Close" : "Connect", true]
  const run = row.state === "connected" || row.state === "choose" ? onToggle : row.connect
  return (
    <li id={row.key} className="scroll-mt-20">
      <div className="flex w-full items-center gap-3.5 py-3.5">
        <Mark mark={row.mark} size={36} />
        <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
          <div className="flex w-full min-w-0 items-center gap-2.5">
            <h3 className="shrink-0 text-sm font-medium text-foreground">{row.title}</h3>
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn("size-1.5 shrink-0 rounded-full", dot)} />
              <span className="truncate text-xs text-muted-foreground">{stateText}</span>
            </span>
          </div>
          <p className="line-clamp-2 text-xs text-muted-foreground">{row.purpose}</p>
        </div>
        <Button size="sm" variant={primary ? "default" : "outline"} disabled={busy} onClick={run} className="min-w-[104px]">
          {busy ? <LoaderCircleIcon className="animate-spin" /> : null}{label}
        </Button>
      </div>
      {error ? <p role="alert" className="pb-3 pl-[50px] text-xs text-wrong">{error}</p> : null}
      {open ? <div className="pb-4 pl-[50px]">{row.setup}</div> : null}
    </li>
  )
}

/** After Google access is granted, what the goal is counted from. */
function MeasurementNote({ inventory }: { inventory: { channels: ReadonlyArray<{ key: string; state: string; note: string; action: { label: string; href: string } | null }> } | null }) {
  const ga4 = inventory?.channels.find(c => c.key === "ga4")
  if (!ga4 || ga4.state === "UNSUPPORTED" || ga4.state === "PERMISSION_REQUIRED") return null
  return (
    <p className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <ChannelMark channelKey="ga4" className="size-3.5" />
      <span className="min-w-0 flex-1">{ga4.note}</span>
      {ga4.action ? <Button asChild size="sm" variant="outline"><Link to={ga4.action.href}>{ga4.action.label}</Link></Button> : null}
    </p>
  )
}
