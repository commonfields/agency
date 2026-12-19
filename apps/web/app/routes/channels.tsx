// Channels: the core v1 accounts your agent ships and measures through.
// Core loop: GitHub (PRs), Resend (campaigns), Stripe (revenue attribution),
// and Google Search Console / GA4 (search & conversion measurement).
// Optional/advanced integrations stay tucked away so first-time users never
// hit half-wired dead ends.
import { useState, type ReactNode } from "react"
import { Link, useLocation, useParams, useSearchParams } from "react-router"
import { ChevronRightIcon, LoaderCircleIcon, RefreshCwIcon } from "lucide-react"
import { AD_PROVIDER_NAME, type ChannelProvider } from "@openrecord/contracts"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader } from "@/components/page"
import { ChannelMark } from "@/components/channel-mark"
import { SearchConsoleSetup } from "@/components/search-console"
import { AdAccountsSetup } from "@/components/ad-accounts"
import { RevenueSetup } from "@/components/revenue"
import { WordPressSetup } from "@/components/wordpress"
import { GITHUB_CALLBACK_COPY, GitHub, GitHubSetup, githubError } from "@/components/github-setup"
import { ResendSetup } from "@/components/resend-setup"
import { ResearchConnections } from "@/components/research-connections"
import { ADS_CALLBACK_COPY, Ads, adsError } from "@/lib/ads"
import { api } from "@/lib/api"
import { Revenue } from "@/lib/revenue"
import { SearchConsole, searchConsoleError, siteLabel } from "@/lib/search-console"
import { WordPress } from "@/lib/wordpress-api"
import { Channels } from "@/lib/setup"
import { useApi } from "@/lib/use-api"
import { useWorkspace } from "@/lib/workspace"
import { cn } from "@/lib/utils"

type State = "connected" | "choose" | "reconnect" | "available" | "unavailable"
type Group = "ship" | "measure" | "optional"

interface ResearchStatus {
  readonly available: boolean
  readonly providers: ReadonlyArray<{ readonly id: string; readonly connected: boolean; readonly hint: string | null }>
}

interface OutreachSenderStatus {
  readonly settings?: { readonly sender?: string | null; readonly postal_address?: string | null } | null
}

export function ChannelsPage() {
  const { id = "" } = useParams()
  const { activeBusiness } = useWorkspace()
  const name = activeBusiness?.name ?? "this business"
  const [params] = useSearchParams()
  const { hash } = useLocation()

  const github = useApi("channels-github", () => GitHub.installations())
  const research = useApi(`channels-research:${id}`, () =>
    api<ResearchStatus>(`/api/businesses/${encodeURIComponent(id)}/research-connections`),
  )
  const outreach = useApi(`channels-outreach:${id}`, () =>
    api<OutreachSenderStatus>(`/api/businesses/${encodeURIComponent(id)}/prospects`),
  )
  const revenue = useApi(`channels-revenue:${id}`, () => Revenue.status(id))
  const sc = useApi(`channels-sc:${id}`, () => SearchConsole.status(id))
  const ads = useApi(`channels-ads:${id}`, () => Ads.status(id))
  const wordpress = useApi(`channels-wp:${id}`, () => WordPress.status(id))
  const inventory = useApi(`channels:${id}`, () => Channels.get(id))

  const [open, setOpen] = useState<string | null>(() =>
    params.get("github") ? "github"
      : params.get("google") || hash === "#search-console" ? "google"
        : hash && hash !== "#ads" ? hash.slice(1)
          : null,
  )
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ row: string; text: string } | null>(null)
  const toggle = (row: string) => setOpen(o => (o === row ? null : row))

  const githubCallback = params.get("github") ? GITHUB_CALLBACK_COPY[params.get("github") ?? ""] : null
  const adsCallback = params.get("ads") ? ADS_CALLBACK_COPY[params.get("ads") ?? ""] : null

  const signIn = async (row: string, start: () => Promise<{ authorizationUrl: string }>, describe: (e: unknown) => string) => {
    setBusy(row); setError(null)
    try { window.location.assign((await start()).authorizationUrl) } catch (e) { setError({ row, text: describe(e) }); setBusy(null) }
  }

  const statuses = [github, research, outreach, revenue, sc, ads, wordpress]
  const loading = [github, research, revenue, sc].some(status => status.loading && !status.data)
  const rows: AccountRow[] = []
  const failed: Array<{ key: string; group: Group; title: string; retry: () => void }> = []

  // 1. GitHub (Ship PRs)
  if (github.data) {
    const repos = github.data.repositories
    const ghChannel = inventory.data?.inventory.channels.find(c => c.key === "github")
    const serverOff = ghChannel?.state === "UNSUPPORTED" && repos.length === 0
    const state: State = repos.length > 0 ? "connected" : serverOff ? "unavailable" : "available"
    rows.push({
      key: "github",
      group: "ship",
      mark: "github",
      title: "GitHub",
      purpose: "Open pull requests for landing page and SEO experiments. You review and merge every PR.",
      identity: repos.length > 0 ? repos.map(r => r.fullName).join(", ") : null,
      state,
      connect: () => void signIn("github", () => GitHub.connect(id), githubError),
      setup: (
        <GitHubSetup
          businessId={id}
          repositories={repos}
          onChange={() => { void github.reload(); void inventory.reload() }}
        />
      ),
    })
  } else if (github.error) {
    failed.push({ key: "github", group: "ship", title: "GitHub", retry: () => void github.reload() })
  }

  // 2. Resend (Ship campaign emails)
  if (research.data) {
    const resendRow = research.data.providers.find(p => p.id === "resend")
    const sender = outreach.data?.settings?.sender ?? null
    const postalAddress = outreach.data?.settings?.postal_address ?? null
    const keyConnected = Boolean(resendRow?.connected)
    const state: State = !research.data.available ? "unavailable"
      : keyConnected && sender ? "connected"
        : keyConnected ? "choose"
          : "available"
    rows.push({
      key: "resend",
      group: "ship",
      mark: "resend",
      title: "Resend",
      purpose: "Send approved campaign emails with tracked UTM links from your verified domain.",
      identity: sender ?? (resendRow?.hint ? `key ending ${resendRow.hint}` : null),
      state,
      connect: () => toggle("resend"),
      setup: (
        <ResendSetup
          businessId={id}
          state={{
            available: research.data.available,
            connected: keyConnected,
            hint: resendRow?.hint ?? null,
            sender,
            postalAddress,
          }}
          onChange={() => { void research.reload(); void outreach.reload() }}
        />
      ),
    })
  } else if (research.error) {
    failed.push({ key: "resend", group: "ship", title: "Resend", retry: () => void research.reload() })
  }

  // 3. Stripe (Revenue attribution)
  if (revenue.data) {
    const { configured, connection } = revenue.data
    const state: State = !configured ? "unavailable" : connection?.status === "ACTIVE" ? "connected" : connection?.status === "REVOKED" ? "reconnect" : "available"
    rows.push({
      key: "revenue",
      group: "measure",
      mark: "stripe",
      title: "Stripe",
      purpose: "Read-only revenue and campaign-tagged orders so every experiment is measured in money.",
      identity: connection?.status === "ACTIVE" ? connection.displayName : null,
      state,
      connect: () => toggle("revenue"),
      setup: <RevenueSetup businessId={id} bare onChange={() => void revenue.reload()} />,
    })
  } else if (revenue.error) {
    failed.push({ key: "revenue", group: "measure", title: "Stripe", retry: () => void revenue.reload() })
  }

  // 4. Google Search Console & GA4 (Search + conversion measurement)
  if (sc.data) {
    const s = sc.data
    const readable = s?.connections.filter(c => c.status === "ACTIVE" && c.searchConsole) ?? []
    const upgradable = s?.connections.find(c => c.status === "ACTIVE" && !c.searchConsole) ?? s?.connections.find(c => c.status === "REAUTHORIZATION_REQUIRED")
    const state: State = !s?.configured ? "unavailable" : s.binding ? "connected" : readable.length ? "choose" : upgradable ? "reconnect" : "available"
    rows.push({
      key: "google",
      group: "measure",
      mark: "search-console",
      title: "Google Search Console",
      purpose: "See which Google searches bring people to your site and measure goal conversions.",
      identity: s?.binding ? siteLabel(s.binding.siteUrl) : upgradable?.googleEmail ?? null,
      state,
      connect: () => void signIn("google", () => SearchConsole.connect(id, upgradable?.id ?? null), searchConsoleError),
      setup: (
        <>
          <SearchConsoleSetup businessId={id} bare onChange={() => { void sc.reload(); void inventory.reload() }} />
          <MeasurementNote inventory={inventory.data?.inventory ?? null} />
        </>
      ),
    })
  } else if (sc.error) {
    failed.push({ key: "google", group: "measure", title: "Google Search Console", retry: () => void sc.reload() })
  }

  // Optional integrations tucked behind disclosure for v1 clarity.
  if (wordpress.data) {
    const { configured, connection } = wordpress.data
    const state: State = !configured ? "unavailable" : connection?.status === "ACTIVE" ? "connected" : connection?.status === "REVOKED" ? "reconnect" : "available"
    rows.push({
      key: "wordpress",
      group: "optional",
      mark: "wordpress",
      title: "WordPress",
      purpose: "Improve pages and publish posts, with your approval for each change.",
      identity: connection?.status === "ACTIVE" ? connection.siteName || connection.siteUrl : null,
      state,
      connect: () => toggle("wordpress"),
      setup: <WordPressSetup businessId={id} bare onChange={() => void wordpress.reload()} />,
    })
  }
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
      rows.push({
        key: provider,
        group: "optional",
        mark: provider,
        title: AD_PROVIDER_NAME[provider],
        purpose: PURPOSE[provider],
        identity: bound.length ? bound.map(b => b.name).join(", ") : null,
        state,
        connect: () => void signIn(provider, () => Ads.connect(id, provider), adsError),
        setup: <AdAccountsSetup businessId={id} only={provider} bare onChange={() => void ads.reload()} />,
      })
    }
  }

  const coreRows = rows.filter(r => r.group !== "optional")
  const optionalRows = rows.filter(r => r.group === "optional" && r.state !== "unavailable")
  const off = coreRows.filter(r => r.state === "unavailable")
  const needs = coreRows.filter(r => r.state === "reconnect" || r.state === "choose")

  return (
    <div className="rise-in flex w-full flex-col gap-5 pb-[72px]">
      <div className="flex w-full items-start gap-4">
        <div className="min-w-0 flex-1">
          <PageHeader
            title="Channels"
            description={`Connect how OpenRecord ships and measures experiments for ${name}. Nothing ships without your approval.`}
          />
        </div>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => statuses.forEach(st => void st.reload())}>
          {loading ? <LoaderCircleIcon className="animate-spin" /> : <RefreshCwIcon />}{loading ? "Checking…" : "Check again"}
        </Button>
      </div>
      {githubCallback ? <p role="status" className={cn("text-sm", githubCallback.ok ? "text-muted-foreground" : "text-wrong")}>{githubCallback.text}</p> : null}
      {adsCallback ? <p role="status" className={cn("text-sm", adsCallback.ok ? "text-muted-foreground" : "text-wrong")}>{adsCallback.text}</p> : null}

      {loading && !coreRows.length ? (
        <div className="flex flex-col gap-3">
          <p className="text-xs text-muted-foreground">Checking your accounts.</p>
          <Skeleton className="h-16 rounded-lg" />
          <Skeleton className="h-16 rounded-lg" />
          <Skeleton className="h-16 rounded-lg" />
        </div>
      ) : (
        <>
          <div className="flex w-full flex-wrap">
            {JOBS.map((j, i) => <Job key={j.key} job={j} rows={coreRows.filter(r => r.group === j.key)} first={i === 0} />)}
          </div>

          {needs.length || failed.length ? (
            <div className="flex w-full flex-col gap-2.5">
              <h2 className="text-sm font-medium text-foreground">Needs you</h2>
              {needs.map(r => (
                <Callout
                  key={r.key}
                  tone={r.state === "reconnect" ? "bg-wrong" : "bg-partial"}
                  title={r.state === "reconnect" ? `${r.title} stopped working` : `${r.title} needs one more step`}
                  body={
                    r.state === "reconnect"
                      ? "Its sign-in expired or was revoked. Reconnect to restore it."
                      : r.key === "resend"
                        ? "Your Resend API key is saved. Add a verified sender email and mailing address to send campaign drafts."
                        : "Pick the site or account this business uses to finish setup."
                  }
                  action={<Button size="sm" onClick={r.state === "reconnect" ? r.connect : () => setOpen(r.key)}>{r.state === "reconnect" ? "Reconnect" : "Finish setup"}</Button>}
                />
              ))}
              {failed.map(f => (
                <Callout
                  key={f.key}
                  tone="bg-partial"
                  title={`${f.title} could not be checked`}
                  body="Its status did not load. Check again in a moment."
                  action={<Button size="sm" variant="outline" onClick={f.retry}>Check again</Button>}
                />
              ))}
            </div>
          ) : null}

          {JOBS.map(j => {
            const usable = coreRows.filter(r => r.group === j.key && r.state !== "unavailable")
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

          {off.length ? (
            <div className="flex w-full items-center gap-3.5 py-3.5">
              <div className="flex shrink-0 items-center gap-2">{off.map(r => <Mark key={r.key} mark={r.mark} size={26} />)}</div>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <p className="text-[13px] text-foreground">{names(off.map(r => r.title))} not configured on this server yet</p>
                <p className="text-xs text-muted-foreground">Ask your workspace administrator to set the server credentials; then connect your account here.</p>
              </div>
            </div>
          ) : null}

          <details className="rounded-xl border border-border/70 bg-card/40 px-4 py-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground">
              <ChevronRightIcon className="size-3.5 transition-transform [[open]>summary>&]:rotate-90" />
              Optional &amp; advanced integrations (WordPress, Ads, Research APIs)
            </summary>
            <div className="mt-4 space-y-5">
              {optionalRows.length ? (
                <ul className="flex w-full flex-col divide-y divide-foreground/[0.07]">
                  {optionalRows.map(r => (
                    <ChannelRow key={r.key} row={r} open={open === r.key} busy={busy === r.key} error={error?.row === r.key ? error.text : null} onToggle={() => toggle(r.key)} />
                  ))}
                </ul>
              ) : null}
              <ResearchConnections businessId={id} />
            </div>
          </details>
        </>
      )}
    </div>
  )
}

type AccountRow = { key: string; group: Group; mark: string; title: string; purpose: string; identity: string | null; state: State; connect: () => void; setup: ReactNode }

const JOBS: ReadonlyArray<{ key: Exclude<Group, "optional">; title: string; sub: string; can: string; cannot: string }> = [
  { key: "ship", title: "Ship experiments", sub: "The agent prepares PRs and email campaigns; nothing ships until you approve.", can: "Ready to ship through", cannot: "Connect GitHub or Resend to ship" },
  { key: "measure", title: "Measure & attribute", sub: "Tie every shipped experiment to real Stripe revenue and search conversions.", can: "Measuring through", cannot: "Connect Stripe or Search Console" },
]

function names(list: string[]) {
  if (list.length < 2) return list[0] ?? ""
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`
}

function Job({ job, rows, first }: { job: (typeof JOBS)[number]; rows: AccountRow[]; first: boolean }) {
  const on = rows.filter(r => r.state === "connected").map(r => r.title)
  const broken = rows.filter(r => r.state === "reconnect" || r.state === "choose").map(r => r.title)
  const open = rows.filter(r => r.state === "available").map(r => r.title)
  const possible = rows.filter(r => r.state !== "unavailable").length
  const [tone, headline] = broken.length ? ["bg-partial", `${names(broken)} needs you`]
    : on.length ? ["bg-supported", `${job.can} ${names(on)}`]
      : possible === 0 ? ["bg-muted-foreground", "Not configured on this server"]
        : ["bg-muted-foreground", job.cannot]
  const more = broken.length ? (on.length ? `${names(on)} still works.` : "Finish setup below to activate.")
    : open.length && on.length ? `${names(open)} would add more.`
      : open.length ? `Connect ${names(open)} to start.` : null
  return (
    <div className={cn("flex min-w-[220px] flex-1 basis-0 flex-col gap-2 py-3.5", first ? "pr-[18px]" : "border-l border-border px-[18px]")}>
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

function ChannelRow({ row, open, busy, error, onToggle }: { row: AccountRow; open: boolean; busy: boolean; error: string | null; onToggle: () => void }) {
  const [dot, stateText, label, primary] =
    row.state === "connected" ? ["bg-supported", row.identity ? `Connected to ${row.identity}` : "Connected", open ? "Done" : "Manage", false]
      : row.state === "choose" ? ["bg-partial", "Setup not finished", open ? "Close" : "Finish setup", true]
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
