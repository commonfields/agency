import { Growth } from "@/lib/growth"
import { useEffect, useMemo, type ReactNode } from "react"
import { Link } from "react-router"
import { Skeleton } from "@/components/ui/skeleton"
import { DECISIONS_CHANGED, Decisions } from "@/lib/api"
import { parseDecisions } from "@/lib/decisions"
import { askAgentPath } from "@/lib/nav"
import { relativeTime } from "@/lib/format"
import { useApi } from "@/lib/use-api"
import { cn } from "@/lib/utils"

/** A section on the Report, as the desktop's `board`: a heading, a line under it, and a list that scrolls in a fixed height. */
export function Board({ title, sub, height = 340, children }: { title: string; sub?: string; height?: number; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-4 py-[18px]" style={{ height }}>
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-medium text-foreground">{title}</h2>
        {sub ? <p className="text-xs text-muted-foreground">{sub}</p> : null}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
    </section>
  )
}

/** The decisions waiting on the person, each opening the Inbox. */
export function NeedsYouBoard({ businessId }: { businessId: string }) {
  const decisions = useApi("decisions", () => Decisions.list())
  const { reload } = decisions
  useEffect(() => {
    const on = () => { void reload() }
    window.addEventListener(DECISIONS_CHANGED, on)
    return () => window.removeEventListener(DECISIONS_CHANGED, on)
  }, [reload])
  const items = useMemo(() => parseDecisions(decisions.data?.items ?? []).filter((d) => d.businessId === businessId), [decisions.data, businessId])
  const inbox = `/businesses/${encodeURIComponent(businessId)}/inbox`
  if (decisions.loading && !decisions.data) return <Board title="Needs you" sub="Decisions waiting on you"><Skeleton className="h-24 rounded-lg" /></Board>
  if (decisions.error) return <Board title="Needs you"><p role="alert" className="text-sm text-wrong">Decisions could not load.</p></Board>
  if (!items.length) {
    return (
      <Board title="Needs you" sub="Decisions waiting on you">
        <div className="flex flex-col items-start gap-3">
          <p className="text-[13px] text-muted-foreground">Nothing is waiting on you. Work the agent prepares for your approval shows up here.</p>
          <Link to={askAgentPath(businessId, "What should we work on next? Check our results and channels and propose the most useful next step for me to approve.")}
            className="inline-flex h-7 items-center rounded-md bg-control px-3 text-[13px] font-medium text-foreground shadow-(--control-shadow) hover:bg-control-hover">
            Ask what to do next
          </Link>
        </div>
      </Board>
    )
  }
  return (
    <Board title="Needs you" sub={items.length === 1 ? "1 decision waiting on you" : `${items.length} decisions waiting on you`}>
      <ul className="flex flex-col gap-0.5">
        {items.slice(0, 8).map((d) => (
          <li key={d.key}>
            <Link to={inbox} className="-mx-2.5 flex flex-col gap-0.5 rounded-lg px-2.5 py-[9px] transition-colors hover:bg-foreground/[0.04]">
              <span className="flex w-full items-center gap-2 text-[11px] text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">{d.label}</span>
                <span className="shrink-0">{d.createdAt ? relativeTime(d.createdAt) : ""}</span>
              </span>
              <span className="line-clamp-2 text-[13px] text-foreground">{d.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Board>
  )
}

const STATES: Record<string, [string, string]> = {
  "APPROVED:EXECUTED": ["Done, measuring", "bg-supported-soft text-supported"],
  APPROVED: ["Approved, to do", "bg-review-soft text-review"],
  PROPOSED: ["Needs your OK", "bg-partial-soft text-partial"],
  REVIEWED: ["Reviewed", "bg-supported-soft text-supported"],
  CANCELLED: ["Declined", "bg-accent text-muted-foreground"],
}

/** What was approved, what waits, and what is done. Hidden when there is no work yet. */
export function WorkBoard({ businessId }: { businessId: string }) {
  const list = useApi(`initiatives:${businessId}`, () =>
    Growth.list(businessId),
  )
  const rows = (list.data?.opportunities ?? []).map((x) => ({ title: String(x["title"] ?? ""), status: String(x["status"] ?? ""), progress: String(x["progress"] ?? "") }))
  if (list.error) return <Board title="Work in progress"><p role="alert" className="text-sm text-wrong">Work status could not load.</p></Board>
  if (!rows.length) return null
  return (
    <Board title="Work in progress" sub="What you approved, what waits on you, and what is done">
      <ul className="flex flex-col">
        {rows.map((x, k) => {
          const [state, tone] = STATES[`${x.status}:${x.progress}`] ?? STATES[x.status] ?? ["Idea", "bg-accent text-muted-foreground"]
          return (
            <li key={`${x.title}-${k}`} className="flex h-11 w-full items-center gap-3">
              <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{x.title}</span>
              <span className={cn("inline-flex h-5 shrink-0 items-center rounded-[5px] px-1.5 text-xs font-medium", tone)}>{state}</span>
            </li>
          )
        })}
      </ul>
    </Board>
  )
}
