import { useState } from "react"
import { useParams } from "react-router"
import { CheckCircle2Icon, GlobeIcon, MailIcon, SearchIcon, XCircleIcon } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { PageHeader, Panel, PanelHeader } from "@/components/page"
import { api } from "@/lib/api"
import { useApi } from "@/lib/use-api"

interface ProspectList {
  readonly id: string
  readonly name: string
  readonly count?: number
}

interface ProspectRow {
  readonly id: string
  readonly name: string
  readonly website?: string | null
  readonly email?: string | null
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
  const [selectedListId, setSelectedListId] = useState<string>("")
  const [category, setCategory] = useState("")
  const [city, setCity] = useState("")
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
    await post("find", { category: category.trim(), city: city.trim(), ...(activeListId ? { listId: activeListId } : {}) }, `Found prospects for "${category.trim()}" in ${city.trim()}`)
    setCategory("")
    setCity("")
  }

  return (
    <div className="rise-in w-full space-y-5 pb-8">
      <PageHeader
        title="Prospects"
        description="Find local businesses, check websites, manage opt-in contacts, and approve exact Resend email drafts."
        actions={activeListId ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void post("check", { listId: activeListId }, "Website check completed")}>
            <GlobeIcon className="mr-1.5 size-3.5" />Check websites
          </Button>
        ) : undefined}
      />

      <Panel className="p-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid flex-1 min-w-[180px] gap-1 text-xs font-medium">
            Business category
            <Input value={category} onChange={e => setCategory(e.target.value)} placeholder="e.g. dental clinic, coffee roaster" />
          </label>
          <label className="grid flex-1 min-w-[160px] gap-1 text-xs font-medium">
            City
            <Input value={city} onChange={e => setCity(e.target.value)} placeholder="e.g. Austin, US" />
          </label>
          <Button size="sm" disabled={busy || !category.trim() || !city.trim()} onClick={() => void findLocal()}>
            <SearchIcon className="mr-1.5 size-3.5" />Find businesses
          </Button>
        </div>
      </Panel>

      {lists.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {lists.map(l => (
            <Button key={l.id} size="sm" variant={activeListId === l.id ? "default" : "outline"} onClick={() => setSelectedListId(l.id)}>
              {l.name}{typeof l.count === "number" ? ` (${l.count})` : ""}
            </Button>
          ))}
        </div>
      ) : null}

      {query.loading && !query.data ? <Skeleton className="h-48 rounded-xl" /> : (
        <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
          <Panel className="overflow-hidden">
            <PanelHeader title="Prospects" description={`${prospects.length} businesses in this view`} />
            {prospects.length === 0 ? (
              <p className="p-5 text-xs text-muted-foreground">No prospects yet. Use the search bar above or ask the agent to find businesses in a city.</p>
            ) : (
              <ul className="divide-y divide-border/60">
                {prospects.map(p => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{p.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {[p.city, p.website, p.email].filter(Boolean).join(" · ") || "No contact details yet"}
                      </p>
                      {p.flags && p.flags.length > 0 ? (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {p.flags.slice(0, 4).map(f => <Badge key={f} variant="secondary">{f.replaceAll("_", " ").toLowerCase()}</Badge>)}
                        </div>
                      ) : null}
                    </div>
                    <Badge variant={p.contact_state === "OPTED_IN" ? "supported" : "outline"}>
                      {(p.contact_state ?? "UNVERIFIED").replaceAll("_", " ").toLowerCase()}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel className="overflow-hidden">
            <PanelHeader
              title="Email approval queue"
              description={query.data?.resendConnected ? `Resend connected${query.data.sender?.sender ? ` · ${query.data.sender.sender}` : ""}` : "Connect Resend in Channels to send approved emails"}
            />
            {messages.length === 0 ? (
              <div className="space-y-2 p-5 text-xs text-muted-foreground">
                <MailIcon className="size-4" />
                <p>No email drafts queued. Ask the agent to prepare campaign or outreach drafts for opted-in contacts.</p>
              </div>
            ) : (
              <ul className="divide-y divide-border/60">
                {messages.map(m => (
                  <li key={m.id} className="space-y-2 px-4 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-xs font-medium">{m.subject}</p>
                      <Badge variant={m.status === "DELIVERED" ? "supported" : m.status === "FAILED" ? "wrong" : "secondary"}>{m.status}</Badge>
                    </div>
                    <p className="truncate text-xs text-muted-foreground">{m.recipient}</p>
                    {m.status === "DRAFT" ? (
                      <div className="flex gap-2 pt-1">
                        <Button size="sm" disabled={busy} onClick={() => void post("approve", { id: m.id }, "Email approved for sending")}>
                          <CheckCircle2Icon className="mr-1 size-3.5" />Approve
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void post("cancel", { id: m.id }, "Draft cancelled")}>
                          <XCircleIcon className="mr-1 size-3.5" />Cancel
                        </Button>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </div>
  )
}
