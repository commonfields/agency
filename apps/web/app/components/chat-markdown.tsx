// Agent answers as formatted Markdown (GFM), with safe links, syntax highlighting,
// and ```chart blocks rendered as in-app visuals. Streaming and fresh replies use
// @pierre/words fade-in instead of word-by-word slicing.
import "@pierre/words/styles.css"
import pierreDark from "@pierre/highlights/themes/pierre-dark"
import pierreLight from "@pierre/highlights/themes/pierre-light"
import { createHighlightsPlugin } from "@pierre/words/highlights"
import { Markdown, defaultUrlTransform, type Components } from "@pierre/words/react"
import { Fragment, memo, useMemo, useState, useSyncExternalStore } from "react"
import { CheckIcon, CopyIcon, Maximize2Icon, RotateCcwIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react"
import { ChatVisual } from "@/components/chat-visual"
import { ChatSurface } from "@/components/chat-surface"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { cn } from "@/lib/utils"

const CHART_OPEN = "```chart\n"
const UI_OPEN = "```ui\n"
const MERMAID_OPEN = "```mermaid\n"
const LINK =
  ' class="font-medium text-primary-ink underline decoration-primary-ink/30 underline-offset-2 hover:decoration-primary-ink" target="_blank" rel="noopener noreferrer"'

const urlTransform = (url: string, key: "href" | "src") => {
  const safe = defaultUrlTransform(url)
  if (safe == null || safe === "") return safe
  if (key === "href" && !/^(https?:|mailto:)/i.test(safe)) return undefined
  if (key === "src") return undefined
  return safe
}

const wordsComponents: Components = {
  a: (html) => {
    if (!html.includes('href="')) return html.replace(/^<a\b[^>]*>/, "<span>").replace(/<\/a>\s*$/, "</span>")
    return html.replace("<a ", `<a${LINK} `)
  },
  table: (html) => `<div class="my-3 overflow-x-auto rounded-[10px] bg-card shadow-(--card-shadow)">${html}</div>`,
}

type Segment =
  | { kind: "md"; text: string }
  | { kind: "chart"; raw: string; open: boolean }
  | { kind: "ui"; raw: string; open: boolean }
  | { kind: "mermaid"; raw: string; open: boolean }

/** Split markdown around ```chart, ```ui, and ```mermaid fences so visuals render natively. */
export function splitChartFences(text: string): Segment[] {
  const out: Segment[] = []
  let i = 0
  const markers: ReadonlyArray<{ open: string; kind: "chart" | "ui" | "mermaid" }> = [
    { open: CHART_OPEN, kind: "chart" },
    { open: UI_OPEN, kind: "ui" },
    { open: MERMAID_OPEN, kind: "mermaid" },
  ]
  for (;;) {
    let at = -1
    let kind: "chart" | "ui" | "mermaid" = "chart"
    let openLen = 0
    for (const m of markers) {
      const idx = text.indexOf(m.open, i)
      if (idx !== -1 && (at === -1 || idx < at)) {
        at = idx
        kind = m.kind
        openLen = m.open.length
      }
    }
    if (at === -1) {
      if (i < text.length) out.push({ kind: "md", text: text.slice(i) })
      break
    }
    if (at > i) out.push({ kind: "md", text: text.slice(i, at) })
    const body = at + openLen
    const close = text.indexOf("\n```", body)
    if (close === -1) {
      out.push({ kind, raw: text.slice(body), open: true })
      break
    }
    out.push({ kind, raw: text.slice(body, close), open: false })
    i = close + 4
  }
  return out.length ? out : [{ kind: "md", text }]
}

/** Zoomable Mermaid diagram block + modal viewer matching Desktop's diagram popup. */
function MermaidBlock({ raw }: { raw: string }) {
  const [open, setOpen] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [copied, setCopied] = useState(false)
  const lines = raw.trim().split("\n").filter(Boolean)
  const firstLine = lines[0]?.trim() ?? "diagram"

  const copySource = () => {
    void navigator.clipboard?.writeText(raw)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }

  return (
    <>
      <div className="my-3 overflow-hidden rounded-[12px] border border-border bg-card shadow-(--card-shadow)">
        <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <span className="size-1.5 rounded-full bg-(--chart-primary)" />
            <span>Mermaid diagram</span>
            <span className="font-mono text-[11px] opacity-75">({firstLine})</span>
          </div>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon-sm" onClick={copySource} aria-label="Copy Mermaid source">
              {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" onClick={() => { setZoom(1); setOpen(true) }} aria-label="Zoom diagram">
              <Maximize2Icon className="size-3.5" />
            </Button>
          </div>
        </div>
        <pre className="max-h-72 overflow-auto bg-muted/30 p-3.5 font-mono text-xs leading-relaxed text-foreground">
          <code>{raw.trim()}</code>
        </pre>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-[820px]">
          <DialogHeader className="flex-row items-center justify-between space-y-0 pr-6">
            <DialogTitle className="text-sm font-medium">Mermaid diagram</DialogTitle>
            <div className="flex items-center gap-1">
              <Button type="button" variant="outline" size="icon-sm" onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))} aria-label="Zoom out">
                <ZoomOutIcon className="size-3.5" />
              </Button>
              <span className="w-12 text-center text-xs tabular-nums text-muted-foreground">{Math.round(zoom * 100)}%</span>
              <Button type="button" variant="outline" size="icon-sm" onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))} aria-label="Zoom in">
                <ZoomInIcon className="size-3.5" />
              </Button>
              <Button type="button" variant="outline" size="icon-sm" onClick={() => setZoom(1)} aria-label="Reset zoom">
                <RotateCcwIcon className="size-3.5" />
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={copySource} className="ml-1">
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-muted/25 p-5">
            <pre
              className="origin-top-left font-mono text-xs leading-relaxed text-foreground transition-transform"
              style={{ transform: `scale(${zoom})` }}
            >
              <code>{raw.trim()}</code>
            </pre>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

const subscribeDark = (onStore: () => void) => {
  const root = document.documentElement
  const obs = new MutationObserver(onStore)
  obs.observe(root, { attributes: true, attributeFilter: ["class"] })
  return () => obs.disconnect()
}
const darkSnapshot = () => document.documentElement.classList.contains("dark")
const darkServer = () => false

const codePlugins = new Map<boolean, ReturnType<typeof createHighlightsPlugin>>()
const codePlugin = (dark: boolean) => {
  let p = codePlugins.get(dark)
  if (!p) {
    p = createHighlightsPlugin({ theme: dark ? pierreDark : pierreLight })
    codePlugins.set(dark, p)
  }
  return p
}

export const ChatMarkdown = memo(function ChatMarkdown({
  text,
  className,
  live = false,
  reveal = false,
  onRevealEnd,
}: {
  text: string
  className?: string
  live?: boolean
  /** Fade in a complete reply (fresh agent message). */
  reveal?: boolean
  onRevealEnd?: () => void
}) {
  const dark = useSyncExternalStore(subscribeDark, darkSnapshot, darkServer)
  const plugins = useMemo(() => ({ code: codePlugin(dark) }), [dark])
  const segments = useMemo(() => splitChartFences(text), [text])
  const animating = live || reveal
  const animated = animating ? ({ animation: "fadeIn", duration: 180 } as const) : false

  return (
    <div className={cn("chat-markdown min-w-0 text-base leading-relaxed break-words", className)}>
      {segments.map((seg, i) =>
        seg.kind === "chart" ? (
          <ChatVisual key={i} raw={seg.raw} live={live && seg.open} />
        ) : seg.kind === "ui" ? (
          <ChatSurface key={i} raw={seg.raw} />
        ) : seg.kind === "mermaid" ? (
          <MermaidBlock key={i} raw={seg.raw} />
        ) : seg.text ? (
          <Markdown
            key={i}
            mode={live ? "streaming" : "static"}
            isAnimating={animating}
            animated={animated}
            parseIncompleteMarkdown={live}
            lineNumbers={false}
            controls={false}
            components={wordsComponents}
            plugins={plugins}
            urlTransform={urlTransform}
            disallowedElements={["img"]}
            {...(reveal && !live && onRevealEnd ? { onAnimationEnd: onRevealEnd } : {})}
          >
            {seg.text}
          </Markdown>
        ) : (
          <Fragment key={i} />
        ),
      )}
    </div>
  )
})