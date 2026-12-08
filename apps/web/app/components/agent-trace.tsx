// What the agent is doing, and what it did, as a work log — matching desktop's
// `live_trace`, `thinking_glyph`, `working_glyph`, `shimmer`, and `run_trace`.
import { useEffect, useState, type ReactNode } from "react"
import { ChevronRightIcon, XIcon } from "lucide-react"
import type { AgentActivity, AgentRunEvent } from "@/lib/api"
import { toolIcon } from "@/lib/agent-tool-icon"
import { cn } from "@/lib/utils"

export type Progress = {
  readonly phase: "thinking" | "working" | "checking"
  /** The tool running now, as a present-tense label. */
  readonly current: string | null
  /** The tool running now, by name, for its icon. */
  readonly currentTool?: string | null
  /** The model's reasoning in the step under way, as it streams. */
  readonly thought: string
  /** Finished steps, oldest first: reasoning and tool results. */
  readonly trace: ReadonlyArray<AgentActivity>
  readonly startedAt: number
}
export const initialProgress = (): Progress => ({ phase: "thinking", current: null, currentTool: null, thought: "", trace: [], startedAt: Date.now() })

const str = (v: unknown) => (typeof v === "string" ? v : "")
/** Folds journal events into the live trace. */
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

/** "12s", "1m 05s". */
export const elapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(s / 60)
  return m === 0 ? `${s}s` : `${m}m ${String(s % 60).padStart(2, "0")}s`
}

export { toolIcon } from "@/lib/agent-tool-icon"

function useReducedMotion() {
  const [reduce, setReduce] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    const check = () => setReduce(mq.matches || document.documentElement.hasAttribute("data-reduce-motion"))
    check()
    mq.addEventListener("change", check)
    return () => mq.removeEventListener("change", check)
  }, [])
  return reduce
}

function useClock(live: boolean, stepMs = 50) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    const id = window.setInterval(() => setNow(Date.now()), stepMs)
    return () => window.clearInterval(id)
  }, [live, stepMs])
  return now
}

/** Desktop's `thinking_glyph`: two soft glass rings orbiting on opposite phases with a lavender halo and glint. */
export function ThinkingGlyph({ live = true }: { live?: boolean }) {
  const reduce = useReducedMotion()
  const now = useClock(live && !reduce, 60)
  if (!live) {
    return (
      <span aria-hidden className="inline-flex size-4 items-center justify-center text-sm leading-none text-muted-foreground">
        ∴
      </span>
    )
  }
  const secs = reduce ? 0 : (now % 60000) / 1000
  const c = 10
  const ring = 11
  const orbit = (phase: number) => {
    const a = secs * 1.7 + phase
    return { x: c + 2.6 * Math.cos(a) - ring / 2, y: c + 2.6 * Math.sin(a * 0.9) - ring / 2 }
  }
  const a = orbit(0)
  const b = orbit(Math.PI)
  const glintX = (a.x + b.x) / 2 + ring / 2 - 1.5
  const glintY = (a.y + b.y) / 2 + ring / 2 - 1.5

  return (
    <span aria-hidden className="relative inline-flex size-5 shrink-0 items-center justify-center">
      <span
        className="absolute inset-0 rounded-full bg-[#7d6bd6]/15 dark:bg-[#b9a8ff]/20"
        style={reduce ? undefined : { animation: "status-pulse 2.6s ease-in-out infinite" }}
      />
      <span
        className="absolute rounded-full border border-foreground/70 bg-foreground/15 dark:border-white/70 dark:bg-white/15"
        style={{ width: ring, height: ring, left: a.x, top: a.y }}
      />
      <span
        className="absolute rounded-full border border-foreground/55 bg-foreground/10 dark:border-white/55 dark:bg-white/10"
        style={{ width: ring, height: ring, left: b.x, top: b.y }}
      />
      <span
        className="absolute size-[3px] rounded-full bg-foreground/95 dark:bg-white/95"
        style={{ left: glintX, top: glintY }}
      />
    </span>
  )
}

/** Desktop's `working_glyph`: 6-spoke rotating neuron with violet and blue pulsing nodes. */
const SPOKE_ANGLES = [0, 1.08, 2.04, 3.19, 4.18, 5.26]
const SPOKE_BASES = [6.2, 7.6, 5.8, 7.9, 6.4, 7.2]
const SPOKE_SPEEDS = [1.9, 2.5, 2.1, 1.7, 2.8, 2.2]
const SPOKE_TONES = ["#4a2fb0", "#3b4fd8", "#2f1e7a", "#3d6ef0", "#7c8cf8", "#8f7ff0"]

export function WorkingGlyph() {
  const reduce = useReducedMotion()
  const now = useClock(!reduce, 60)
  const secs = reduce ? 0 : (now % 60000) / 1000
  const c = 10

  return (
    <span aria-hidden className="relative inline-flex size-5 shrink-0 items-center justify-center">
      <svg width="20" height="20" viewBox="0 0 20 20" style={{ transform: `rotate(${secs * 32}deg)` }}>
        {SPOKE_ANGLES.map((angle, i) => {
          const base = SPOKE_BASES[i]!
          const speed = SPOKE_SPEEDS[i]!
          const len = base * (1 + 0.22 * Math.sin(secs * speed + i))
          const x2 = c + Math.cos(angle) * len
          const y2 = c + Math.sin(angle) * len
          const r = i % 2 === 0 ? 1.45 : 1.15
          const op = reduce ? 0.9 : 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(secs * 4.2 + i * 0.8))
          return (
            <g key={i}>
              <line x1={c} y1={c} x2={x2} y2={y2} stroke="currentColor" strokeOpacity="0.45" strokeWidth="0.8" />
              <circle cx={x2} cy={y2} r={r} fill={SPOKE_TONES[i]} fillOpacity={op} />
            </g>
          )
        })}
        <circle cx={c} cy={c} r="1.35" fill="currentColor" fillOpacity="0.82" />
      </svg>
    </span>
  )
}

/** Desktop's `shimmer`: smooth wave opacity shimmer across characters. */
function ShimmerText({ text }: { text: string }) {
  const reduce = useReducedMotion()
  if (reduce) return <span className="text-sm font-medium text-foreground/82">{text}</span>
  return <span className="thinking text-sm font-medium">{text}</span>
}

function LogRow({ icon, children, wrap, node = false, className }: { icon: ReactNode; children: ReactNode; wrap?: boolean; node?: boolean; className?: string | undefined }) {
  return (
    <li className={cn("relative flex min-h-7 min-w-0 gap-2 py-0.5 text-sm leading-relaxed text-muted-foreground", wrap ? "items-start" : "items-center", className)}>
      <span className={cn("relative z-10 flex size-6 shrink-0 items-center justify-center", node && "rounded-full bg-background text-foreground/70 shadow-(--control-shadow)")}>{icon}</span>
      <span className={cn("min-w-0 flex-1", wrap ? "pt-0.5" : "truncate")}>{children}</span>
    </li>
  )
}

const RAIL = "relative flex min-w-0 flex-col before:absolute before:top-3 before:bottom-3 before:left-[11.5px] before:w-px before:bg-border"

function Step({ item, animate = false }: { item: AgentActivity; animate?: boolean }) {
  if (item.kind === "thought")
    return (
      <LogRow icon={<ThinkingGlyph live={false} />} wrap className={animate ? "step-in" : undefined}>
        <span className="line-clamp-4 whitespace-pre-wrap text-muted-foreground/80 italic">{item.text}</span>
      </LogRow>
    )
  const Icon = toolIcon(item.tool, item.text)
  return (
    <LogRow
      icon={item.failed ? <XIcon className="size-3 text-wrong" aria-label="Not completed" /> : <Icon className="size-3 shrink-0 text-(--chart-primary)" aria-hidden />}
      className={animate ? "step-in" : undefined}
    >
      <span className={item.failed ? "text-wrong/80" : "text-foreground/80"}>{item.text}</span>
    </LogRow>
  )
}

const lastLine = (text: string) => text.trim().split("\n").filter(Boolean).at(-1)?.trim() ?? ""

/** The work log of a turn still running, matching desktop's `live_trace`. */
export function LiveTrace({ progress }: { progress: Progress }) {
  const now = useClock(true, 1000)
  const [stepsOpen, setStepsOpen] = useState(false)
  const ms = Math.max(0, now - progress.startedAt)
  const working = progress.phase !== "thinking"
  const LiveIcon = progress.phase === "working" && progress.currentTool ? toolIcon(progress.currentTool, progress.current ?? "") : null
  const doing = progress.phase === "working" && progress.current ? progress.current : null
  const headlineText = doing ?? (working ? "Working through it" : "Thinking it through")
  const liveSub = progress.phase === "checking" ? "Checking the answer is complete" : lastLine(progress.thought)
  const showSub = !doing && Boolean(liveSub) && liveSub !== "Thinking" && liveSub !== "Working"

  return (
    <div className="w-full space-y-1 pt-1" role="status" aria-live="polite">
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
            <ul className={cn(RAIL, "mt-1 max-h-60 overflow-y-auto pb-1")} aria-label="Steps so far">
              {progress.trace.map((item, i) => (
                <Step key={i} item={item} animate />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="flex h-6 items-center gap-1.5">
        {working ? <WorkingGlyph /> : <ThinkingGlyph live />}
        <ShimmerText text={headlineText} />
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
            <ul className={cn(RAIL, "mt-1 max-h-72 overflow-y-auto border-b border-border/60 pb-2")} aria-label="What the agent did">
              {activity.map((item, i) => (
                <Step key={i} item={item} />
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  )
}
