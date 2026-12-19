import { useState } from "react"
import { useParams } from "react-router"
import { CheckIcon, PauseIcon, PlayIcon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader, Panel, PanelHeader } from "@/components/page"
import { api } from "@/lib/api"
import { useApi } from "@/lib/use-api"

interface WorkflowSummary {
  readonly id: string
  readonly title: string
  readonly trigger: string
  readonly mode: string
  readonly steps: number
  readonly enabled: boolean
  readonly remainingRuns: number | null
  readonly nextRunAt: string | null
}

interface WorkflowRunSummary {
  readonly id: string
  readonly workflowId: string
  readonly title: string
  readonly status: string
  readonly version: number
  readonly position: number
  readonly stepCount: number
  readonly reason: string | null
  readonly lastOutput: string | null
  readonly createdAt: string
}

export function WorkflowsPage() {
  const { id = "" } = useParams()
  const [busyId, setBusyId] = useState<string | null>(null)

  const query = useApi(
    `workflows:${id}`,
    () => api<{ workflows: ReadonlyArray<WorkflowSummary>; runs: ReadonlyArray<WorkflowRunSummary> }>(`/api/businesses/${encodeURIComponent(id)}/workflows`),
    { pollMs: 15000 },
  )

  const sendWorkflowCmd = async (workflowId: string, body: Record<string, unknown>, okMsg: string) => {
    setBusyId(workflowId)
    try {
      await api(`/api/businesses/${encodeURIComponent(id)}/workflows/${encodeURIComponent(workflowId)}/commands`, {
        method: "POST",
        body: JSON.stringify(body),
      })
      toast.success(okMsg)
      await query.reload()
    } catch {
      toast.error("Workflow command failed")
    } finally {
      setBusyId(null)
    }
  }

  const sendRunCmd = async (run: WorkflowRunSummary, kind: "approve" | "reject" | "cancel") => {
    setBusyId(run.id)
    try {
      await api(`/api/businesses/${encodeURIComponent(id)}/workflows/runs/${encodeURIComponent(run.id)}/commands`, {
        method: "POST",
        body: JSON.stringify({ kind, expectedVersion: run.version }),
      })
      toast.success(`Workflow run ${kind}ed`)
      await query.reload()
    } catch {
      toast.error("Could not update workflow run")
    } finally {
      setBusyId(null)
    }
  }

  const workflows = query.data?.workflows ?? []
  const runs = query.data?.runs ?? []

  return (
    <div className="rise-in w-full space-y-5 pb-8">
      <PageHeader
        title="Workflows"
        description="Durable multi-step agent routines with explicit human review gates."
      />
      {query.loading && !query.data ? <Skeleton className="h-48 rounded-xl" /> : (
        <div className="grid gap-5 lg:grid-cols-2">
          <Panel className="overflow-hidden">
            <PanelHeader title="Saved workflows" description={`${workflows.length} configured`} />
            {workflows.length === 0 ? (
              <p className="p-5 text-xs text-muted-foreground">No workflows yet. Ask the agent to design a recurring research or campaign review workflow.</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {workflows.map(w => (
                  <li key={w.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-medium">{w.title}</p>
                        <Badge variant={w.enabled ? "supported" : "secondary"}>{w.enabled ? "Enabled" : "Paused"}</Badge>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {w.steps} steps · trigger: {w.trigger} · mode: {w.mode}
                      </p>
                    </div>
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="outline" disabled={busyId !== null} onClick={() => void sendWorkflowCmd(w.id, { kind: "run" }, "Workflow started")}>
                        <PlayIcon className="mr-1 size-3.5" />Run
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busyId !== null} onClick={() => void sendWorkflowCmd(w.id, { kind: w.enabled ? "pause" : "resume" }, w.enabled ? "Workflow paused" : "Workflow resumed")}>
                        <PauseIcon className="size-3.5" />
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel className="overflow-hidden">
            <PanelHeader title="Recent runs" description={`${runs.length} runs`} />
            {runs.length === 0 ? (
              <p className="p-5 text-xs text-muted-foreground">No workflow runs yet.</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {runs.map(r => (
                  <li key={r.id} className="space-y-2 px-5 py-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="truncate text-sm font-medium">{r.title}</p>
                      <Badge variant={r.status === "COMPLETED" ? "supported" : r.status === "FAILED" ? "wrong" : "secondary"}>{r.status}</Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">Step {Math.min(r.position + 1, r.stepCount)} of {r.stepCount} · {r.createdAt.slice(0, 10)}</p>
                    {r.lastOutput ? <p className="line-clamp-2 text-xs text-muted-foreground">{r.lastOutput}</p> : null}
                    {r.status === "WAITING_REVIEW" ? (
                      <div className="flex gap-2 pt-1">
                        <Button size="sm" disabled={busyId !== null} onClick={() => void sendRunCmd(r, "approve")}>
                          <CheckIcon className="mr-1 size-3.5" />Approve gate
                        </Button>
                        <Button size="sm" variant="outline" disabled={busyId !== null} onClick={() => void sendRunCmd(r, "reject")}>
                          <XIcon className="mr-1 size-3.5" />Reject
                        </Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </div>
  )
}
