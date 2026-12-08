import { useState } from "react"
import { useParams } from "react-router"
import { PlayIcon, SparklesIcon } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader, Panel, PanelHeader } from "@/components/page"
import { api } from "@/lib/api"
import { useApi } from "@/lib/use-api"

interface AiSearchResponse {
  readonly brand: string
  readonly competitors: ReadonlyArray<string>
  readonly engines: ReadonlyArray<{ readonly id: string; readonly label: string; readonly model: string }>
  readonly tracking: {
    readonly enabled: boolean
    readonly running: boolean
    readonly lastRunAt: string | null
    readonly nextRunAt: string | null
    readonly prompts: ReadonlyArray<string>
  }
  readonly days: number
  readonly report: {
    readonly visibilityPct?: number
    readonly shareOfVoicePct?: number
    readonly totalAnswers?: number
    readonly brandMentions?: number
  } | null
  readonly method: string
}

export function AiSearchPage() {
  const { id = "" } = useParams()
  const [days, setDays] = useState<7 | 28 | 90>(28)
  const [starting, setStarting] = useState(false)

  const query = useApi(
    `ai-search:${id}:${days}`,
    () => api<AiSearchResponse>(`/api/businesses/${encodeURIComponent(id)}/ai-search?days=${days}`),
    { pollMs: 20000 },
  )

  const runNow = async () => {
    setStarting(true)
    try {
      await api(`/api/businesses/${encodeURIComponent(id)}/ai-search/run`, { method: "POST" })
      toast.success("AI visibility check started")
      await query.reload()
    } catch (e) {
      const tag = (e as { body?: { _tag?: string } })?.body?._tag
      toast.error(tag === "NoSubscriptionConnected" ? "Connect an AI subscription in Settings > Agent first" : "Could not start AI search run")
    } finally {
      setStarting(false)
    }
  }

  const data = query.data
  return (
    <div className="rise-in w-full space-y-5 pb-8">
      <PageHeader
        title="AI Visibility"
        description="Track how AI assistants answer buyer questions about your brand versus competitors."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {([7, 28, 90] as const).map(d => (
              <Button key={d} size="sm" variant={days === d ? "default" : "outline"} onClick={() => setDays(d)}>{d}d</Button>
            ))}
            <Button size="sm" disabled={starting || data?.tracking.running} onClick={() => void runNow()}>
              <PlayIcon className="mr-1.5 size-3.5" />{data?.tracking.running ? "Running…" : "Run check now"}
            </Button>
          </div>
        }
      />

      {query.loading && !data ? <Skeleton className="h-48 rounded-xl" /> : data ? (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-3">
            <Panel className="p-4">
              <p className="text-xs text-muted-foreground">Connected engines</p>
              <p className="mt-2 text-2xl font-semibold">{data.engines.length}</p>
              <p className="mt-1 truncate text-xs text-muted-foreground">{data.engines.map(e => e.label).join(", ") || "None connected"}</p>
            </Panel>
            <Panel className="p-4">
              <p className="text-xs text-muted-foreground">Tracked buyer prompts</p>
              <p className="mt-2 text-2xl font-semibold">{data.tracking.prompts.length}</p>
              <p className="mt-1 text-xs text-muted-foreground">{data.tracking.lastRunAt ? `Last run ${data.tracking.lastRunAt.slice(0, 10)}` : "Not run yet"}</p>
            </Panel>
            <Panel className="p-4">
              <p className="text-xs text-muted-foreground">Brand mentions ({days}d)</p>
              <p className="mt-2 text-2xl font-semibold">{data.report?.brandMentions ?? "—"}</p>
              <p className="mt-1 text-xs text-muted-foreground">{data.report?.totalAnswers ? `Across ${data.report.totalAnswers} observed answers` : "Run a check to observe answers"}</p>
            </Panel>
          </div>

          <Panel className="overflow-hidden">
            <PanelHeader title="Tracked buyer prompts" description={`Competitors tracked: ${data.competitors.join(", ") || "None configured"}`} />
            {data.tracking.prompts.length === 0 ? (
              <div className="space-y-2 p-5 text-xs text-muted-foreground">
                <SparklesIcon className="size-4" />
                <p>No tracked prompts yet. Ask the agent to discover buyer questions for your business.</p>
              </div>
            ) : (
              <ul className="divide-y divide-border/60">
                {data.tracking.prompts.map((prompt, idx) => (
                  <li key={idx} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                    <span>{prompt}</span>
                    <Badge variant="outline">Tracked</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <p className="text-xs text-muted-foreground">{data.method}</p>
        </div>
      ) : null}
    </div>
  )
}
