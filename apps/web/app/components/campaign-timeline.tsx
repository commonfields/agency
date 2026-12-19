// Port of desktop's `ui/campaign_timeline.rs`: each deliverable on one scale of
// days, its planned span up to the due date as a dashed outline, recorded work
// as a bar, and waiting-on-approval / late spans in amber.
import { useMemo } from "react"
import type { Campaign } from "@openrecord/contracts"
import { Panel, PanelHeader } from "@/components/page"
import { api } from "@/lib/api"
import { useApi } from "@/lib/use-api"

interface TaskTimes {
  readonly taskId: string
  readonly added: string | null
  readonly started: string | null
  readonly waitingFrom: string | null
  readonly waitingUntil: string | null
  readonly finished: string | null
}

interface TimelineResponse {
  readonly tasks: ReadonlyArray<TaskTimes>
  readonly days: ReadonlyArray<{ readonly day: string; readonly views: number; readonly inquiries: number }>
  readonly note: string
}

const DAY_MS = 86_400_000

function toMs(iso?: string | null): number | null {
  if (!iso) return null
  const normalized = iso.length === 10 ? `${iso}T00:00:00Z` : iso
  const ms = Date.parse(normalized)
  return Number.isFinite(ms) ? ms : null
}

function shortDay(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })
}

export function CampaignTimingPanel({ businessId, campaign }: { businessId: string; campaign: Campaign }) {
  const tasks = campaign.brief.tasks
  const query = useApi(
    tasks.length ? `campaign-timeline:${businessId}:${campaign.id}` : null,
    () => api<TimelineResponse>(`/api/businesses/${encodeURIComponent(businessId)}/campaigns/${encodeURIComponent(campaign.id)}/timeline`),
    { pollMs: 30000 },
  )

  const layout = useMemo(() => {
    const now = Date.now()
    const byId = new Map((query.data?.tasks ?? []).map(t => [t.taskId, t]))
    const points: number[] = [now]
    const launch = toMs(campaign.brief.launchDate)
    const review = toMs(campaign.brief.reviewDate)
    if (launch) points.push(launch)
    if (review) points.push(review + DAY_MS)
    for (const t of tasks) {
      const due = toMs(t.due)
      if (due) points.push(due, due + DAY_MS)
      const rec = byId.get(t.id)
      if (rec) {
        for (const v of [rec.added, rec.started, rec.waitingFrom, rec.waitingUntil, rec.finished]) {
          const m = toMs(v)
          if (m) points.push(m)
        }
      }
    }
    const min = Math.min(...points)
    const max = Math.max(...points)
    const span = Math.max(7 * DAY_MS, max - min)
    const from = min - span * 0.03
    const to = min + span * 1.12
    const pct = (ms: number) => Math.max(0, Math.min(100, ((ms - from) / (to - from)) * 100))

    // ~5 evenly spaced date ticks
    const ticks: Array<{ left: number; label: string }> = []
    for (let i = 0; i <= 4; i++) {
      const t = from + ((to - from) * i) / 4
      ticks.push({ left: (i / 4) * 100, label: shortDay(t) })
    }

    const lateCount = tasks.filter(t => {
      if (t.status === "DONE") return false
      const rec = byId.get(t.id)
      if (rec?.finished) return false
      const due = toMs(t.due)
      return due !== null && due + DAY_MS < now
    }).length

    return { now, byId, pct, ticks, lateCount, doneCount: tasks.filter(t => t.status === "DONE").length }
  }, [campaign, query.data, tasks])

  if (tasks.length === 0) return null

  const todayLeft = layout.pct(layout.now)

  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title="Timing"
        description={`${layout.doneCount} of ${tasks.length} done${layout.lateCount > 0 ? ` · ${layout.lateCount} late` : ""}`}
      />
      <div className="space-y-2 px-4 pb-4">
        <div className="grid grid-cols-[minmax(140px,220px)_1fr] items-center gap-3 text-[11px] text-muted-foreground">
          <span>Deliverable</span>
          <div className="relative h-5">
            {layout.ticks.map(t => (
              <span
                key={t.label + t.left}
                className="absolute -translate-x-1/2 whitespace-nowrap tabular-nums"
                style={{ left: `${t.left}%` }}
              >
                {t.label}
              </span>
            ))}
          </div>
        </div>

        <div className="relative divide-y divide-border/50 border-t border-border/60">
          {tasks.map(t => {
            const rec = layout.byId.get(t.id)
            const dueMs = toMs(t.due)
            const dueEnd = dueMs ? dueMs + DAY_MS : null
            const addedMs = toMs(rec?.added) ?? toMs(campaign.brief.launchDate)
            const startedMs = toMs(rec?.started)
            const finishedMs = toMs(rec?.finished)
            const waitingFrom = toMs(rec?.waitingFrom)
            const waitingUntil = toMs(rec?.waitingUntil) ?? (waitingFrom ? layout.now : null)
            const isLate = t.status !== "DONE" && !finishedMs && dueEnd !== null && dueEnd < layout.now

            const planStart = addedMs ?? dueMs
            const planLeft = planStart && dueEnd ? layout.pct(Math.min(planStart, dueEnd)) : null
            const planRight = planStart && dueEnd ? layout.pct(Math.max(planStart, dueEnd)) : null

            const workStart = startedMs ?? (t.status === "DONE" ? addedMs : null)
            const workEnd = finishedMs ?? (startedMs ? layout.now : null)
            const workLeft = workStart && workEnd ? layout.pct(Math.min(workStart, workEnd)) : null
            const workRight = workStart && workEnd ? layout.pct(Math.max(workStart, workEnd)) : null

            const waitLeft = waitingFrom && waitingUntil ? layout.pct(Math.min(waitingFrom, waitingUntil)) : null
            const waitRight = waitingFrom && waitingUntil ? layout.pct(Math.max(waitingFrom, waitingUntil)) : null

            return (
              <div key={t.id} className="grid grid-cols-[minmax(140px,220px)_1fr] items-center gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-foreground">{t.title}</p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {t.due ? `Due ${t.due}` : "No due date"}
                    {isLate ? <span className="ml-1.5 text-partial">Late</span> : null}
                  </p>
                </div>
                <div className="relative h-6 w-full rounded bg-muted/30">
                  {/* Today marker */}
                  <span
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0 w-px bg-primary/40"
                    style={{ left: `${todayLeft}%` }}
                  />
                  {/* Planned dashed span */}
                  {planLeft !== null && planRight !== null ? (
                    <span
                      aria-hidden
                      className="absolute top-1 bottom-1 rounded border border-dashed border-muted-foreground/40"
                      style={{ left: `${planLeft}%`, width: `${Math.max(1.5, planRight - planLeft)}%` }}
                    />
                  ) : null}
                  {/* Recorded work bar */}
                  {workLeft !== null && workRight !== null ? (
                    <span
                      aria-hidden
                      className={t.status === "DONE" || finishedMs ? "absolute top-1.5 bottom-1.5 rounded bg-supported/80" : "absolute top-1.5 bottom-1.5 rounded bg-foreground/70"}
                      style={{ left: `${workLeft}%`, width: `${Math.max(2, workRight - workLeft)}%` }}
                    />
                  ) : null}
                  {/* Waiting on approval span */}
                  {waitLeft !== null && waitRight !== null ? (
                    <span
                      aria-hidden
                      className="absolute top-1.5 bottom-1.5 rounded bg-partial/85"
                      style={{ left: `${waitLeft}%`, width: `${Math.max(2, waitRight - waitLeft)}%` }}
                    />
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
        {query.data?.note ? <p className="text-[11px] text-muted-foreground">{query.data.note}</p> : null}
      </div>
    </Panel>
  )
}
