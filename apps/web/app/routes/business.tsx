import { useCallback, useEffect } from "react"
import { Link, Navigate, Outlet, useParams, useSearchParams } from "react-router"
import { Building2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { AgentChat } from "@/components/agent-chat"
import { EmptyState } from "@/components/page"
import { usePreferences } from "@/lib/preferences"
import { useWorkspace } from "@/lib/workspace"
import { WorkspaceAgentProvider } from "@/components/workspace-agent"
import { OVERVIEW_SECTIONS, overviewSection } from "@/lib/overview-navigation"
import { cn } from "@/lib/utils"
import { Today } from "./today"

export function BusinessLayout() {
  const { id = "" } = useParams()
  const { setActiveBusinessId, businesses, businessesLoading } = useWorkspace()
  const business = businesses.find((b) => b.id === id)

  useEffect(() => setActiveBusinessId(id), [id, setActiveBusinessId])

  if (!businessesLoading && !businesses.some((b) => b.id === id)) {
    return (
      <EmptyState
        icon={<Building2Icon />}
        title="Business not found"
        description="It may have been removed, or it belongs to a different account."
        action={
          <Button asChild variant="outline">
            <Link to="/businesses">See all businesses</Link>
          </Button>
        }
      />
    )
  }
  // Workspace pages share one agent pane; the Agent tab is the full conversation.
  return <WorkspaceAgentProvider businessId={id} businessName={business?.name ?? "this business"}><Outlet /></WorkspaceAgentProvider>
}

/** Kept for links made before the four-area workspace: ?view= or the landing
 * preference decides between the agent and results. */
export function Overview() {
  const [params] = useSearchParams()
  const { preferences } = usePreferences()
  const requested = params.get("view")
  const view = requested === "today" || requested === "agent" ? requested : preferences.landingView
  return <Navigate to={view === "today" ? "../results" : "../agent"} replace />
}

export function AgentPage() {
  const { activeBusiness } = useWorkspace()
  const noop = useCallback(() => {}, [])
  return <AgentChat businessId={activeBusiness?.id ?? ""} businessName={activeBusiness?.name ?? "this business"} onConversationChange={noop} />
}

export function ResultsPage() {
  const { id = "", section } = useParams()
  const [params, setParams] = useSearchParams()
  const active = overviewSection(section)
  const days = Number(params.get("days")) || 30
  const setDays = (next: number) => {
    const p = new URLSearchParams(params)
    p.set("days", String(next))
    setParams(p, { replace: true })
  }
  return (
    <div className="flex w-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <div role="tablist" aria-label="Analytics section" className="flex flex-wrap items-center gap-1">
          {OVERVIEW_SECTIONS.map((sec) => {
            const on = active.key === sec.key
            const baseTo = sec.key === "summary" ? `/businesses/${id}/results` : `/businesses/${id}/results/${sec.key}`
            const to = `${baseTo}?days=${days}`
            return (
              <Link
                key={sec.key}
                to={to}
                role="tab"
                aria-selected={on}
                className={cn(
                  "inline-flex h-6 items-center rounded-[6px] px-2 text-xs transition-colors",
                  on ? "bg-foreground/[0.06] font-medium text-foreground" : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                )}
              >
                {sec.label}
              </Link>
            )
          })}
        </div>
      </div>
      {["summary", "events", "answers"].includes(active.key) ? <div role="radiogroup" aria-label="Time range" className="flex min-h-7 flex-wrap items-center gap-0.5">
        {([7, 30, 90] as const).map((d) => (
          <button
            key={d}
            type="button"
            role="radio"
            aria-checked={days === d}
            aria-label={`Last ${d} days`}
            onClick={() => setDays(d)}
            className={cn(
              "inline-flex h-7 items-center rounded-[6px] px-2.5 text-xs font-medium transition-colors",
              days === d ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-foreground/[0.04]",
            )}
          >
            {d} days
          </button>
        ))}
      </div> : null}
      <Today />
    </div>
  )
}
