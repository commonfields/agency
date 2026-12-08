import { useEffect, useState } from "react"
import { Link } from "react-router"
import { Button } from "@/components/ui/button"
import { Panel, PanelHeader } from "@/components/page"
import { GoalTrend, SourcesPanel, type OverviewData } from "@/components/today-overview"
import { api } from "@/lib/api"

export function FunnelMeasurement({ businessId, data }: { businessId: string; data: OverviewData }) {
  const metric = data.profile?.primaryGoal.metricDefinition
  return <div className="space-y-5">
    <Panel className="space-y-3 p-5">
      <h2 className="text-base font-medium">Build a funnel you can trust</h2>
      <p className="max-w-prose text-sm text-muted-foreground">A funnel follows the same people through defined steps. OpenRecord currently reads separate source totals, so a connected conversion funnel and drop-off rates are not available yet.</p>
      <p className="max-w-prose text-sm text-muted-foreground">Search clicks, ad conversions and paying customers can overlap or cover different dates. They are not added together or treated as consecutive funnel steps.</p>
    </Panel>
    <Panel>
      <PanelHeader title="Measurement coverage" description="Where to find each part of the journey. These are separate reports, not a measured funnel." />
      <dl className="divide-y px-4">
        {[
          { title: "Discovery", detail: "Search, ads and what AI assistants say.", section: "performance", label: "View performance" },
          { title: "Goal action", detail: metric ? `${metric.label}. ${metric.eventName ? `Configured event: ${metric.eventName}.` : "No event name saved."}` : "No goal event has been defined yet.", section: "events", label: "View events" },
          { title: "Revenue", detail: "Paid orders, refunds and customers from Stripe, kept separate by currency.", section: "revenue", label: "View revenue" },
        ].map(row => <div key={row.title} className="flex flex-wrap items-center justify-between gap-3 py-4"><div className="min-w-0 flex-1"><dt className="text-sm font-medium">{row.title}</dt><dd className="mt-1 text-xs text-muted-foreground">{row.detail}</dd></div><Link className="text-sm underline underline-offset-4" to={`/businesses/${businessId}/results/${row.section}`}>{row.label}</Link></div>)}
      </dl>
    </Panel>
    <SourcesPanel businessId={businessId} data={data} />
  </div>
}

export function GoalEvents({ businessId, data, days, formatDate }: { businessId: string; data: OverviewData; days: number; formatDate: (date: string) => string }) {
  const metric = data.profile?.primaryGoal.metricDefinition
  if (!metric && data.errors.growth) return <p role="alert" className="rounded-xl border p-5 text-sm text-destructive">Your saved goal could not load. Reload the page to try again.</p>
  return <div className="space-y-5">
    <Panel className="space-y-3 p-5">
      <h2 className="text-base font-medium">{metric?.label ?? "No goal event configured"}</h2>
      <dl className="grid gap-4 text-sm sm:grid-cols-3">
        <div><dt className="text-xs text-muted-foreground">Event name</dt><dd className="mt-1 break-words">{metric?.eventName || "Not configured"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Counting method</dt><dd className="mt-1">{metric?.countingSemantics === "EVENT_COUNT" ? "Event occurrences, not distinct people" : metric?.countingSemantics === "SUM" ? "Sum of values in the source report" : "See the saved metric definition"}</dd></div>
        <div><dt className="text-xs text-muted-foreground">Reporting timezone</dt><dd className="mt-1">{metric?.reportingTimeZone ?? "Not configured"}</dd></div>
      </dl>
      <p className="max-w-prose text-xs text-muted-foreground">This is the daily history of the saved goal metric. A list of individual events, custom event exploration and live event delivery are not available. Missing days are not zero.</p>
      <Button asChild size="sm" variant="outline"><Link to={`/businesses/${businessId}/channels`}>Manage measurement accounts</Link></Button>
    </Panel>
    <GoalTrend data={data} days={days} formatDate={formatDate} />
  </div>
}

interface RealtimeData {
  activeUsers?: number
  countries?: Array<{ code?: string; name?: string; country?: string; users?: number; activeUsers?: number }>
  pages?: Array<{ title?: string; path?: string; page?: string; users?: number; activeUsers?: number }>
  perMinute?: number[]
  collectedAt?: string
}

const REGION_DOTS: Record<string, [number, number]> = {
  US: [215, 95], CA: [210, 62], GB: [480, 72], DE: [512, 78], FR: [490, 86],
  NL: [500, 74], ES: [472, 102], IT: [518, 98], SE: [528, 52], IN: [688, 128],
  SG: [755, 162], ID: [785, 178], JP: [840, 102], AU: [825, 208], BR: [322, 185],
}

function countryFlag(code?: string): string {
  if (!code || code.length !== 2) return ""
  return code.toUpperCase().split("").map((c) => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65)).join("")
}

export function RealtimeAvailability({ businessId }: { businessId: string }) {
  const [data, setData] = useState<RealtimeData | null>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let alive = true
    const load = () => {
      void api<{ realtime?: RealtimeData | null } & RealtimeData>(`/api/growth/clients/${encodeURIComponent(businessId)}/realtime`)
        .then((res) => {
          if (!alive) return
          const payload = res?.realtime ?? res
          setData(typeof payload?.activeUsers === "number" ? payload : null)
        })
        .catch(() => {
          if (alive) setData(null)
        })
        .finally(() => {
          if (alive) setLoaded(true)
        })
    }
    load()
    const id = window.setInterval(load, 30_000)
    return () => {
      alive = false
      window.clearInterval(id)
    }
  }, [businessId])

  if (!loaded) {
    return (
      <Panel className="space-y-3 p-5">
        <div className="h-5 w-44 animate-pulse rounded bg-muted" />
        <div className="h-56 w-full animate-pulse rounded-xl bg-muted/60" />
      </Panel>
    )
  }

  if (!data) {
    return (
      <Panel className="space-y-3 p-5">
        <h2 className="text-base font-medium">Google Analytics is not connected</h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          Connect Google Analytics to see who is on the site right now, where they are visiting from on the world map, and which pages they are reading.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm"><Link to={`/businesses/${businessId}/channels`}>Connect Google Analytics</Link></Button>
          <Button asChild size="sm" variant="outline"><Link to={`/businesses/${businessId}/results/events`}>View recorded goal events</Link></Button>
        </div>
      </Panel>
    )
  }

  const countries = Array.isArray(data.countries) ? data.countries : []
  const pages = Array.isArray(data.pages) ? data.pages : []
  const perMinute = Array.isArray(data.perMinute) ? data.perMinute : []
  const maxMin = Math.max(1, ...perMinute)

  return (
    <div className="space-y-4">
      <Panel className="space-y-4 p-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <span className="size-2 rounded-full bg-supported" />
              Active visitors right now
            </div>
            <div className="mt-1 text-4xl font-semibold tabular-nums text-foreground">
              {Math.round(data.activeUsers ?? 0).toLocaleString()}
            </div>
          </div>
          {perMinute.length > 0 ? (
            <div className="flex h-12 items-end gap-1" aria-label="Visitors per minute over last 30 minutes">
              {perMinute.map((v, idx) => (
                <span
                  key={idx}
                  title={`${v} visitors`}
                  className="w-2 rounded-t-sm bg-(--chart-primary)/75"
                  style={{ height: `${Math.max(12, Math.round((v / maxMin) * 100))}%` }}
                />
              ))}
            </div>
          ) : null}
        </div>

        <div className="rounded-xl border border-border bg-muted/20 p-3">
          <svg viewBox="0 0 1000 260" className="h-[240px] w-full" aria-label="Realtime visitor world map">
            <g fill="currentColor" className="text-foreground/[0.08]">
              <ellipse cx="220" cy="95" rx="95" ry="48" />
              <ellipse cx="320" cy="185" rx="45" ry="52" />
              <ellipse cx="515" cy="82" rx="68" ry="34" />
              <ellipse cx="530" cy="165" rx="52" ry="54" />
              <ellipse cx="705" cy="108" rx="110" ry="52" />
              <ellipse cx="835" cy="205" rx="48" ry="28" />
            </g>
            {countries.slice(0, 14).map((c, idx) => {
              const code = (c.code ?? "").toUpperCase()
              const [cx, cy] = REGION_DOTS[code] ?? [500 + ((idx * 73) % 240) - 120, 105 + ((idx * 31) % 60) - 30]
              const users = c.users ?? c.activeUsers ?? 1
              const r = Math.min(15, Math.max(5, 4 + Math.sqrt(users) * 2))
              return (
                <g key={`${code}-${idx}`}>
                  <circle cx={cx} cy={cy} r={r * 2} fill="var(--chart-primary)" fillOpacity="0.18" />
                  <circle cx={cx} cy={cy} r={r} fill="var(--chart-primary)" fillOpacity="0.88" />
                </g>
              )
            })}
          </svg>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHeader title="Top countries" description="Active visitors by region right now." />
          <div className="divide-y px-4">
            {countries.length === 0 ? (
              <p className="py-4 text-xs text-muted-foreground">No country breakdown available.</p>
            ) : countries.slice(0, 10).map((c, idx) => (
              <div key={`${c.code ?? c.name ?? idx}`} className="flex items-center justify-between py-2.5 text-sm">
                <span className="truncate">{countryFlag(c.code)} {c.name ?? c.country ?? c.code}</span>
                <span className="font-medium tabular-nums">{Math.round(c.users ?? c.activeUsers ?? 0)}</span>
              </div>
            ))}
          </div>
        </Panel>

        <Panel>
          <PanelHeader title="Top active pages" description="Pages people are reading right now." />
          <div className="divide-y px-4">
            {pages.length === 0 ? (
              <p className="py-4 text-xs text-muted-foreground">No active page breakdown available.</p>
            ) : pages.slice(0, 10).map((p, idx) => (
              <div key={`${p.title ?? p.path ?? idx}`} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                <span className="min-w-0 truncate">{p.title ?? p.path ?? p.page}</span>
                <span className="shrink-0 font-medium tabular-nums">{Math.round(p.users ?? p.activeUsers ?? 0)}</span>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  )
}
