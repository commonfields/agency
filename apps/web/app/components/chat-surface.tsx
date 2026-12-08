import { SparklesIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"

type Tone = "good" | "bad" | "warn" | "info" | "neutral"

interface SurfaceNode {
  type?: string
  gap?: "sm" | "md" | "lg"
  children?: string[]
  title?: string
  text?: string
  muted?: boolean
  label?: string
  value?: string | number
  hint?: string
  trend?: "up" | "down" | "flat"
  tone?: Tone
  items?: Array<{ title: string; detail?: string; tone?: Tone }>
  columns?: string[]
  rows?: string[][]
  action?: { kind?: string; prompt?: string; url?: string }
}

interface SurfaceDoc {
  title?: string
  root?: string
  nodes?: Record<string, SurfaceNode>
}

function toneVariant(tone?: Tone): "supported" | "wrong" | "partial" | "review" | "secondary" {
  if (tone === "good") return "supported"
  if (tone === "bad") return "wrong"
  if (tone === "warn") return "partial"
  if (tone === "info") return "review"
  return "secondary"
}

function toneDot(tone?: Tone): string {
  if (tone === "good") return "bg-supported"
  if (tone === "bad") return "bg-wrong"
  if (tone === "warn") return "bg-partial"
  if (tone === "info") return "bg-review"
  return "bg-muted-foreground/60"
}

function gapClass(g?: "sm" | "md" | "lg"): string {
  if (g === "sm") return "gap-1.5"
  if (g === "lg") return "gap-5"
  return "gap-3"
}

function renderNode(doc: SurfaceDoc, id: string, seen = new Set<string>()): React.ReactNode {
  if (seen.has(id)) return null
  seen.add(id)
  const n = doc.nodes?.[id]
  if (!n) return null
  const kids = (n.children ?? []).map((cid) => <div key={cid}>{renderNode(doc, cid, new Set(seen))}</div>)

  switch (n.type) {
    case "column":
      return <div className={`flex flex-col ${gapClass(n.gap)}`}>{kids}</div>
    case "row":
      return <div className={`flex flex-wrap items-start ${gapClass(n.gap)}`}>{kids}</div>
    case "card":
      return (
        <div className="space-y-2 rounded-[10px] border border-border bg-background/60 p-3">
          {n.title ? <p className="text-sm font-medium text-foreground">{n.title}</p> : null}
          {kids}
        </div>
      )
    case "heading":
      return <h4 className="text-[15px] font-medium text-foreground">{n.text ?? n.title}</h4>
    case "text":
      return <p className={n.muted ? "text-[13px] text-muted-foreground" : "text-[13px] text-foreground/90"}>{n.text}</p>
    case "metric":
      return (
        <div className="min-w-[140px] flex-1 space-y-0.5 rounded-lg bg-accent/60 px-3 py-2.5">
          <p className="text-xs text-muted-foreground">{n.label}</p>
          <div className="flex items-end gap-1.5">
            <span className="text-xl font-semibold tabular-nums text-foreground">{String(n.value ?? "")}</span>
            {n.trend === "up" ? <span className="text-sm font-medium text-supported">↑</span> : null}
            {n.trend === "down" ? <span className="text-sm font-medium text-wrong">↓</span> : null}
            {n.trend === "flat" ? <span className="text-sm font-medium text-muted-foreground">→</span> : null}
          </div>
          {n.hint ? <p className="text-xs text-muted-foreground">{n.hint}</p> : null}
        </div>
      )
    case "badge":
      return <Badge variant={toneVariant(n.tone)}>{n.text}</Badge>
    case "progress": {
      const pct = Math.max(0, Math.min(100, Math.round(Number(n.value ?? 0) * 100)))
      return (
        <div className="w-full space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-foreground">{n.label}</span>
            <span className="tabular-nums text-muted-foreground">{pct}%</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-accent">
            <div className="h-full rounded-full bg-(--chart-primary)" style={{ width: `${pct}%` }} />
          </div>
          {n.hint ? <p className="text-xs text-muted-foreground">{n.hint}</p> : null}
        </div>
      )
    }
    case "list":
      return (
        <ul className="space-y-2">
          {(n.items ?? []).map((it, idx) => (
            <li key={idx} className="flex items-start gap-2.5">
              <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${toneDot(it.tone)}`} />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] text-foreground">{it.title}</p>
                {it.detail ? <p className="text-xs text-muted-foreground">{it.detail}</p> : null}
              </div>
            </li>
          ))}
        </ul>
      )
    case "table":
      return (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-accent text-foreground">
              <tr>
                {(n.columns ?? []).map((col) => (
                  <th key={col} className="px-3 py-2 font-medium">{col}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {(n.rows ?? []).map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c} className="px-3 py-2 tabular-nums text-foreground">{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case "divider":
      return <hr className="border-border" />
    case "button":
      if (n.action?.url && /^https?:\/\//i.test(n.action.url)) {
        return (
          <Button asChild size="sm" variant="outline">
            <a href={n.action.url} target="_blank" rel="noreferrer">
              {n.label} ↗
            </a>
          </Button>
        )
      }
      return <Button size="sm">{n.label}</Button>
    default:
      return null
  }
}

/** Desktop's `surface.rs` Generated View container for ```ui blocks. */
export function ChatSurface({ raw }: { raw: string }) {
  let doc: SurfaceDoc | null = null
  try {
    const parsed = JSON.parse(raw) as SurfaceDoc
    if (parsed && typeof parsed === "object" && parsed.root && parsed.nodes) {
      doc = parsed
    }
  } catch {
    doc = null
  }
  if (!doc || !doc.root) {
    return (
      <pre className="my-2 overflow-x-auto rounded-[10px] bg-accent/60 p-3 font-mono text-xs text-foreground">
        {raw}
      </pre>
    )
  }
  return (
    <div
      role="group"
      aria-label={doc.title ?? "Generated view"}
      className="my-2 space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-(--card-shadow)"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">{doc.title ?? ""}</span>
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <SparklesIcon className="size-3" />
          Generated view
        </span>
      </div>
      {renderNode(doc, doc.root)}
    </div>
  )
}
