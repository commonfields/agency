import { useEffect, useState, type PointerEvent as ReactPointerEvent } from "react"
import { useNavigate } from "react-router"
import {
  CornerDownLeftIcon,
  FolderIcon,
  GitCompareArrowsIcon,
  GlobeIcon,
  Maximize2Icon,
  MessagesSquareIcon,
  Minimize2Icon,
  PanelRightIcon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react"
import { NavAnalyticsIcon, NavCampaignsIcon } from "@/components/desktop-icons"
import { AgentChat } from "@/components/agent-chat"
import { ServiceStatusPanel } from "@/components/service-status-panel"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { api } from "@/lib/api"
import { useWorkspace } from "@/lib/workspace"
import { cn } from "@/lib/utils"
import { ResultsPage } from "@/routes/business"
import { CampaignsPage } from "@/routes/campaign-progress"
import { LibraryPage } from "@/routes/library"

export type SidePanelTab =
  | "launcher"
  | "browser"
  | "agent-browser"
  | "changes"
  | "files"
  | "analytics"
  | "campaigns"
  | "chat"

interface LaunchItem {
  readonly id: Exclude<SidePanelTab, "launcher">
  readonly name: string
  readonly about: string
  readonly icon: typeof GlobeIcon | typeof NavAnalyticsIcon
  readonly needsBusiness?: boolean
}

const LAUNCH_ITEMS: ReadonlyArray<LaunchItem> = [
  { id: "browser", name: "Browser", about: "Websites and the chat's landing pages", icon: GlobeIcon },
  { id: "agent-browser", name: "Agent browser", about: "Watch research, take control, and approve exact browser actions", icon: GlobeIcon },
  { id: "changes", name: "Changes", about: "What the agent changed, version by version", icon: GitCompareArrowsIcon },
  { id: "files", name: "Files", about: "Pages, drafts and documents from this chat", icon: FolderIcon },
  { id: "analytics", name: "Analytics", about: "The business's numbers beside the chat", icon: NavAnalyticsIcon, needsBusiness: true },
  { id: "campaigns", name: "Campaigns", about: "Briefs, deliverables and results beside the chat", icon: NavCampaignsIcon, needsBusiness: true },
  { id: "chat", name: "Side chat", about: "The same agent chat as the main session", icon: MessagesSquareIcon },
]

const TAB_META: Record<SidePanelTab, { label: string; icon: typeof GlobeIcon | typeof NavAnalyticsIcon }> = {
  launcher: { label: "New tab", icon: PlusIcon },
  browser: { label: "Browser", icon: GlobeIcon },
  "agent-browser": { label: "Agent browser", icon: GlobeIcon },
  changes: { label: "Changes", icon: GitCompareArrowsIcon },
  files: { label: "Files", icon: FolderIcon },
  analytics: { label: "Analytics", icon: NavAnalyticsIcon },
  campaigns: { label: "Campaigns", icon: NavCampaignsIcon },
  chat: { label: "Side chat", icon: MessagesSquareIcon },
}

export function SidePanel({
  open,
  wide,
  onToggleWide,
  onClose,
}: {
  open: boolean
  wide: boolean
  onToggleWide: () => void
  onClose: () => void
}) {
  const { activeBusiness } = useWorkspace()
  const navigate = useNavigate()
  const [tabs, setTabs] = useState<SidePanelTab[]>(["launcher"])
  const [activeTab, setActiveTab] = useState<SidePanelTab>("launcher")
  const [widthPx, setWidthPx] = useState(480)
  const [dragging, setDragging] = useState(false)
  const [browserUrl, setBrowserUrl] = useState(() => activeBusiness?.websiteUrl ?? "https://")
  const [loadedUrl, setLoadedUrl] = useState(() => activeBusiness?.websiteUrl ?? "")

  if (!open) return null

  const openTab = (tab: SidePanelTab) => {
    setTabs((prev) => {
      if (tab === "launcher") {
        return prev.includes("launcher") ? prev : [...prev, "launcher"]
      }
      const withoutLauncher = prev.filter((t) => t !== "launcher")
      return withoutLauncher.includes(tab) ? withoutLauncher : [...withoutLauncher, tab]
    })
    setActiveTab(tab)
  }

  const closeTab = (tab: SidePanelTab) => {
    const next = tabs.filter((t) => t !== tab)
    if (next.length === 0) {
      onClose()
      return
    }
    setTabs(next)
    if (activeTab === tab) {
      setActiveTab(next[next.length - 1]!)
    }
  }

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = widthPx
    setDragging(true)
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(360, Math.min(920, startW + (startX - ev.clientX)))
      setWidthPx(next)
    }
    const onUp = () => {
      setDragging(false)
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", onUp)
    }
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", onUp)
  }

  const openBrowserUrl = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) return
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    setBrowserUrl(normalized)
    setLoadedUrl(normalized)
  }

  return (
    <div
      style={wide ? undefined : { width: widthPx }}
      className={cn(
        "relative hidden shrink-0 p-2.5 lg:flex",
        wide && "flex-1",
        dragging && "select-none",
      )}
    >
      {!wide ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize side panel"
          onPointerDown={startResize}
          className="absolute inset-y-2 -left-1 z-20 w-2 cursor-col-resize touch-none"
        />
      ) : null}
      <aside
        aria-label="Side panel"
        className="flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-[10px] border border-border bg-background shadow-(--control-shadow)"
      >
        {/* Desktop 48px tab strip — level with main header, no bottom divider */}
        <div className="flex h-12 shrink-0 items-center gap-1 px-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto" role="tablist" aria-label="Panel tabs">
            {tabs.map((tab) => {
              const meta = TAB_META[tab]
              const Icon = meta.icon
              const isActive = tab === activeTab
              return (
                <div
                  key={tab}
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveTab(tab)}
                  className={cn(
                    "flex h-7 max-w-[200px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] text-xs transition-colors",
                    isActive
                      ? "bg-accent pl-2 pr-1 font-medium text-foreground shadow-(--control-shadow)"
                      : "px-2 text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                  )}
                >
                  <Icon className="size-3.5 shrink-0" />
                  <span className="truncate">{meta.label}</span>
                  {isActive ? (
                    <button
                      type="button"
                      aria-label={`Close ${meta.label}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        closeTab(tab)
                      }}
                      className="flex size-[18px] items-center justify-center rounded-[5px] text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                    >
                      <XIcon className="size-3" />
                    </button>
                  ) : null}
                </div>
              )
            })}
            {activeTab !== "launcher" ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="size-7 shrink-0"
                    aria-label="New tab"
                    onClick={() => openTab("launcher")}
                  >
                    <PlusIcon className="size-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">New tab</TooltipContent>
              </Tooltip>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {activeTab === "chat" ? (
              <button
                type="button"
                onClick={() => {
                  closeTab("chat")
                  navigate(activeBusiness ? `/businesses/${activeBusiness.id}/agent` : "/agent")
                }}
                className="h-7 rounded-[6px] px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
              >
                Open as main chat
              </button>
            ) : null}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-7"
                  aria-label={wide ? "Restore panel width" : "Expand panel"}
                  onClick={onToggleWide}
                >
                  {wide ? <Minimize2Icon className="size-3.5" /> : <Maximize2Icon className="size-3.5" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{wide ? "Restore panel width" : "Expand panel"}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-7"
                  aria-label="Collapse panel (⌥⌘B)"
                  onClick={onClose}
                >
                  <PanelRightIcon className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Collapse panel (⌥⌘B)</TooltipContent>
            </Tooltip>
          </div>
        </div>

        {/* Body matching desktop `side.rs` */}
        <div className="min-h-0 flex-1 overflow-hidden">
          {activeTab === "launcher" ? (
            <div className="h-full overflow-y-auto px-6 pt-[18vh] pb-8">
              <div className="mx-auto flex w-full max-w-[360px] flex-col gap-0.5">
                {LAUNCH_ITEMS.map((item) => {
                  const Icon = item.icon
                  const disabled = Boolean(item.needsBusiness && !activeBusiness)
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={disabled}
                      title={`${item.name}: ${item.about}`}
                      onClick={() => openTab(item.id)}
                      className="group flex h-11 w-full items-center gap-3 rounded-[8px] pr-3.5 pl-2.5 text-left transition-[background-color,box-shadow] hover:bg-accent hover:shadow-(--control-shadow) disabled:pointer-events-none disabled:opacity-40"
                    >
                      <Icon className="size-4 shrink-0 text-foreground transition-colors group-hover:text-primary-ink" />
                      <span className="truncate text-xs font-medium text-foreground">{item.name}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ) : activeTab === "chat" ? (
            <div className="h-full overflow-hidden">
              <AgentChat
                businessId={activeBusiness?.id ?? null}
                businessName={activeBusiness?.name ?? "General chat"}
              />
            </div>
          ) : activeTab === "campaigns" ? (
            <div className="flex h-full min-h-0 flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                <CampaignsPage />
              </div>
              <div className="h-px shrink-0 bg-border" />
              <div className="h-[320px] shrink-0 overflow-hidden bg-background">
                <AgentChat
                  businessId={activeBusiness?.id ?? null}
                  businessName={activeBusiness?.name ?? "General chat"}
                />
              </div>
            </div>
          ) : activeTab === "analytics" ? (
            <div className="h-full overflow-y-auto px-5 py-3">
              <ResultsPage />
            </div>
          ) : activeTab === "files" ? (
            <div className="h-full overflow-y-auto px-4 py-3">
              <LibraryPage />
            </div>
          ) : activeTab === "agent-browser" ? (
            <div className="h-full space-y-4 overflow-y-auto p-4">
              <ServiceStatusPanel />
              <p className="text-xs leading-relaxed text-muted-foreground">
                Live browser sessions controlled by the agent appear here while active.
              </p>
            </div>
          ) : activeTab === "browser" ? (
            <div className="flex h-full flex-col">
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  openBrowserUrl(browserUrl)
                }}
                className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-2"
              >
                <input
                  type="text"
                  value={browserUrl}
                  onChange={(e) => setBrowserUrl(e.target.value)}
                  placeholder="Enter a website URL…"
                  className="h-8 min-w-0 flex-1 rounded-md border border-border bg-card px-2.5 text-xs text-foreground outline-none focus:border-ring"
                />
                <Button type="submit" size="sm" variant="outline" className="h-8 px-2.5 text-xs">
                  <RefreshCwIcon className="size-3.5" />
                </Button>
              </form>
              {loadedUrl ? (
                <div className="relative flex min-h-0 flex-1 flex-col">
                  <iframe
                    src={loadedUrl}
                    title="Side panel browser"
                    className="min-h-0 w-full flex-1 bg-white"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                  />
                  <SideBrowserQuickAsk
                    url={loadedUrl}
                    onSend={(prompt) => {
                      openTab("chat")
                      if (activeBusiness) {
                        navigate(`/businesses/${activeBusiness.id}/agent?prompt=${encodeURIComponent(prompt)}`)
                      }
                    }}
                  />
                </div>
              ) : (
                <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">
                  Enter a URL above to view a website or landing page beside your workspace.
                </div>
              )}
            </div>
          ) : (
            <SideChangesView businessId={activeBusiness?.id ?? null} />
          )}
        </div>
      </aside>
    </div>
  )
}

function SideBrowserQuickAsk({ url, onSend }: { url: string; onSend: (prompt: string) => void }) {
  const [text, setText] = useState("")
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!text.trim()) return
        onSend(`Regarding ${url}: ${text.trim()}`)
        setText("")
      }}
      className="pointer-events-auto absolute inset-x-3 bottom-3 flex items-center gap-2 rounded-[26px] border border-border bg-card/95 px-3 py-1.5 shadow-lg backdrop-blur"
    >
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Ask for a change to this page"
        className="h-7 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
      />
      <button
        type="submit"
        disabled={!text.trim()}
        aria-label="Send"
        className="flex size-7 items-center justify-center rounded-full bg-foreground/10 text-foreground/85 hover:bg-foreground/16 disabled:opacity-40"
      >
        <CornerDownLeftIcon className="size-3.5" />
      </button>
    </form>
  )
}

type DiffLine = { kind: "same" | "add" | "del"; text: string }

function computeLineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n")
  const b = after.split("\n")
  const m = a.length
  const n = b.length
  // Cap DP table for very large files; fall back to simple prefix/suffix comparison.
  if (m * n > 250_000) {
    return [
      ...a.map((text): DiffLine => ({ kind: "del", text })),
      ...b.map((text): DiffLine => ({ kind: "add", text })),
    ]
  }
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? 1 + dp[i + 1]![j + 1]! : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! })
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "del", text: a[i]! })
      i++
    } else {
      out.push({ kind: "add", text: b[j]! })
      j++
    }
  }
  while (i < m) out.push({ kind: "del", text: a[i++]! })
  while (j < n) out.push({ kind: "add", text: b[j++]! })
  return out
}

function SideChangesView({ businessId }: { businessId: string | null }) {
  const [items, setItems] = useState<Array<{ id: string; title: string; version: number; kind: string; content?: string }>>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<"diff" | "content">("diff")
  const [detail, setDetail] = useState<{ current: string; previous: string | null; prevVersion: number | null } | null>(null)

  useEffect(() => {
    if (!businessId) return
    let alive = true
    void api<{ artifacts?: Array<{ id: string; title: string; version: number; kind: string; content?: string }> }>(
      `/api/businesses/${encodeURIComponent(businessId)}/artifacts`,
    )
      .then((res) => {
        if (!alive) return
        const list = res.artifacts ?? []
        setItems(list)
        setSelectedId(list[0]?.id ?? null)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [businessId])

  const selected = items.find((a) => a.id === selectedId) ?? items[0] ?? null

  useEffect(() => {
    if (!businessId || !selected) {
      setDetail(null)
      return
    }
    let alive = true
    void api<{ artifact?: { content?: string; version?: number }; versions?: Array<{ version: number; content?: string }> }>(
      `/api/businesses/${encodeURIComponent(businessId)}/artifacts/${encodeURIComponent(selected.id)}`,
    )
      .then((res) => {
        if (!alive) return
        const versions = [...(res.versions ?? [])].sort((a, b) => b.version - a.version)
        const current = res.artifact?.content ?? versions[0]?.content ?? selected.content ?? ""
        const prev = versions.length > 1 ? versions[1] : null
        setDetail({ current, previous: prev?.content ?? null, prevVersion: prev?.version ?? null })
      })
      .catch(() => {
        if (alive) setDetail({ current: selected.content ?? "", previous: null, prevVersion: null })
      })
    return () => { alive = false }
  }, [businessId, selected])

  if (items.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
        No changes yet. When the agent edits a page or a draft in this chat, what changed shows here.
      </div>
    )
  }

  const diffLines = detail && detail.previous !== null ? computeLineDiff(detail.previous, detail.current) : null
  const addedCount = diffLines ? diffLines.filter((l) => l.kind === "add").length : 0
  const removedCount = diffLines ? diffLines.filter((l) => l.kind === "del").length : 0

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex flex-wrap gap-1.5 border-b border-border/60 p-3">
        {items.map((a) => (
          <button
            key={a.id}
            type="button"
            onClick={() => setSelectedId(a.id)}
            className={cn(
              "inline-flex h-6.5 max-w-[220px] items-center gap-1.5 rounded-full border border-border px-2.5 text-xs transition-colors",
              selected?.id === a.id ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/50",
            )}
          >
            <span className="truncate">{a.title || "Untitled"}</span>
            <span className="text-[11px] text-muted-foreground">v{a.version}</span>
          </button>
        ))}
      </div>
      {diffLines ? (
        <div className="flex items-center justify-between gap-2 border-b border-border/60 px-4 py-2 text-xs">
          <div className="flex items-center gap-2 text-muted-foreground">
            <span>v{detail?.prevVersion} → v{selected?.version}</span>
            <span className="font-mono text-supported">+{addedCount}</span>
            <span className="font-mono text-wrong">-{removedCount}</span>
          </div>
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setViewMode("diff")}
              className={cn("rounded px-2 py-0.5", viewMode === "diff" ? "bg-card font-medium text-foreground shadow-xs" : "text-muted-foreground")}
            >
              Diff
            </button>
            <button
              type="button"
              onClick={() => setViewMode("content")}
              className={cn("rounded px-2 py-0.5", viewMode === "content" ? "bg-card font-medium text-foreground shadow-xs" : "text-muted-foreground")}
            >
              Content
            </button>
          </div>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {diffLines && viewMode === "diff" ? (
          <div className="overflow-hidden rounded-lg border border-border bg-card font-mono text-xs leading-relaxed">
            {diffLines.map((line, idx) => (
              <div
                key={idx}
                className={cn(
                  "flex gap-2 px-3 py-0.5 whitespace-pre-wrap break-words",
                  line.kind === "add" && "bg-supported-soft/70 text-foreground",
                  line.kind === "del" && "bg-wrong-soft/70 text-foreground/80 line-through",
                  line.kind === "same" && "text-muted-foreground",
                )}
              >
                <span className="w-3 shrink-0 select-none text-center opacity-70">
                  {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                </span>
                <span className="min-w-0 flex-1">{line.text || " "}</span>
              </div>
            ))}
          </div>
        ) : (
          <pre className="whitespace-pre-wrap rounded-lg border border-border bg-card p-3 font-mono text-xs leading-relaxed text-foreground">
            {detail?.current || selected?.content || "Select a saved artifact version above to inspect its contents."}
          </pre>
        )}
      </div>
    </div>
  )
}
