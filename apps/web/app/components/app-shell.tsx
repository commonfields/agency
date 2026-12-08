import { createContext, lazy, Suspense, useContext, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import { Link, Outlet, useLocation, useMatch, useNavigate } from "react-router"
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  ListFilterIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  PanelRightIcon,
  SearchIcon,
} from "lucide-react"
import {
  NavAiIcon,
  NavAnalyticsIcon,
  NavCampaignsIcon,
  NavChannelsIcon,
  NavHomeIcon,
  NavInboxIcon,
  NavUgcIcon,
} from "@/components/desktop-icons"
import { Button } from "@/components/ui/button"
import { BusinessLogo } from "@/components/business-logo"
import { BusinessPickerDialog } from "@/components/business-picker-dialog"
import { NewChatDialog } from "@/components/new-chat-dialog"

const SidePanel = lazy(() => import("@/components/side-panel").then((m) => ({ default: m.SidePanel })))
import { CommandPaletteProvider, useCommandPalette } from "@/components/command-palette"
import { HeaderSlotContext } from "@/components/page"
import { sectionTitles } from "@/lib/nav"
import { overviewSection } from "@/lib/overview-navigation"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Separator } from "@/components/ui/separator"
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useSettings } from "@/components/settings-dialog"
import { rememberedEmail, usePreferences } from "@/lib/preferences"
import { Agent, DECISIONS_CHANGED, Decisions, api } from "@/lib/api"
import { toast } from "sonner"
import { relativeTime } from "@/lib/format"
import { ChatActivityProvider, chatPath, notifyAgentChats, useAgentChats, useArchivedChats, type MergedChat } from "@/lib/agent-chats"
import { ProviderLogo } from "@/components/provider-logo"
import { cn } from "@/lib/utils"
import { useWorkspace } from "@/lib/workspace"
import { PageFade } from "@/components/motion"
import { ErrorBoundary } from "@/components/error-boundary"

type SidebarState = { collapsed: boolean; inSheet: boolean }
const SidebarStateContext = createContext<SidebarState>({ collapsed: false, inSheet: false })

// Lets page content (e.g. an agent chat) adjust the shell: hide the header's
// breadcrumbs, take the full height to lay out its own scrolling panes
// (workspace), use the full width of any screen instead of the 1400px column
// (wide), or collapse the sidebar for as long as it needs the room (focus; it
// comes back as it was). Pages turn these off when they unmount.
const ChromeContext = createContext<{ setMinimal: (v: boolean) => void; setWorkspace: (v: boolean) => void; setWide: (v: boolean) => void; setFocus: (v: boolean) => void }>({
  setMinimal: () => undefined,
  setWorkspace: () => undefined,
  setWide: () => undefined,
  setFocus: () => undefined,
})
export const useChrome = () => useContext(ChromeContext)

// Where a page can put a pane that sits on the canvas beside the content
// panel, the way the sidebar does (the client page's agent chat). The page
// says whether it is open with setPane so narrow screens can give it the room.
const PaneSlotContext = createContext<{ slot: HTMLElement | null; setPane: (v: boolean) => void }>({
  slot: null,
  setPane: () => undefined,
})
export const usePaneSlot = () => useContext(PaneSlotContext)

// A layer over the whole content panel, header included, for a card that
// floats on top of the page (a helper session opened from the agent chat).
const OverlaySlotContext = createContext<HTMLElement | null>(null)
export const useOverlaySlot = () => useContext(OverlaySlotContext)

const COLLAPSED_KEY = "openrecord:sidebar-collapsed"
const WIDTH_KEY = "openrecord:sidebar-width"

// The unchanged default width (w-64), and the resizable bounds. Minimum lets
// the "Chats" list still be readable; maximum keeps the panel agreeable.
const DEFAULT_WIDTH = 256
const MIN_WIDTH = 224
const MAX_WIDTH = 448

const clampWidth = (w: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(w)))

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY) === "1"
  } catch {
    return false
  }
}

function readWidth(): number {
  try {
    const raw = window.localStorage.getItem(WIDTH_KEY)
    const n = raw === null ? NaN : clampWidth(Number(raw))
    if (Number.isFinite(n)) return n
  } catch {
    // Convenience only.
  }
  return DEFAULT_WIDTH
}

// The sidebar's two dropdown menus — the business switcher and the account
// menu — share one look: a wide rounded float. SIDEBAR_MENU_CONTENT sizes and
// shapes the panel; SIDEBAR_MENU_ITEM is handed to each item so hover works
// like the "Start a new chat" rows: bg-accent plus the control shadow.
export function AppShell() {
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [width, setWidth] = useState(readWidth)
  const [dragging, setDragging] = useState(false)
  const [aside, setAside] = useState<HTMLElement | null>(null)
  const dragOrigin = useRef({ x: 0, width: 0 })
  const [mobileOpen, setMobileOpen] = useState(false)
  const [sidebarPeek, setSidebarPeek] = useState(false)
  const [sideOpen, setSideOpen] = useState(false)
  const [sideWide, setSideWide] = useState(false)
  const [minimal, setMinimal] = useState(false)
  const [workspace, setWorkspace] = useState(false)
  const [wide, setWide] = useState(false)
  const [focus, setFocus] = useState(false)
  // While focused the sidebar is collapsed unless the user opens it again; the
  // saved preference is left untouched.
  const [focusSidebar, setFocusSidebar] = useState(false)
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null)
  const [paneSlot, setPaneSlot] = useState<HTMLElement | null>(null)
  const [overlaySlot, setOverlaySlot] = useState<HTMLElement | null>(null)
  const [pane, setPane] = useState(false)
  const paneContext = useMemo(() => ({ slot: paneSlot, setPane }), [paneSlot])
  const location = useLocation()
  // Match Results' full-width layout on the business and client lists and
  // throughout Work navigation, including evidence tool detail pages.
  const fullWidthPage = ["/approvals", "/businesses", "/clients", "/usage"].includes(location.pathname) || /^\/businesses\/[^/]+\/(results|channels|work|search|issues|representations|truth|checks|assay|facts)(\/|$)/.test(location.pathname)
  const chrome = useMemo(() => ({ setMinimal, setWorkspace, setWide, setFocus }), [])
  const sidebarCollapsed = focus ? !focusSidebar : collapsed
  const toggleSidebar = () => (focus ? setFocusSidebar((v) => !v) : setCollapsed((c) => !c))

  useEffect(() => {
    if (!focus) setFocusSidebar(false)
  }, [focus])

  useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0")
    } catch {
      // Convenience only.
    }
  }, [collapsed])

  useEffect(() => {
    try {
      window.localStorage.setItem(WIDTH_KEY, String(width))
    } catch {
      // Convenience only.
    }
  }, [width])

  // Resizing follows the pointer from a setPointerCapture on the handle, so
  // it keeps tracking when the pointer leaves the strip. Double-clicking the
  // handle restores the default width.
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragOrigin.current = { x: e.clientX, width: aside?.offsetWidth ?? width }
    setDragging(true)
  }
  const resize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    setWidth(clampWidth(dragOrigin.current.width + e.clientX - dragOrigin.current.x))
  }
  const endResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    e.currentTarget.releasePointerCapture(e.pointerId)
    setDragging(false)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "b" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        if (e.altKey) setSideOpen((v) => !v)
        else toggleSidebarRef.current()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  const toggleSidebarRef = useRef(toggleSidebar)
  toggleSidebarRef.current = toggleSidebar

  useEffect(() => setMobileOpen(false), [location.pathname])

  return (
    <ChatActivityProvider>
    <ChromeContext.Provider value={chrome}>
    <PaneSlotContext.Provider value={paneContext}>
    <OverlaySlotContext.Provider value={overlaySlot}>
    <HeaderSlotContext.Provider value={headerSlot}>
    <CommandPaletteProvider>
    <div className={cn("relative flex h-svh overflow-hidden bg-sidebar", dragging && "cursor-col-resize select-none")}>
      {sidebarCollapsed ? (
        <>
          <div
            onMouseEnter={() => setSidebarPeek(true)}
            className="fixed inset-y-0 left-0 z-40 hidden w-2.5 md:block"
            aria-hidden
          />
          {sidebarPeek ? (
            <div
              onMouseLeave={() => setSidebarPeek(false)}
              style={{ width }}
              className="fixed inset-y-2 left-2 z-50 hidden flex-col overflow-hidden rounded-[12px] border border-border bg-sidebar text-sidebar-foreground shadow-2xl md:flex"
            >
              <SidebarStateContext.Provider value={{ collapsed: false, inSheet: false }}>
                <SidebarBody onToggleSidebar={() => { setSidebarPeek(false); toggleSidebar() }} />
              </SidebarStateContext.Provider>
            </div>
          ) : null}
        </>
      ) : null}
      <aside
        data-collapsed={sidebarCollapsed}
        ref={setAside}
        style={sidebarCollapsed ? undefined : { width }}
        className={cn(
          "relative hidden h-svh shrink-0 flex-col bg-sidebar text-sidebar-foreground md:flex",
          !dragging && "transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]",
          sidebarCollapsed && "md:hidden",
        )}
      >
        <SidebarStateContext.Provider value={{ collapsed: sidebarCollapsed, inSheet: false }}>
          <SidebarBody onToggleSidebar={toggleSidebar} />
        </SidebarStateContext.Provider>
        {/* Drag to resize; double-click restores the default width */}
        {sidebarCollapsed ? null : (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            onPointerDown={startResize}
            onPointerMove={resize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={() => setWidth(DEFAULT_WIDTH)}
            className="absolute inset-y-0 right-0 z-20 -mr-1.5 w-2 cursor-col-resize touch-none"
          />
        )}
      </aside>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent className="text-sidebar-foreground">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SheetDescription className="sr-only">Switch business and move between sections</SheetDescription>
          <SidebarStateContext.Provider value={{ collapsed: false, inSheet: true }}>
            <SidebarBody />
          </SidebarStateContext.Provider>
        </SheetContent>
      </Sheet>

      {/* Content sits on the sidebar-colored canvas as an inset, rounded panel
          that scrolls on its own, so the chrome reads as one layer below it.
          A page's pane (the agent chat) shares the canvas, left of the panel. */}
      <div className="@container flex min-w-0 flex-1">
      <div ref={setPaneSlot} className="contents" />
      <div
        className={cn(
          "relative flex min-w-0 flex-1 flex-col py-2.5",
          sidebarCollapsed ? "pl-2.5" : "pl-2.5 md:pl-0",
          sideOpen ? "pr-0" : "pr-2.5",
          pane && "max-lg:hidden",
          sideOpen && sideWide && "hidden lg:hidden",
        )}
      >
        <div ref={setOverlaySlot} className="pointer-events-none absolute inset-0 z-30 flex justify-end p-2.5 md:pl-0 [&>*]:pointer-events-auto" />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px] border border-border bg-background shadow-(--control-shadow)">
        <header className="flex h-12 shrink-0 items-center gap-2 px-3 lg:px-5">
          <Button variant="ghost" size="icon-sm" className="md:hidden" onClick={() => setMobileOpen(true)} aria-label="Open navigation">
            <PanelLeftIcon />
          </Button>
          {sidebarCollapsed ? (
            <div className="hidden items-center gap-0.5 md:flex">
              <CollapsedSearchButton />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={toggleSidebar}
                    aria-label="Expand sidebar (⌘B)"
                  >
                    <PanelLeftIcon className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">Expand sidebar (⌘B)</TooltipContent>
              </Tooltip>
            </div>
          ) : null}
          {minimal ? null : (
            <>
              {sidebarCollapsed ? <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" /> : null}
              <Breadcrumbs />
            </>
          )}
          <div ref={setHeaderSlot} className="ml-auto flex shrink-0 items-center gap-2 [&_[data-slot=button]]:h-8 [&_[data-slot=button]]:px-2.5 [&_[data-slot=button]]:text-xs [&_[data-slot=button]_svg]:size-3.5" />
          {!sideOpen ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="hidden lg:inline-flex"
                  onClick={() => setSideOpen(true)}
                  aria-label="Open panel (⌥⌘B)"
                >
                  <PanelRightIcon className="size-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">Open panel (⌥⌘B)</TooltipContent>
            </Tooltip>
          ) : null}
        </header>
        <main className={cn("relative min-h-0 flex-1", workspace ? "overflow-hidden" : "overflow-y-auto")}>
          {/* Pages cross-fade as you move between them; the chat inside a page does not animate in. */}
          <PageFade id={location.pathname} className={cn("flex w-full flex-col", workspace ? "h-full" : cn("mx-auto min-h-full px-4 pt-6 pb-10 sm:px-6 lg:px-10 lg:pt-8", !wide && !fullWidthPage && "max-w-[1400px]"))}>
            <ErrorBoundary resetKey={location.pathname}>
              <Outlet />
            </ErrorBoundary>
          </PageFade>
        </main>
        </div>
      </div>
      {sideOpen ? (
        <Suspense fallback={null}>
          <SidePanel
            open={sideOpen}
            wide={sideWide}
            onToggleWide={() => setSideWide((v) => !v)}
            onClose={() => { setSideOpen(false); setSideWide(false) }}
          />
        </Suspense>
      ) : null}
      </div>
    </div>
    </CommandPaletteProvider>
    </HeaderSlotContext.Provider>
    </OverlaySlotContext.Provider>
    </PaneSlotContext.Provider>
    </ChromeContext.Provider>
    </ChatActivityProvider>
  )
}

function SidebarBody({ onToggleSidebar }: { onToggleSidebar?: () => void }) {
  const { collapsed } = useContext(SidebarStateContext)
  const { activeBusiness, overview, businesses } = useWorkspace()
  const { open } = useCommandPalette()
  const base = activeBusiness ? `/businesses/${activeBusiness.id}` : null
  const { preferences } = usePreferences()
  const attention = overview && preferences.showIssueCount ? Number(overview.needs_attention) + Number(overview.unreviewed) : 0
  const pathname = useLocation().pathname
  const general = pathname === "/agent"
  const waiting = useWaitingCount(pathname, activeBusiness?.id ?? null)
  const [archived, setArchived] = useState(false)
  const [chatFilter, setChatFilter] = useState<string | null>(null)
  const [chatStatus, setChatStatus] = useState<"ACTIVE" | "UNREAD" | "SNOOZED">(() => {
    try {
      const saved = window.localStorage.getItem("openrecord:chat-status-filter")
      if (saved === "UNREAD" || saved === "SNOOZED") return saved
    } catch {
      // ignore
    }
    return "ACTIVE"
  })
  const changeChatStatus = (next: "ACTIVE" | "UNREAD" | "SNOOZED") => {
    setChatStatus(next)
    try {
      window.localStorage.setItem("openrecord:chat-status-filter", next)
    } catch {
      // ignore
    }
  }

  return (
    <>
      <div className={cn("flex shrink-0 items-center gap-1 pt-2", collapsed ? "flex-col px-1.5" : "px-2")}>
        <div className={cn("min-w-0", !collapsed && "flex-1")}>
          {general ? <div className="px-2 py-2 text-sm text-muted-foreground">{collapsed ? <MessagesSquareIcon className="size-4" /> : "General chat"}</div> : <BusinessSwitcher />}
        </div>
        {!collapsed ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <SearchButton onOpen={open} />
            {onToggleSidebar ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button type="button" variant="ghost" size="icon-sm" onClick={onToggleSidebar} aria-label="Collapse sidebar (⌘B)" className="hover:shadow-(--control-shadow)">
                    <PanelLeftIcon className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right">Collapse sidebar (⌘B)</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        ) : (
          <SearchButton onOpen={open} />
        )}
      </div>

      <nav className={cn("flex flex-1 flex-col gap-5 overflow-y-auto py-4", collapsed ? "px-1.5" : "px-2")}>
        <div className="flex flex-col gap-px">
          <SidebarLink to={base ? `${base}/home` : "/agent"} icon={<NavHomeIcon />} label="Home" end />
          {base ? <>
            <SidebarLink to={`${base}/campaigns`} icon={<NavCampaignsIcon />} label="Campaigns" />
            <SidebarLink to={`${base}/results`} icon={<NavAnalyticsIcon />} label="Overview" end />
            <SidebarLink to={`${base}/channels`} icon={<NavChannelsIcon />} label="Channels" />
            {!collapsed ? (
              <details className="pt-1" open={pathname.startsWith(`${base}/ugc`) || pathname.startsWith(`${base}/issues`) || pathname.startsWith(`${base}/prospects`) || pathname.startsWith(`${base}/ai-search`)}>
                <summary className="flex h-7 cursor-pointer list-none items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground">
                  <ChevronRightIcon className="size-3 transition-transform [[open]>summary>&]:rotate-90" />
                  More tools
                </summary>
                <div className="mt-0.5 space-y-px">
                  <SidebarLink to={`${base}/ai-search`} icon={<NavAiIcon />} label="AI Reach" count={attention} />
                  <SidebarLink to={`${base}/ugc`} icon={<NavUgcIcon />} label="Library" />
                  <SidebarLink to={`${base}/prospects`} icon={<NavCampaignsIcon />} label="Prospects" />
                </div>
              </details>
            ) : null}
          </> : null}
        </div>
        <div className="flex flex-col gap-1">
          {!collapsed ? (
            <div className="flex items-center justify-between px-2 pb-0.5">
              <span className="text-xs font-medium text-muted-foreground">Chats</span>
              <div className="flex items-center gap-0.5">
                <ChatFilterButton businesses={businesses} filter={chatFilter} onChange={setChatFilter} status={chatStatus} onStatusChange={changeChatStatus} />
                <ArchiveToggle on={archived} onToggle={() => setArchived(v => !v)} />
                <NewChatDialog />
              </div>
            </div>
          ) : null}
          <ChatHistory archived={archived} filter={chatFilter} status={chatStatus} onLeaveArchive={() => setArchived(false)} />
        </div>
      </nav>

      <div className={cn("flex shrink-0 items-center justify-between gap-1 py-2", collapsed ? "flex-col px-1.5" : "px-2")}>
        <AccountMenu />
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              to={base ? `${base}/inbox` : "/approvals"}
              aria-label={waiting > 0 ? `Inbox, ${waiting} waiting` : "Inbox"}
              className={cn(
                "relative flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground",
                (pathname.endsWith("/inbox") || pathname === "/approvals") && "bg-sidebar-accent text-foreground",
              )}
            >
              <NavInboxIcon className="size-5" />
              {waiting > 0 ? (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-medium text-white">
                  {waiting > 99 ? "99+" : waiting}
                </span>
              ) : null}
            </Link>
          </TooltipTrigger>
          <TooltipContent side="right">Inbox{waiting > 0 ? ` (${waiting})` : ""}</TooltipContent>
        </Tooltip>
      </div>
    </>
  )
}

// Saved agent conversations, newest first. Each opens where it was held: a
// client's record with the agent beside it, or the business's agent view.
const CHATS_SHOWN = 6

// One history row, in both sidebar sizes: the business's mark, the chat's
// title over where it is and when it last moved (or that it is working), and
// the logos of the providers that answered on the right. On hover the row
// makes room beside the logos for its archive button.
export function ChatItem({ c, active, grouped = false }: { c: MergedChat; active: boolean; grouped?: boolean }) {
  const providers = [...new Set([...(c.providers ?? []), ...(c.providerTag ? [c.providerTag] : [])])]
  const now = c.providerTag ?? providers.at(-1)
  const shown = [...providers.filter(p => p !== now), ...(now ? [now] : [])].slice(-3)
  return (
    <span className="flex w-full min-w-0 items-center gap-2.5">
      {grouped ? null : <ChatAvatar name={c.businessId === null ? null : c.businessName} businessId={c.businessId} />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn("truncate text-[0.8125rem] leading-5", active && "font-medium")}>{c.title || "New chat"}</span>
        {c.working ? (
          <span role="status" className="flex items-center gap-1.5 text-[0.6875rem] leading-4 text-sky-600 dark:text-sky-300/80">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-sky-500 motion-safe:animate-[status-pulse_2s_infinite] dark:bg-sky-300/80" />
            Working
          </span>
        ) : (
          <span className="truncate text-[0.6875rem] leading-4 text-muted-foreground">
            {grouped ? (c.draft ? "not saved" : relativeTime(c.updatedAt)) : `${c.businessName}, ${c.draft ? "not saved" : relativeTime(c.updatedAt)}`}
          </span>
        )}
      </span>
      {shown.length ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="flex shrink-0 items-center gap-1" role="img" aria-label={`Providers: ${shown.join(", ")}`}>
              {shown.map(p => <ProviderLogo key={p} bare provider={p} className="size-3.5" />)}
            </span>
          </TooltipTrigger>
          <TooltipContent side="right">{shown.length > 1 ? `Models used here: ${shown.join(", ")}` : c.working ? "This provider is answering" : "Provider used for the last reply"}</TooltipContent>
        </Tooltip>
      ) : null}
    </span>
  )
}

// The business's mark, or a chat glyph for a general chat, sized for a
// two-line row.
function ChatAvatar({ name, businessId }: { name: string | null; businessId: string | null }) {
  const { businesses } = useWorkspace()
  const biz = businessId ? businesses.find((b) => b.id === businessId) : null
  if (name) return <BusinessLogo name={name} websiteUrl={biz?.websiteUrl} iconUrl={biz?.iconUrl} size={24} />
  return (
    <span className="flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-sidebar-accent text-muted-foreground">
      <MessagesSquareIcon className="size-3.5" />
    </span>
  )
}

function ArchiveToggle({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  const label = on ? "Back to chats" : "Archived chats"
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" onClick={onToggle} aria-pressed={on} aria-label={label}
          className={cn("hover:shadow-(--control-shadow)", on && "bg-sidebar-accent text-sidebar-accent-foreground shadow-(--control-shadow)")}>
          <ArchiveIcon className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}

// Narrows the chat history to one business; the funnel is lit while a
// filter is on. Businesses are read straight from the workspace, so the
// menu mirrors the switcher.
function ChatFilterButton({ businesses, filter, onChange, status, onStatusChange }: {
  businesses: ReadonlyArray<{ id: string; name: string; websiteUrl?: string | null; iconUrl?: string | null }>
  filter: string | null
  onChange: (id: string | null) => void
  status: "ACTIVE" | "UNREAD" | "SNOOZED"
  onStatusChange: (s: "ACTIVE" | "UNREAD" | "SNOOZED") => void
}) {
  const active = businesses.find(b => b.id === filter)
  const isFiltered = Boolean(active) || status !== "ACTIVE"
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Filter chats"
              className={cn("hover:shadow-(--control-shadow)", isFiltered && "bg-sidebar-accent text-sidebar-accent-foreground shadow-(--control-shadow)")}>
              <ListFilterIcon className="size-4" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">
          {active ? `Filtered to ${active.name}` : status !== "ACTIVE" ? `Showing ${status.toLowerCase()} chats` : "Filter chats"}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" side="bottom" sideOffset={8} className="w-56 rounded-xl p-1.5 shadow-(--float-shadow-strong)">
        <DropdownMenuLabel className="text-[0.625rem] font-medium text-muted-foreground">Status</DropdownMenuLabel>
        {(
          [
            { key: "ACTIVE", label: "Active" },
            { key: "UNREAD", label: "Unread" },
            { key: "SNOOZED", label: "Snoozed" },
          ] as const
        ).map((item) => (
          <DropdownMenuItem key={item.key} className="rounded-md" onSelect={() => onStatusChange(item.key)}>
            <span>{item.label}</span>
            {status === item.key ? <CheckIcon className="ml-auto text-foreground" /> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[0.625rem] font-medium text-muted-foreground">Business</DropdownMenuLabel>
        <DropdownMenuItem className="rounded-md" onSelect={() => onChange(null)}>
          <span className="flex size-6 items-center justify-center"><MessagesSquareIcon className="size-3.5 text-muted-foreground" /></span>
          All chats
          {filter === null ? <CheckIcon className="ml-auto text-foreground" /> : null}
        </DropdownMenuItem>
        {businesses.length ? <DropdownMenuSeparator /> : null}
        {businesses.map(b => (
          <DropdownMenuItem key={b.id} className="rounded-md" onSelect={() => onChange(b.id)}>
            <BusinessLogo name={b.name} websiteUrl={b.websiteUrl} iconUrl={b.iconUrl} size={18} />
            <span className="min-w-0 truncate">{b.name}</span>
            {filter === b.id ? <CheckIcon className="ml-auto text-foreground" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// Archives a chat the person is done with, or brings it back, with Undo.
function useArchive() {
  return (c: MergedChat, archived: boolean) => {
    const run = (value: boolean) => Agent.archive(c.id, value).then(notifyAgentChats)
    void run(archived).then(
      () => toast(archived ? "Chat archived" : "Chat restored", { action: { label: "Undo", onClick: () => { void run(!archived).catch(() => toast.error("Couldn't undo. Try again.")) } } }),
      () => toast.error(archived ? "Couldn't archive the chat. Try again." : "Couldn't restore the chat. Try again."),
    )
  }
}

function ChatRow({
  c,
  active,
  archived,
  grouped = false,
  draggable = false,
  dropHighlight = false,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  c: MergedChat
  active: boolean
  archived: boolean
  grouped?: boolean
  draggable?: boolean
  dropHighlight?: boolean
  onDragStart?: () => void
  onDragOver?: (e: React.DragEvent) => void
  onDragLeave?: () => void
  onDrop?: (e: React.DragEvent) => void
}) {
  const archive = useArchive()
  const label = archived ? "Restore chat" : "Archive chat"
  const organize = (kind: "READ" | "UNREAD" | "SNOOZE" | "WAKE", durationMinutes?: number) => {
    void api("/api/chat-workspace/commands", {
      method: "POST",
      body: JSON.stringify({ kind, conversationId: c.id, ...(durationMinutes ? { durationMinutes } : {}) }),
    }).then(
      () => {
        notifyAgentChats()
        toast.success(
          kind === "UNREAD"
            ? "Marked as unread"
            : kind === "READ"
              ? "Marked as read"
              : kind === "SNOOZE"
                ? "Chat snoozed"
                : "Chat shown now",
        )
      },
      () => toast.error("Could not update chat organization"),
    )
  }
  return (
    <div
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn("group/chat relative", dropHighlight && "border-t-2 border-primary-ink")}
    >
      <Link
        to={chatPath(c)}
        aria-current={active ? "page" : undefined}
        title={`${c.title || "Untitled chat"}, ${c.businessName}`}
        className={cn(
          "flex rounded-lg py-1.5 pr-2 outline-none transition-[background-color,padding] duration-200 group-hover/chat:pr-14 group-focus-within/chat:pr-14 hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring",
          grouped ? "pl-[26px]" : "pl-2",
          active && "bg-sidebar-accent text-sidebar-accent-foreground shadow-(--control-shadow)",
        )}
      >
        <ChatItem c={c} active={active} grouped={grouped} />
      </Link>
      {!archived ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Chat organization actions"
              className="absolute top-1/2 right-7 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-sidebar/80 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/chat:opacity-100"
            >
              <MoreHorizontalIcon className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start" className="w-56 rounded-xl p-1.5 shadow-(--float-shadow-strong)">
            <DropdownMenuLabel className="text-[0.625rem] font-medium text-muted-foreground">Organize chat</DropdownMenuLabel>
            <DropdownMenuItem className="rounded-md" onSelect={() => organize("UNREAD")}>Mark as unread</DropdownMenuItem>
            <DropdownMenuItem className="rounded-md" onSelect={() => organize("READ")}>Mark as read</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="rounded-md" onSelect={() => organize("SNOOZE", 60)}>
              <CalendarClockIcon className="size-3.5 text-muted-foreground" />Snooze for 1 hour
            </DropdownMenuItem>
            <DropdownMenuItem className="rounded-md" onSelect={() => organize("SNOOZE", 240)}>
              <CalendarClockIcon className="size-3.5 text-muted-foreground" />Snooze for 4 hours
            </DropdownMenuItem>
            <DropdownMenuItem className="rounded-md" onSelect={() => organize("SNOOZE", 1440)}>
              <CalendarClockIcon className="size-3.5 text-muted-foreground" />Snooze for 1 day
            </DropdownMenuItem>
            <DropdownMenuItem className="rounded-md" onSelect={() => organize("WAKE")}>Show now</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" aria-label={label} onClick={() => archive(c, !archived)}
            className="absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-sidebar/80 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/chat:opacity-100">
            {archived ? <ArchiveRestoreIcon className="size-3.5" /> : <ArchiveIcon className="size-3.5" />}
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">{label}</TooltipContent>
      </Tooltip>
    </div>
  )
}

function ChatHistory({ archived, filter, status, onLeaveArchive }: { archived: boolean; filter: string | null; status: "ACTIVE" | "UNREAD" | "SNOOZED"; onLeaveArchive: () => void }) {
  const { collapsed } = useContext(SidebarStateContext)
  // Helper sessions open from the chat that started them, so the history lists only the person's own chats.
  const live = useAgentChats()?.filter(c => !c.parentSessionId) ?? null
  const stored = useArchivedChats(archived)
  const old = useMemo(() => stored?.map((c): MergedChat => ({ ...c, working: false, draft: false })) ?? null, [stored])
  const [statusIds, setStatusIds] = useState<Set<string> | null>(null)
  useEffect(() => {
    if (archived || status === "ACTIVE") {
      setStatusIds(null)
      return
    }
    let alive = true
    void api<{ conversations?: Array<{ id?: string; conversationId?: string }> }>(`/api/chat-workspace?status=${status}`)
      .then((res) => {
        if (!alive) return
        const ids = new Set<string>()
        for (const row of res?.conversations ?? []) {
          const id = row.id ?? row.conversationId
          if (id) ids.add(id)
        }
        setStatusIds(ids)
      })
      .catch(() => {
        if (alive) setStatusIds(new Set())
      })
    return () => { alive = false }
  }, [archived, status, live])

  const [customOrder, setCustomOrder] = useState<Record<string, string[]>>(() => {
    try {
      const raw = window.localStorage.getItem("openrecord:chat-order")
      return raw ? (JSON.parse(raw) as Record<string, string[]>) : {}
    } catch {
      return {}
    }
  })
  const [dragState, setDragState] = useState<{ groupKey: string; chatId: string } | null>(null)
  const [dropTarget, setDropTarget] = useState<{ groupKey: string; chatId: string } | null>(null)

  const chats = archived ? old : live
  const statusFiltered = !archived && status !== "ACTIVE" && statusIds !== null
    ? (chats ?? []).filter((c) => statusIds.has(c.id))
    : chats
  // With a business filter on, chats that don't belong to that business drop
  // out of the list and every count the header shows.
  const list = (filter != null ? (statusFiltered ?? []).filter(c => c.businessId === filter) : statusFiltered) ?? null
  const location = useLocation()
  const { businesses } = useWorkspace()
  const [all, setAll] = useState(false)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [expandedLists, setExpandedLists] = useState<Record<string, boolean>>({})
  const grouped = !archived && filter === null

  const groups = useMemo(() => {
    if (!grouped || !list) return []
    const buckets = new Map<string, MergedChat[]>()
    for (const c of list) {
      const k = c.businessId ?? "_general"
      const arr = buckets.get(k) ?? []
      arr.push(c)
      buckets.set(k, arr)
    }
    const sortGroup = (key: string, arr: MergedChat[]) => {
      const order = customOrder[key]
      if (!order?.length) return arr
      const rank = new Map(order.map((id, idx) => [id, idx]))
      return [...arr].sort((a, b) => (rank.get(a.id) ?? 9999) - (rank.get(b.id) ?? 9999))
    }
    const out: Array<{ key: string; name: string; businessId: string | null; chats: MergedChat[] }> = []
    for (const b of businesses) {
      const arr = buckets.get(b.id)
      if (arr?.length) {
        out.push({ key: b.id, name: b.name, businessId: b.id, chats: sortGroup(b.id, arr) })
        buckets.delete(b.id)
      }
    }
    const gen = buckets.get("_general")
    if (gen?.length) {
      out.push({ key: "_general", name: "General chat", businessId: null, chats: sortGroup("_general", gen) })
      buckets.delete("_general")
    }
    for (const [k, arr] of buckets.entries()) {
      out.push({ key: k, name: arr[0]?.businessName || k, businessId: k === "_general" ? null : k, chats: sortGroup(k, arr) })
    }
    return out
  }, [grouped, list, businesses, customOrder])

  const reorderInGroup = (groupKey: string, groupChats: MergedChat[], draggedId: string, targetId: string) => {
    if (draggedId === targetId) return
    const ids = groupChats.map((c) => c.id).filter((id) => id !== draggedId)
    const targetIdx = ids.indexOf(targetId)
    if (targetIdx === -1) return
    ids.splice(targetIdx, 0, draggedId)
    const next = { ...customOrder, [groupKey]: ids }
    setCustomOrder(next)
    try {
      window.localStorage.setItem("openrecord:chat-order", JSON.stringify(next))
    } catch {
      // ignore
    }
  }
  const here = (path: string) => {
    const [pathname, search] = path.split("?")
    return location.pathname === pathname && new URLSearchParams(location.search).get("chat") === new URLSearchParams(search).get("chat")
  }
  const empty = archived
    ? "No archived chats. Archive a chat you are done with to keep this list short."
    : status === "UNREAD"
      ? "No unread chats."
      : status === "SNOOZED"
        ? "No snoozed chats."
        : "No chats yet. Open a business and ask its agent."

  if (collapsed) {
    return (
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger
              aria-label={archived ? "Archived chats" : "Chats"}
              className="flex h-7 w-9 items-center justify-center rounded-md text-muted-foreground outline-none transition-[background-color,box-shadow] hover:bg-sidebar-accent/70 hover:shadow-(--control-shadow) hover:text-sidebar-accent-foreground data-[state=open]:bg-sidebar-accent data-[state=open]:shadow-(--control-shadow) [&_svg]:size-3.5"
            >
              {archived ? <ArchiveIcon /> : <MessagesSquareIcon />}
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="right">{archived ? "Archived chats" : "Chats"}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent side="right" align="start" className="w-72 rounded-xl p-1.5 shadow-(--float-shadow-strong)">
          <DropdownMenuLabel className="text-[0.625rem] font-medium text-muted-foreground">{archived ? "Archived" : "Chats"}</DropdownMenuLabel>
          {list?.length ? list.map((c) => (
            <DropdownMenuItem key={c.id} asChild className="rounded-md">
              <Link to={chatPath(c)} className="flex items-center">
                <ChatItem c={c} active={here(chatPath(c))} />
              </Link>
            </DropdownMenuItem>
          )) : (
            <p className="px-2 py-1.5 text-[0.6875rem] text-muted-foreground">{empty}</p>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  const shown = all || archived ? list ?? [] : (list ?? []).slice(0, CHATS_SHOWN)
  return (
    <div className="flex flex-col">
      {archived ? (
        <div className="flex items-center gap-1 px-2 pb-1.5">
          <button type="button" onClick={onLeaveArchive} aria-label="Back to chats" className="-ml-1 flex size-5 items-center justify-center rounded text-muted-foreground hover:text-foreground">
            <ArrowLeftIcon className="size-3.5" />
          </button>
          <span className="text-xs font-medium text-muted-foreground">Archived</span>
          {list?.length ? <span className="ml-auto text-[0.6875rem] tabular-nums text-muted-foreground">{list.length}</span> : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-0.5">
        {list === null ? null : list.length === 0 ? (
          <p className="px-2 py-1 text-[0.8125rem] leading-relaxed text-muted-foreground">{empty}</p>
        ) : grouped ? (
          groups.map((g) => {
            const isFolded = Boolean(collapsedGroups[g.key])
            const isListExpanded = Boolean(expandedLists[g.key])
            const biz = g.businessId ? businesses.find((b) => b.id === g.businessId) : null
            const working = g.chats.some((c) => c.working)
            const visibleChats = isListExpanded ? g.chats : g.chats.slice(0, 5)
            return (
              <div key={g.key} className="flex flex-col gap-0.5">
                <button
                  type="button"
                  onClick={() => setCollapsedGroups((prev) => ({ ...prev, [g.key]: !prev[g.key] }))}
                  className="flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground"
                >
                  <ChevronRightIcon className={cn("size-3 shrink-0 transition-transform", !isFolded && "rotate-90")} />
                  {biz ? (
                    <BusinessLogo name={biz.name} websiteUrl={biz.websiteUrl} iconUrl={biz.iconUrl} size={16} />
                  ) : (
                    <MessagesSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-foreground/85">{g.name}</span>
                  {working ? <span className="size-1.5 shrink-0 rounded-full bg-sky-500" /> : null}
                  <span className="text-[11px] tabular-nums text-muted-foreground/75">{g.chats.length}</span>
                </button>
                {!isFolded ? (
                  <div className="flex flex-col gap-0.5">
                    {visibleChats.map((c) => (
                      <ChatRow
                        key={c.id}
                        c={c}
                        active={here(chatPath(c))}
                        archived={archived}
                        grouped
                        draggable
                        dropHighlight={dropTarget?.groupKey === g.key && dropTarget?.chatId === c.id}
                        onDragStart={() => setDragState({ groupKey: g.key, chatId: c.id })}
                        onDragOver={(e) => {
                          if (dragState && dragState.groupKey === g.key && dragState.chatId !== c.id) {
                            e.preventDefault()
                            setDropTarget({ groupKey: g.key, chatId: c.id })
                          }
                        }}
                        onDragLeave={() => {
                          if (dropTarget?.chatId === c.id) setDropTarget(null)
                        }}
                        onDrop={(e) => {
                          e.preventDefault()
                          if (dragState && dragState.groupKey === g.key) {
                            reorderInGroup(g.key, g.chats, dragState.chatId, c.id)
                          }
                          setDragState(null)
                          setDropTarget(null)
                        }}
                      />
                    ))}
                    {g.chats.length > 5 ? (
                      <button
                        type="button"
                        onClick={() => setExpandedLists((prev) => ({ ...prev, [g.key]: !prev[g.key] }))}
                        className="rounded-md py-1 pl-[26px] pr-2 text-left text-[0.8125rem] text-muted-foreground hover:text-foreground"
                      >
                        {isListExpanded ? "Show fewer" : `Show all ${g.chats.length}`}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          })
        ) : (
          <>
            {shown.map((c) => <ChatRow key={c.id} c={c} active={here(chatPath(c))} archived={archived} />)}
            {!archived && list.length > CHATS_SHOWN ? (
              <button type="button" onClick={() => setAll((v) => !v)} className="rounded-md px-2 py-1 text-left text-[0.8125rem] text-muted-foreground hover:text-foreground">
                {all ? "Show fewer" : `Show all ${list.length}`}
              </button>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}

/** How many decisions wait on the signed-in person; reloads on navigation and after any decision. */
/** Decisions waiting on a person: for the open business, or across all of them. */
function useWaitingCount(pathname: string, businessId: string | null) {
  const [count, setCount] = useState(0)
  useEffect(() => {
    let live = true
    const load = () => { void Decisions.list().then(r => { if (live) setCount(businessId ? r.items.filter(i => i.business.id === businessId).length : r.count) }).catch(() => {}) }
    load()
    window.addEventListener(DECISIONS_CHANGED, load)
    window.addEventListener("focus", load)
    return () => { live = false; window.removeEventListener(DECISIONS_CHANGED, load); window.removeEventListener("focus", load) }
  }, [pathname, businessId])
  return count
}

function SearchButton({ onOpen }: { onOpen: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" data-search-trigger onClick={onOpen} aria-label="Find in OpenRecord (F)"
          className="hover:shadow-(--control-shadow)">
          <SearchIcon className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">Find (F)</TooltipContent>
    </Tooltip>
  )
}

function CollapsedSearchButton() {
  const { open } = useCommandPalette()
  return <SearchButton onOpen={open} />
}

function SidebarLink({ to, icon, label, count, end }: { to: string; icon: ReactNode; label: string; count?: number; end?: boolean }) {
  const { collapsed } = useContext(SidebarStateContext)
  // Resolve active state here: a function className would not survive the
  // tooltip's Slot merge in collapsed mode.
  const isActive = useMatch({ path: to, end: end ?? false }) !== null
  const link = (
    <Link
      to={to}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "group/link relative flex h-[34px] items-center gap-2.5 rounded-[7px] text-sm outline-none transition-[background-color,box-shadow] hover:bg-sidebar-accent/70 hover:shadow-(--control-shadow) hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0",
        collapsed ? "w-9 justify-center" : "px-2.5",
        isActive
          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground shadow-(--control-shadow) [&_svg]:text-primary-ink"
          : "[&_svg]:text-muted-foreground",
      )}
    >
      {icon}
      {collapsed ? (
        count ? <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-wrong" aria-label={`${count} open`} /> : null
      ) : (
        <>
          <span className="truncate">{label}</span>
          {count ? (
            <span className="ml-auto rounded-full bg-wrong-soft px-1.5 py-px text-[0.625rem] font-medium tabular-nums text-wrong shadow-(--badge-shadow)">{count}</span>
          ) : null}
        </>
      )}
    </Link>
  )
  if (!collapsed) return link
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{count ? `${label} (${count})` : label}</TooltipContent>
    </Tooltip>
  )
}

function BusinessSwitcher() {
  const { collapsed } = useContext(SidebarStateContext)
  const { businesses, activeBusiness } = useWorkspace()
  const nav = useNavigate()
  const [pickerOpen, setPickerOpen] = useState(false)

  return (
    <>
      <button
        type="button"
        onClick={() => setPickerOpen(true)}
        aria-expanded={pickerOpen}
        className={cn(
          "flex items-center gap-2 rounded-[6px] text-left outline-none transition-[background-color,box-shadow] hover:bg-accent/70 focus-visible:ring-[3px] focus-visible:ring-ring",
          collapsed ? "size-9 justify-center" : "h-11 w-full px-2.5",
          pickerOpen && "bg-accent shadow-(--control-shadow)",
        )}
        aria-label="Switch business"
      >
        <BusinessLogo
          name={activeBusiness?.name ?? null}
          websiteUrl={activeBusiness?.websiteUrl}
          iconUrl={activeBusiness?.iconUrl}
          size={collapsed ? 22 : 24}
        />
        {collapsed ? null : (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-foreground">{activeBusiness?.name ?? "OpenRecord"}</span>
              <span className="block truncate text-[11px] text-muted-foreground">
                {activeBusiness ? "Business" : "Choose a business"}
              </span>
            </span>
            <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />
          </>
        )}
      </button>
      <BusinessPickerDialog
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        businesses={businesses}
        activeBusinessId={activeBusiness?.id ?? null}
        mode="workspace"
        onSelectBusiness={(b) => nav(`/businesses/${b.id}/home`)}
        onManageBusinesses={() => nav("/clients")}
        onAddBusiness={() => nav("/start")}
      />
    </>
  )
}

function AccountMenu() {
  const { openSettings } = useSettings()
  const email = rememberedEmail()

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => openSettings("general")}
          aria-label="Settings"
          className="flex size-7 shrink-0 items-center justify-center rounded-[6px] outline-none transition-[background-color,box-shadow] hover:bg-sidebar-accent hover:shadow-(--control-shadow) focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span aria-hidden className="avatar-sphere flex size-5 shrink-0 items-center justify-center rounded-full" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{email ? `Settings (${email})` : "Settings"}</TooltipContent>
    </Tooltip>
  )
}

function Breadcrumbs() {
  const location = useLocation()
  const { activeBusiness } = useWorkspace()
  const parts = location.pathname.split("/").filter(Boolean)
  const crumbs: Array<{ label: string; to?: string }> = []

  if (parts[0] === "businesses" && activeBusiness) {
    const base = `/businesses/${activeBusiness.id}`
    crumbs.push({ label: activeBusiness.name, to: `${base}/agent` })
    const section = parts[2] ?? ""
    const detail = parts[3]
    if (section === "results" && detail) {
      crumbs.push({ label: "Overview", to: `${base}/results` }, { label: overviewSection(detail).label })
    } else if (section === "search" && detail === "sites" && parts[5] === "findings" && parts[6]) {
      crumbs.push({ label: sectionTitles["search"] ?? "Website checks", to: `${base}/search` })
      crumbs.push({ label: "Finding" })
    } else if (section === "search" && detail) {
      crumbs.push({ label: sectionTitles["search"] ?? "Website checks", to: `${base}/search` })
      crumbs.push({ label: detail === "sites" ? "Site" : (sectionTitles[detail] ?? "Website checks") })
    } else if ((section === "issues" || section === "representations") && detail) {
      const parent = sectionTitles[section] ?? section
      const child = section === "issues" ? "Issue" : detail === "discovery" ? "Discovery" : "Fact on the web"
      crumbs.push({ label: parent, to: `${base}/${section}` })
      crumbs.push({ label: child })
    } else {
      crumbs.push({ label: sectionTitles[section] ?? "Agent" })
    }
  } else if (parts[0] === "observations") {
    if (activeBusiness) {
      crumbs.push({ label: activeBusiness.name, to: `/businesses/${activeBusiness.id}/agent` })
      crumbs.push(
        new URLSearchParams(location.search).has("claim")
          ? { label: "Issues", to: `/businesses/${activeBusiness.id}/issues` }
          : { label: "Checks", to: `/businesses/${activeBusiness.id}/checks` },
      )
    }
    crumbs.push({ label: "AI answer" })
  } else if (parts[0] === "clients") {
    crumbs.push({ label: "Businesses", to: "/businesses" })
    if (parts[1] && activeBusiness?.id === parts[1]) crumbs.push({ label: activeBusiness.name, to: `/businesses/${activeBusiness.id}/agent` })
    if (parts[1]) crumbs.push({ label: parts[2] === "growth" ? "Goal and measurement" : parts[2] === "growth-measurement" ? "Measurement imports" : parts[2] === "discovery" ? "AI Discovery" : "Business record" })
  } else if (parts[0] === "agent") {
    crumbs.push({ label: "General chat" })
  } else if (parts[0] === "approvals") {
    crumbs.push({ label: "Inbox" })
  } else if (parts[0] === "start") {
    crumbs.push({ label: "Set up a business" })
  } else if (parts[0] === "usage") {
    crumbs.push({ label: "Usage" })
  } else if (parts[0] === "products" && parts[1] === "new") {
    crumbs.push({ label: "Clients", to: "/clients" }, { label: "Add a product" })
  } else {
    crumbs.push({ label: "All businesses" })
  }

  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-xs">
        {crumbs.map((c, i) => (
          <li key={`${c.label}-${i}`} className="flex min-w-0 items-center gap-1.5">
            {i > 0 ? <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/70" /> : null}
            {c.to ? (
              <Link to={c.to} className="truncate text-muted-foreground transition-colors hover:text-foreground">
                {c.label}
              </Link>
            ) : (
              <span className="truncate font-medium text-foreground">{c.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  )
}
