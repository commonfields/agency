import { useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { MessagesSquareIcon, SearchIcon } from "lucide-react"
import { BusinessLogo } from "@/components/business-logo"
import { AnalyticsApi, type Business } from "@/lib/api"
import { cn } from "@/lib/utils"

function PickerKbd({ children }: { children: string }) {
  return (
    <kbd className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] border border-border bg-accent px-1 text-[10px] font-medium leading-none text-muted-foreground">
      {children}
    </kbd>
  )
}

function PickerSparkline({ points }: { points: number[] }) {
  const w = 96
  const h = 28
  const min = Math.min(...points)
  const max = Math.max(...points)
  const span = Math.max(0.01, max - min)
  const coords = points
    .map((v, i) => {
      const x = (i / Math.max(1, points.length - 1)) * w
      const y = h - 3 - ((v - min) / span) * (h - 6)
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(" ")
  const up = points[points.length - 1]! >= points[0]!
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0" aria-hidden>
      <path d={coords} fill="none" stroke={up ? "var(--supported)" : "var(--wrong)"} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function BusinessPickerDialog({
  open,
  onClose,
  businesses,
  activeBusinessId,
  mode = "workspace",
  onSelectBusiness,
  onSelectGeneral,
  onManageBusinesses,
  onAddBusiness,
}: {
  open: boolean
  onClose: () => void
  businesses: Business[]
  activeBusinessId: string | null
  mode?: "workspace" | "chat"
  onSelectBusiness: (business: Business) => void
  onSelectGeneral?: () => void
  onManageBusinesses: () => void
  onAddBusiness: () => void
}) {
  const [query, setQuery] = useState("")
  const [focus, setFocus] = useState(0)
  const [trends, setTrends] = useState<Record<string, number[]>>({})
  const inputRef = useRef<HTMLInputElement>(null)

  const entries = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list: Array<{ kind: "business"; business: Business } | { kind: "general" }> = businesses
      .filter((b) => !q || b.name.toLowerCase().includes(q))
      .map((business) => ({ kind: "business" as const, business }))
    if (mode === "chat" && onSelectGeneral && (!q || "general chat".includes(q))) {
      list.push({ kind: "general" as const })
    }
    return list
  }, [businesses, mode, onSelectGeneral, query])

  useEffect(() => {
    if (!open) return
    const focused = entries[focus]
    if (!focused || focused.kind !== "business") return
    const id = focused.business.id
    if (trends[id]) return
    let alive = true
    void AnalyticsApi.get(id, 30)
      .then((res) => {
        if (!alive) return
        const pts = res.analytics.daily
          .map((d) => {
            const total = Number(d.supported ?? 0) + Number(d.wrong ?? 0) + Number(d.partial ?? 0)
            return total > 0 ? Number(d.supported ?? 0) / total : null
          })
          .filter((v): v is number => v !== null)
        setTrends((prev) => ({ ...prev, [id]: pts }))
      })
      .catch(() => {})
    return () => { alive = false }
  }, [open, focus, entries, trends])

  useEffect(() => {
    if (!open) return
    setQuery("")
    const activeIdx = businesses.findIndex((b) => b.id === activeBusinessId)
    setFocus(activeIdx >= 0 ? activeIdx : 0)
    const id = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [open, businesses, activeBusinessId])

  useEffect(() => {
    setFocus((prev) => (entries.length === 0 ? 0 : Math.min(prev, entries.length - 1)))
  }, [entries.length])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        onClose()
      } else if (e.key === "ArrowDown") {
        e.preventDefault()
        setFocus((prev) => (entries.length === 0 ? 0 : Math.min(prev + 1, entries.length - 1)))
      } else if (e.key === "ArrowUp") {
        e.preventDefault()
        setFocus((prev) => Math.max(prev - 1, 0))
      } else if (e.key === "Enter") {
        const entry = entries[focus]
        if (!entry) return
        e.preventDefault()
        if (entry.kind === "business") onSelectBusiness(entry.business)
        else onSelectGeneral?.()
        onClose()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [open, entries, focus, onClose, onSelectBusiness, onSelectGeneral])

  if (!open) return null

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex flex-col items-center bg-black/15 px-3 pt-24 backdrop-blur-[4px] dark:bg-black/35"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-label={mode === "chat" ? "Choose what to chat about" : "Switch business"}
        className="flex w-full max-w-[672px] flex-col gap-1.5"
      >
        <div className="flex h-11 w-full items-center gap-2.5 rounded-[10px] border border-border bg-popover px-3 shadow-lg">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setFocus(0)
            }}
            placeholder="Search businesses"
            className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <PickerKbd>Esc</PickerKbd>
        </div>

        <div className="overflow-hidden rounded-[10px] border border-border bg-popover shadow-xl">
          <div className="max-h-[448px] overflow-y-auto p-1.5">
            {entries.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">No matching businesses.</p>
            ) : (
              <div className="flex flex-col gap-0.5" role="listbox">
                {entries.map((entry, idx) => {
                  const isFocused = idx === focus
                  if (entry.kind === "general") {
                    const isCurrent = mode === "chat" && !activeBusinessId
                    return (
                      <button
                        key="general"
                        type="button"
                        role="option"
                        aria-selected={isFocused}
                        onMouseEnter={() => setFocus(idx)}
                        onClick={() => {
                          onSelectGeneral?.()
                          onClose()
                        }}
                        className={cn(
                          "flex min-h-[44px] w-full items-center gap-3 rounded-[6px] px-2.5 text-left transition-colors",
                          isFocused || isCurrent ? "bg-accent text-foreground" : "hover:bg-accent/60",
                        )}
                      >
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-accent text-muted-foreground">
                          <MessagesSquareIcon className="size-3.5" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">General chat</span>
                          {isCurrent && <span className="block truncate text-xs text-muted-foreground">Chatting about this now</span>}
                        </span>
                      </button>
                    )
                  }
                  const b = entry.business
                  const isCurrent = b.id === activeBusinessId
                  return (
                    <button
                      key={b.id}
                      type="button"
                      role="option"
                      aria-selected={isFocused}
                      onMouseEnter={() => setFocus(idx)}
                      onClick={() => {
                        onSelectBusiness(b)
                        onClose()
                      }}
                      className={cn(
                        "flex min-h-[44px] w-full items-center gap-3 rounded-[6px] px-2.5 text-left transition-colors",
                        isFocused ? "bg-accent text-foreground shadow-xs" : isCurrent ? "bg-accent/60" : "hover:bg-accent/60",
                      )}
                    >
                      <BusinessLogo name={b.name} websiteUrl={b.websiteUrl} iconUrl={b.iconUrl} size={24} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">{b.name}</span>
                        {isCurrent && (
                          <span className="block truncate text-xs text-muted-foreground">
                            {mode === "chat" ? "Chatting about this now" : "Current business"}
                          </span>
                        )}
                      </span>
                      {isFocused && (trends[b.id]?.length ?? 0) >= 2 ? (
                        <PickerSparkline points={trends[b.id]!} />
                      ) : null}
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          <div className="flex items-center gap-3 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <PickerKbd>↑</PickerKbd>
              <PickerKbd>↓</PickerKbd>
              <span>move</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <PickerKbd>↵</PickerKbd>
              <span>choose</span>
            </span>
            <span className="flex-1" />
            <button
              type="button"
              onClick={() => {
                onClose()
                onManageBusinesses()
              }}
              className="rounded-[6px] px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              Manage businesses
            </button>
            <button
              type="button"
              onClick={() => {
                onClose()
                onAddBusiness()
              }}
              className="rounded-[6px] px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              Add a business
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
