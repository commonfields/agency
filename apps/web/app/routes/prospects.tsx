import { useState } from "react"
import { createPortal } from "react-dom"
import { useParams } from "react-router"
import { CheckCircle2Icon, GlobeIcon, MailIcon, PlusIcon, RefreshCwIcon, SearchIcon, XCircleIcon, XIcon } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Panel, PanelHeader } from "@/components/page"
import { api } from "@/lib/api"
import { useApi } from "@/lib/use-api"
import { cn } from "@/lib/utils"

interface ProspectList {
  readonly id: string
  readonly name: string
  readonly count?: number
}

interface ProspectRow {
  readonly id: string
  readonly name: string
  readonly category?: string | null
  readonly website?: string | null
  readonly email?: string | null
  readonly phone?: string | null
  readonly city?: string | null
  readonly stage?: string | null
  readonly contact_state?: string | null
  readonly flags?: ReadonlyArray<string>
}

interface OutreachMessage {
  readonly id: string
  readonly recipient: string
  readonly subject: string
  readonly status: string
  readonly sent_at?: string | null
  readonly delivered_at?: string | null
  readonly failure?: string | null
}

interface ProspectsResponse {
  readonly lists?: ReadonlyArray<ProspectList>
  readonly prospects?: ReadonlyArray<ProspectRow>
  readonly messages?: ReadonlyArray<OutreachMessage>
  readonly resendConnected?: boolean
  readonly sender?: { readonly sender?: string; readonly postal_address?: string } | null
}

export function ProspectsPage() {
  const { id = "" } = useParams()
  const [tab, setTab] = useState<"lists" | "monitoring" | "outreach">("lists")
  const [selectedListId, setSelectedListId] = useState<string>("")
  const [namingList, setNamingList] = useState(false)
  const [newListName, setNewListName] = useState("")
  const [category, setCategory] = useState("")
  const [city, setCity] = useState("")
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set())
  const [selectedProspect, setSelectedProspect] = useState<ProspectRow | null>(null)
  const [draftSubject, setDraftSubject] = useState("")
  const [draftBody, setDraftBody] = useState("")
  const [busy, setBusy] = useState(false)

  const query = useApi(
    `prospects:${id}:${selectedListId}`,
    () => api<ProspectsResponse>(`/api/businesses/${encodeURIComponent(id)}/prospects${selectedListId ? `?listId=${encodeURIComponent(selectedListId)}` : ""}`),
    { pollMs: 20000 },
  )

  const lists = query.data?.lists ?? []
  const prospects = query.data?.prospects ?? []
  const messages = query.data?.messages ?? []
  const activeListId = selectedListId || lists[0]?.id || ""

  const post = async (action: string, body: Record<string, unknown>, successMsg: string) => {
    setBusy(true)
    try {
      await api(`/api/businesses/${encodeURIComponent(id)}/prospects/${action}`, {
        method: "POST",
        body: JSON.stringify(body),
      })
      toast.success(successMsg)
      await query.reload()
    } catch (e) {
      const reason = (e as { body?: { reason?: string } })?.body?.reason
      toast.error(reason ? `Action refused: ${reason}` : "Could not complete prospect action")
    } finally {
      setBusy(false)
    }
  }

  const findLocal = async () => {
    if (!category.trim() || !city.trim()) return
    await post(
      "find",
      { category: category.trim(), city: city.trim(), ...(activeListId ? { listId: activeListId } : {}) },
      `Found prospects for "${category.trim()}" in ${city.trim()}`,
    )
    setCategory("")
    setCity("")
  }

  const createList = async () => {
    if (!newListName.trim()) return
    await post("list", { name: newListName.trim() }, `Created list "${newListName.trim()}"`)
    setNewListName("")
    setNamingList(false)
  }

  const toggleCheck = (pid: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev)
      if (next.has(pid)) next.delete(pid)
      else next.add(pid)
      return next
    })
  }

  return (
    <div className="rise-in w-full space-y-5 pb-8">
      {/* Desktop header with segmented control: Lists | Monitoring | Outreach + Refresh */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-[260px] flex-1 space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">Prospects</h1>
          <p className="text-sm text-muted-foreground">
            Local businesses you could win as customers: what each one needs, who runs it, and your outreach.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div role="tablist" className="inline-flex h-8 items-center gap-0.5 rounded-[8px] bg-accent p-[3px]">
            {(
              [
                ["lists", "Lists"],
                ["monitoring", "Monitoring"],
                ["outreach", "Outreach"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                onClick={() => setTab(k)}
                className={cn(
                  "h-[26px] rounded-[6px] px-3 text-xs font-medium transition-all",
                  tab === k ? "bg-control text-foreground shadow-(--control-shadow)" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <Button variant="ghost" size="icon-sm" onClick={() => void query.reload()} aria-label="Refresh prospects">
            <RefreshCwIcon className="size-4" />
          </Button>
        </div>
      </div>

      {tab === "lists" ? (
        <div className="space-y-4">
          {/* Desktop underline list tabs + inline "+ New list" */}
          <div className="flex flex-wrap items-center gap-5 border-b border-border">
            {lists.map((l) => {
              const on = l.id === activeListId
              return (
                <button
                  key={l.id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => {
                    setSelectedListId(l.id)
                    setCheckedIds(new Set())
                  }}
                  className={cn(
                    "relative flex h-9 items-center gap-1.5 text-sm transition-colors",
                    on ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span>{l.name}</span>
                  {typeof l.count === "number" ? <span className="text-xs tabular-nums text-muted-foreground">{l.count}</span> : null}
                  {on ? <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-foreground" /> : null}
                </button>
              )
            })}
            {namingList ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void createList()
                }}
                className="flex items-center gap-1.5 pb-1"
              >
                <Input
                  value={newListName}
                  onChange={(e) => setNewListName(e.target.value)}
                  placeholder="List name, e.g. Dentists in Austin"
                  className="h-7 w-48 text-xs"
                  autoFocus
                />
                <Button type="submit" size="sm" variant="outline" className="h-7 text-xs" disabled={busy || !newListName.trim()}>
                  Create
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setNamingList(false)}>
                  Cancel
                </Button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setNamingList(true)}
                className="flex h-9 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <PlusIcon className="size-3.5" />
                New list
              </button>
            )}
          </div>

          {/* Search & actions toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                placeholder="Category (e.g. dentist, plumber)"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="h-8 w-52 text-xs"
              />
              <Input
                placeholder="City (e.g. Austin, US)"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="h-8 w-44 text-xs"
              />
              <Button size="sm" className="h-8" disabled={busy || !category.trim() || !city.trim()} onClick={() => void findLocal()}>
                <SearchIcon className="mr-1.5 size-3.5" />
                Find local
              </Button>
            </div>
            {activeListId ? (
              <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => void post("check", { listId: activeListId }, "Website check completed")}>
                <GlobeIcon className="mr-1.5 size-3.5" />
                Check websites
              </Button>
            ) : null}
          </div>

          {/* Desktop 9-column hairline spreadsheet table */}
          {query.loading && !query.data ? (
            <Skeleton className="h-56 rounded-xl" />
          ) : prospects.length === 0 ? (
            <Panel className="p-8 text-center text-xs text-muted-foreground">
              No prospects in this list yet. Search by category and city above to populate it.
            </Panel>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="w-full min-w-[980px] border-collapse text-left text-xs">
                <thead className="border-b border-border bg-accent/40 text-muted-foreground">
                  <tr>
                    <th className="w-10 px-3 py-2.5" />
                    <th className="px-3 py-2.5 font-medium">Name</th>
                    <th className="px-3 py-2.5 font-medium">Category</th>
                    <th className="px-3 py-2.5 font-medium">City</th>
                    <th className="px-3 py-2.5 font-medium">Website</th>
                    <th className="px-3 py-2.5 font-medium">Email</th>
                    <th className="px-3 py-2.5 font-medium">Phone</th>
                    <th className="px-3 py-2.5 font-medium">Flags</th>
                    <th className="px-3 py-2.5 font-medium">Stage</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {prospects.map((p) => (
                    <tr
                      key={p.id}
                      onClick={() => {
                        setSelectedProspect(p)
                        setDraftSubject(`Quick note about ${p.name}`)
                        setDraftBody("")
                      }}
                      className="h-10 cursor-pointer transition-colors hover:bg-accent/50"
                    >
                      <td className="px-3" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={checkedIds.has(p.id)}
                          onChange={() => toggleCheck(p.id)}
                          aria-label={`Select ${p.name}`}
                          className="rounded border-border"
                        />
                      </td>
                      <td className="px-3 font-medium text-foreground">{p.name}</td>
                      <td className="px-3 text-muted-foreground">{p.category ?? "—"}</td>
                      <td className="px-3 text-muted-foreground">{p.city ?? "—"}</td>
                      <td className="max-w-[160px] truncate px-3 text-muted-foreground">{p.website ?? "—"}</td>
                      <td className="max-w-[160px] truncate px-3 text-muted-foreground">{p.email ?? "—"}</td>
                      <td className="px-3 text-muted-foreground">{p.phone ?? "—"}</td>
                      <td className="px-3">
                        <div className="flex flex-wrap gap-1">
                          {(p.flags ?? []).slice(0, 2).map((f) => (
                            <Badge key={f} variant="outline" className="text-[10px]">
                              {f}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td className="px-3">
                        <Badge variant="secondary">{p.stage ?? "NEW"}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : tab === "monitoring" ? (
        <Panel className="p-6 text-xs text-muted-foreground">
          Scheduled prospect monitoring checks websites automatically for changes and new opportunities.
        </Panel>
      ) : (
        <Panel className="overflow-hidden">
          <PanelHeader
            title="Outreach messages"
            description={query.data?.resendConnected ? `Resend connected (${query.data.sender?.sender ?? "configured"})` : "Connect Resend in Channels to send approved drafts"}
          />
          {messages.length === 0 ? (
            <p className="p-5 text-xs text-muted-foreground">No outreach emails prepared yet.</p>
          ) : (
            <ul className="divide-y divide-border/60">
              {messages.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 font-medium text-foreground">
                      <MailIcon className="size-3.5 text-muted-foreground" />
                      {m.subject}
                    </p>
                    <p className="mt-0.5 text-muted-foreground">
                      To {m.recipient}
                      {m.delivered_at ? ` · Delivered ${m.delivered_at.slice(0, 10)}` : m.sent_at ? ` · Sent ${m.sent_at.slice(0, 10)}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={m.status === "DELIVERED" || m.status === "SENT" ? "supported" : m.status === "FAILED" ? "wrong" : "secondary"}>
                      {m.status}
                    </Badge>
                    {m.status === "PROPOSED" ? (
                      <>
                        <Button size="sm" variant="default" disabled={busy} onClick={() => void post("approve", { messageId: m.id }, "Approved & sent via Resend")}>
                          <CheckCircle2Icon className="mr-1 size-3.5" />Approve & Send
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void post("reject", { messageId: m.id }, "Draft rejected")}>
                          <XCircleIcon className="mr-1 size-3.5" />Reject
                        </Button>
                      </>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}

      {/* Desktop modal prospect detail popup */}
      {selectedProspect
        ? createPortal(
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[4px]"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setSelectedProspect(null)
              }}
            >
              <div
                role="dialog"
                aria-label={selectedProspect.name}
                className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl"
              >
                <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
                  <div>
                    <h2 className="text-base font-semibold text-foreground">{selectedProspect.name}</h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {[selectedProspect.category, selectedProspect.city, selectedProspect.website].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon-sm" onClick={() => setSelectedProspect(null)} aria-label="Close">
                    <XIcon className="size-4" />
                  </Button>
                </div>
                <div className="space-y-4 overflow-y-auto p-5 text-xs">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <p className="text-muted-foreground">Email</p>
                      <p className="mt-0.5 font-medium text-foreground">{selectedProspect.email ?? "Not found"}</p>
                    </div>
                    <div>
                      <p className="text-muted-foreground">Phone</p>
                      <p className="mt-0.5 font-medium text-foreground">{selectedProspect.phone ?? "Not found"}</p>
                    </div>
                  </div>
                  {(selectedProspect.flags ?? []).length > 0 ? (
                    <div>
                      <p className="mb-1.5 text-muted-foreground">Site findings</p>
                      <div className="flex flex-wrap gap-1.5">
                        {(selectedProspect.flags ?? []).map((f) => (
                          <Badge key={f} variant="outline">{f}</Badge>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {selectedProspect.email ? (
                    <div className="space-y-2 border-t border-border pt-4">
                      <p className="font-medium text-foreground">Prepare outreach draft for approval</p>
                      <Input
                        value={draftSubject}
                        onChange={(e) => setDraftSubject(e.target.value)}
                        placeholder="Subject"
                        className="h-8 text-xs"
                      />
                      <textarea
                        value={draftBody}
                        onChange={(e) => setDraftBody(e.target.value)}
                        placeholder="Write a concise outreach note…"
                        rows={4}
                        className="w-full rounded-lg border border-border bg-card p-2.5 text-xs text-foreground outline-none focus:border-ring"
                      />
                      <Button
                        size="sm"
                        disabled={busy || !draftSubject.trim() || !draftBody.trim()}
                        onClick={async () => {
                          await post(
                            "draft",
                            { prospectId: selectedProspect.id, recipient: selectedProspect.email, subject: draftSubject.trim(), body: draftBody.trim() },
                            "Outreach draft queued for approval",
                          )
                          setSelectedProspect(null)
                        }}
                      >
                        Save draft for approval
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
