// What the agent is doing, and what it did, as a work log — matching desktop's
// `live_trace`, `thinking_glyph`, `working_glyph`, `shimmer`, `step_tone`, and `run_trace`.
import { useEffect, useState, type ReactNode } from "react"
import { ChevronRightIcon, XIcon } from "lucide-react"
import type { AgentActivity, AgentRunEvent } from "@/lib/api"
import { toolIcon } from "@/lib/agent-tool-icon"
import { cn } from "@/lib/utils"

export type Progress = {
  readonly phase: "thinking" | "working" | "checking"
  readonly current: string | null
  readonly currentTool?: string | null
  readonly thought: string
  readonly trace: ReadonlyArray<AgentActivity>
  readonly startedAt: number
}
export const initialProgress = (): Progress => ({ phase: "thinking", current: null, currentTool: null, thought: "", trace: [], startedAt: Date.now() })

const str = (v: unknown) => (typeof v === "string" ? v : "")
export function progressOf(events: ReadonlyArray<AgentRunEvent>, current: Progress): Progress {
  let p = current
  for (const e of events) {
    if (e.type === "MODEL_REQUESTED") p = { ...p, phase: "thinking", current: null, currentTool: null, thought: "" }
    else if (e.type === "MODEL_THINKING") p = { ...p, thought: str(e.payload["text"]) }
    else if (e.type === "MODEL_STEP") {
      const thought = str(e.payload["thought"]) || p.thought
      const tools = Array.isArray(e.payload["toolCalls"]) ? e.payload["toolCalls"] : []
      p = {
        ...p,
        thought: "",
        phase: tools.length ? "working" : p.phase,
        trace: thought ? [...p.trace, { kind: "thought", text: thought, ms: Number(e.payload["elapsedMs"] ?? 0) }] : p.trace,
      }
    } else if (e.type === "TOOL_STARTED")
      p = { ...p, phase: "working", current: str(e.payload["label"]) || "Working", currentTool: str(e.payload["tool"]) || null }
    else if (e.type === "TOOL_COMPLETED" || e.type === "TOOL_FAILED")
      p = {
        ...p,
        current: null,
        currentTool: null,
        trace: [
          ...p.trace,
          { kind: "tool", tool: str(e.payload["tool"]), text: str(e.payload["summary"]), ...(e.type === "TOOL_FAILED" ? { failed: true } : {}) },
        ],
      }
    else if (e.type === "VERIFICATION" && e.payload["action"] === "REMINDED") p = { ...p, phase: "checking", current: null, currentTool: null }
  }
  return p
}

export const elapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(s / 60)
  return m === 0 ? `${s}s` : `${m}m ${String(s % 60).padStart(2, "0")}s`
}

export { toolIcon } from "@/lib/agent-tool-icon"

function useNow(live: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [live])
  return now
}

/** Desktop's `thinking_glyph`: GPU-smooth 60fps CSS orbiting glass rings + breathing halo + glint. */
export function ThinkingGlyph({ live = true }: { live?: boolean }) {
  if (!live) {
    return (
      <span aria-hidden className="inline-flex size-4 items-center justify-center text-sm leading-none text-muted-foreground">
        ∴
      </span>
    )
  }
  return (
    <span aria-hidden className="relative inline-flex size-5 shrink-0 items-center justify-center">
      <span className="think-halo absolute inset-0 rounded-full bg-[#7d6bd6]/15 dark:bg-[#b9a8ff]/20" />
      <span className="think-ring-a absolute size-[11px] rounded-full border border-foreground/70 bg-foreground/15 dark:border-white/70 dark:bg-white/15" />
      <span className="think-ring-b absolute size-[11px] rounded-full border border-foreground/55 bg-foreground/10 dark:border-white/55 dark:bg-white/10" />
      <span className="think-glint absolute size-[3px] rounded-full bg-foreground/95 dark:bg-white/95" />
    </span>
  )
}

/** Desktop's `working_glyph`: GPU-smooth 60fps CSS rotating 6-spoke neuron with pulsing violet/blue nodes. */
const SPOKES = [
  { angle: 0, len: 6.4, r: 1.45, color: "#4a2fb0", darkColor: "#a594f9", delay: "0s" },
  { angle: 62, len: 7.6, r: 1.15, color: "#3b4fd8", darkColor: "#7c8cf8", delay: "0.14s" },
  { angle: 117, len: 5.9, r: 1.45, color: "#2f1e7a", darkColor: "#8f7ff0", delay: "0.28s" },
  { angle: 183, len: 7.8, r: 1.15, color: "#3d6ef0", darkColor: "#6f9bff", delay: "0.42s" },
  { angle: 240, len: 6.5, r: 1.45, color: "#4a2fb0", darkColor: "#a594f9", delay: "0.56s" },
  { angle: 302, len: 7.2, r: 1.15, color: "#3b4fd8", darkColor: "#7c8cf8", delay: "0.70s" },
]

export function WorkingGlyph() {
  return (
    <span aria-hidden className="relative inline-flex size-5 shrink-0 items-center justify-center">
      <svg width="20" height="20" viewBox="0 0 20 20" className="work-neuron">
        {SPOKES.map((sp, i) => {
          const rad = (sp.angle * Math.PI) / 180
          const x2 = 10 + Math.cos(rad) * sp.len
          const y2 = 10 + Math.sin(rad) * sp.len
          return (
            <g key={i}>
              <line x1="10" y1="10" x2={x2} y2={y2} stroke="currentColor" strokeOpacity="0.45" strokeWidth="0.85" />
              <circle
                cx={x2}
                cy={y2}
                r={sp.r}
                fill={sp.darkColor}
                className="work-node"
                style={{ animationDelay: sp.delay }}
              />
            </g>
          )
        })}
        <circle cx="10" cy="10" r="1.35" fill="currentColor" fillOpacity="0.82" />
      </svg>
    </span>
  )
}

/** Matches Desktop's `step_tone` palette: blue (web/files), teal (analytics), amber (goals/campaigns), violet (research/helpers), rose (drafts), green (facts/checks). */
function stepToneClass(tool: string, text: string): string {
  const s = `${tool} ${text}`.toLowerCase()
  if (/research|telescope|radar|helper|agent|question|prompt|visibility|citation/.test(s)) return "text-[#7d5bbf] dark:text-[#9a7fc0]"
  if (/analytic|metric|chart|gauge|search_console|ga4|traffic|acquisition|realtime|competitor/.test(s)) return "text-[#2b8a8f] dark:text-[#4f9ea0]"
  if (/goal|campaign|brief|schedule|calendar|plan|positioning/.test(s)) return "text-[#b7832f] dark:text-[#c09358]"
  if (/draft|edit|change|write|update|wordpress|github|diff|pr/.test(s)) return "text-[#b85b72] dark:text-[#bd7d8c]"
  if (/fact|check|verify|approve|claim|truth/.test(s)) return "text-[#5d8a4a] dark:text-[#7fa36c]"
  return "text-[#4f6fe0] dark:text-[#6c84c4]"
}

/** One line on the rail: segments stop 4px short of each icon so no line runs through an icon. */
function LogRow({
  icon,
  children,
  wrap,
  first,
  last,
  className,
}: {
  icon: ReactNode
  children: ReactNode
  wrap?: boolean
  first: boolean
  last: boolean
  className?: string | undefined
}) {
  return (
    <li className={cn("relative flex min-h-7 min-w-0 gap-2 py-0.5 text-sm leading-relaxed text-muted-foreground", wrap ? "items-start" : "items-center", className)}>
      {!first ? <span aria-hidden className="pointer-events-none absolute top-0 left-[11.5px] h-1 w-px bg-border" /> : null}
      {!last ? <span aria-hidden className="pointer-events-none absolute top-6 bottom-0 left-[11.5px] w-px bg-border" /> : null}
      <span className="relative z-10 flex size-6 shrink-0 items-center justify-center">{icon}</span>
      <span className={cn("min-w-0 flex-1", wrap ? "pt-0.5" : "truncate")}>{children}</span>
    </li>
  )
}

function Step({ item, first, last, animate = false }: { item: AgentActivity; first: boolean; last: boolean; animate?: boolean }) {
  if (item.kind === "thought")
    return (
      <LogRow icon={<ThinkingGlyph live={false} />} wrap first={first} last={last} className={animate ? "step-in" : undefined}>
        <span className="line-clamp-4 whitespace-pre-wrap text-muted-foreground/80 italic">{item.text}</span>
      </LogRow>
    )
  const Icon = toolIcon(item.tool, item.text)
  return (
    <LogRow
      first={first}
      last={last}
      icon={
        item.failed ? (
          <XIcon className="size-3 text-wrong" aria-label="Not completed" />
        ) : (
          <Icon className={cn("size-3 shrink-0", stepToneClass(item.tool, item.text))} aria-hidden />
        )
      }
      className={animate ? "step-in" : undefined}
    >
      <span className={item.failed ? "text-wrong/80" : "text-foreground/80"}>{item.text}</span>
    </LogRow>
  )
}

const lastLine = (text: string) => text.trim().split("\n").filter(Boolean).at(-1)?.trim() ?? ""

/** The work log of a turn still running, matching desktop's `live_trace`. */
export function LiveTrace({ progress }: { progress: Progress }) {
  const now = useNow(true)
  const [stepsOpen, setStepsOpen] = useState(false)
  const ms = Math.max(0, now - progress.startedAt)
  const working = progress.phase !== "thinking"
  const LiveIcon = progress.phase === "working" && progress.currentTool ? toolIcon(progress.currentTool, progress.current ?? "") : null
  const doing = progress.phase === "working" && progress.current ? progress.current : null
  const headlineText = doing ?? (working ? "Working through it" : "Thinking it through")
  const liveSub = progress.phase === "checking" ? "Checking the answer is complete" : lastLine(progress.thought)
  const showSub = !doing && Boolean(liveSub) && liveSub !== "Thinking" && liveSub !== "Working"

  return (
    <div className="w-full space-y-1.5 pt-1" role="status" aria-live="polite">
      {progress.trace.length > 0 ? (
        <div>
          <button
            type="button"
            onClick={() => setStepsOpen((v) => !v)}
            aria-expanded={stepsOpen}
            className="group/steps flex h-6 items-center gap-1 rounded-md px-0.5 text-sm text-muted-foreground tabular-nums hover:text-foreground"
          >
            <span>
              {progress.trace.length} {progress.trace.length === 1 ? "step so far" : "steps so far"}
            </span>
            <ChevronRightIcon className={cn("size-3.5 shrink-0 opacity-60 transition-transform group-hover/steps:opacity-100", stepsOpen && "rotate-90")} />
          </button>
          {stepsOpen ? (
            <ul className="mt-1 flex min-w-0 flex-col pb-1" aria-label="Steps so far">
              {progress.trace.map((item, i) => (
                <Step key={i} item={item} first={i === 0} last={i === progress.trace.length - 1} animate />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="flex h-6 items-center gap-1.5">
        {working ? <WorkingGlyph /> : <ThinkingGlyph live />}
        <span className="thinking text-sm font-medium">{headlineText}</span>
        {ms >= 10_000 ? (
          <span className="text-sm tabular-nums text-muted-foreground">{elapsed(Math.floor(ms / 10_000) * 10_000)}</span>
        ) : null}
      </div>

      {showSub ? (
        <div className="flex min-h-[22px] items-center gap-2 pl-[26px] text-[13px] text-muted-foreground">
          {LiveIcon ? <LiveIcon className="size-3 shrink-0 text-muted-foreground/85" aria-hidden /> : null}
          <span className={cn("truncate", !LiveIcon && "italic")}>{liveSub}</span>
        </div>
      ) : null}
    </div>
  )
}

/** A finished turn's work log, folded into one "Worked for 12s" row above its answer. */
export function RunTrace({ activity, durationMs }: { activity: ReadonlyArray<AgentActivity>; durationMs?: number | undefined }) {
  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const toggle = () => {
    if (open) return setOpen(false)
    setMounted(true)
    requestAnimationFrame(() => requestAnimationFrame(() => setOpen(true)))
  }
  if (!activity.length) return null
  const worked = activity.some((a) => a.kind === "tool")
  const label = `${worked ? "Worked" : "Thought"}${durationMs !== undefined ? ` for ${elapsed(durationMs)}` : ""}`
  const tools = activity.filter((a) => a.kind === "tool")
  const kinds = [...new Map(tools.map((t) => [toolIcon(t.kind === "tool" ? t.tool : "", t.kind === "tool" ? t.text : ""), t])).keys()].slice(0, 4)
  return (
    <div className="w-full">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="group/worked flex h-6 items-center gap-1 rounded-md px-0.5 text-sm text-muted-foreground tabular-nums hover:text-foreground"
      >
        {label}
        {tools.length ? (
          <span className="ml-1 flex items-center gap-1 text-muted-foreground/70 [&_svg]:size-3">
            {kinds.map((Icon, i) => (
              <Icon key={i} aria-hidden />
            ))}
            <span className="text-xs">
              {tools.length} step{tools.length === 1 ? "" : "s"}
            </span>
          </span>
        ) : null}
        <ChevronRightIcon className={cn("size-3.5 shrink-0 opacity-60 transition-transform group-hover/worked:opacity-100", open && "rotate-90")} />
      </button>
      {mounted ? (
        <div className="fold" data-open={open} aria-hidden={!open} inert={!open}>
          <div>
            <ul className="mt-1 flex max-h-72 min-w-0 flex-col overflow-y-auto border-b border-border/60 pb-2" aria-label="What the agent did">
              {activity.map((item, i) => (
                <Step key={i} item={item} first={i === 0} last={i === activity.length - 1} />
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  )
}
