import { ActivityIcon, RefreshCwIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Panel, PanelHeader } from "@/components/page"
import { api } from "@/lib/api"
import { useApi } from "@/lib/use-api"

interface SystemStatus {
  readonly agentWorker?: { readonly live: boolean; readonly queued: number; readonly running: number }
  readonly browserHost?: { readonly live: boolean; readonly queued: number; readonly running: number }
}

export function ServiceStatusPanel() {
  const status = useApi("system-status", () => api<SystemStatus>("/api/system/status"), { pollMs: 15000 })
  const d = status.data
  return (
    <Panel className="overflow-hidden">
      <PanelHeader
        title="Runtime & Private Services"
        description="Live status of the standalone agent worker and private browser host"
      >
        <Button size="sm" variant="outline" onClick={() => void status.reload()}>
          <RefreshCwIcon className="mr-1.5 size-3.5" />Refresh
        </Button>
      </PanelHeader>
      <div className="grid gap-3 p-4 sm:grid-cols-2">
        <div className="flex items-center justify-between rounded-lg border border-border/60 p-3">
          <div>
            <p className="flex items-center gap-1.5 text-xs font-medium"><ActivityIcon className="size-3.5" />Agent request worker</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{d?.agentWorker ? `${d.agentWorker.running} running · ${d.agentWorker.queued} queued` : "Checking…"}</p>
          </div>
          <Badge variant={d?.agentWorker?.live ? "supported" : "secondary"}>{d?.agentWorker?.live ? "Live" : "Idle"}</Badge>
        </div>
        <div className="flex items-center justify-between rounded-lg border border-border/60 p-3">
          <div>
            <p className="flex items-center gap-1.5 text-xs font-medium"><ActivityIcon className="size-3.5" />Private browser host</p>
            <p className="mt-0.5 text-xs text-muted-foreground">{d?.browserHost ? `${d.browserHost.running} running · ${d.browserHost.queued} queued` : "Checking…"}</p>
          </div>
          <Badge variant={d?.browserHost?.live ? "supported" : "secondary"}>{d?.browserHost?.live ? "Live" : "Offline"}</Badge>
        </div>
      </div>
    </Panel>
  )
}
