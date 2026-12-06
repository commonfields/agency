// A shared agent conversation at /shared/:token for someone without an
// account: who said what, the agent's replies and the sources they cited,
// updated live. A guest can send a message; it waits until the owner sends
// it to the agent or dismisses it. No navigation or account controls.
import { useEffect, useState } from "react"
import { useParams } from "react-router"
import { FileTextIcon } from "lucide-react"
import { ChatMarkdown } from "@/components/chat-markdown"
import { cn } from "@/lib/utils"

type SharedMessage = { role: "user" | "agent"; text: string; citations: Array<{ kind: string; text: string }>; files: string[] }
type SharedChat = { business: string; title: string | null; expiresAt: string; messages: SharedMessage[]; waiting?: Array<{ name: string; text: string; createdAt: string }>; note: string }

export function SharedChatPage() {
  const { token = "" } = useParams()
  const [state, setState] = useState<{ chat: SharedChat; stale: boolean } | { error: "gone" | "failed" } | null>(null)
  const [name, setName] = useState("")
  const [draft, setDraft] = useState("")
  const [sending, setSending] = useState<"idle" | "sending" | "full" | "failed">("idle")
  const [nonce, setNonce] = useState(0)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !draft.trim() || sending === "sending") return
    setSending("sending")
    try {
      const r = await fetch(`/api/shared/chats/${encodeURIComponent(token)}/messages`, { method: "POST", credentials: "omit", referrerPolicy: "no-referrer", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim(), text: draft.trim() }) })
      if (r.ok) { setDraft(""); setSending("idle"); setNonce(n => n + 1) }
      else setSending(r.status === 429 ? "full" : "failed")
    } catch { setSending("failed") }
  }
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const abort = new AbortController()
    const refresh = async () => {
      if (!live) return
      try {
        const r = await fetch(`/api/shared/chats/${encodeURIComponent(token)}`, { credentials: "omit", referrerPolicy: "no-referrer",cache: "no-store",signal: abort.signal })
        if (!live) return
        if (r.status === 404) { setState({ error: "gone" }); return }
        if (r.ok) setState({ chat: await r.json() as SharedChat, stale: false })
        else setState(previous => previous && "chat" in previous ? { ...previous, stale: true } : { error: "failed" })
      } catch { if (live) setState(previous => previous && "chat" in previous ? { ...previous, stale: true } : { error: "failed" }) }
      if (live) timer = setTimeout(() => { void refresh() }, document.hidden ? 15000 : 3000)
    }
    void refresh()
    return () => { live = false; abort.abort(); clearTimeout(timer) }
  }, [token, nonce])
  useEffect(() => {
    const meta = document.createElement("meta"); meta.name = "robots"; meta.content = "noindex, nofollow"
    document.head.appendChild(meta)
    return () => meta.remove()
  }, [])
  if (!state) return <main className="mx-auto max-w-3xl px-4 py-16 text-sm text-muted-foreground">Loading the conversation…</main>
  if ("error" in state) return (
    <main className="mx-auto max-w-3xl px-4 py-16">
      <h1 className="text-base font-semibold">{state.error === "gone" ? "This link no longer works" : "The conversation could not be loaded"}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{state.error === "gone" ? "It may have expired or been revoked. Ask the person who shared it for a new link." : "Try again in a moment."}</p>
    </main>
  )
  const { chat } = state
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <header className="mb-6 space-y-1 border-b pb-4">
        <p className="text-xs text-muted-foreground">Live shared conversation for {chat.business}</p>
        {state.stale && <p role="status" className="text-xs text-muted-foreground">Connection lost. Showing the last update; reconnecting…</p>}
        <h1 className="text-lg font-semibold tracking-tight">{chat.title ?? `Conversation about ${chat.business}`}</h1>
        <p className="text-xs text-muted-foreground">{chat.note} Link expires {new Date(chat.expiresAt).toLocaleDateString()}.</p>
      </header>
      {chat.messages.length ? (
        <ol className="space-y-4">
          {chat.messages.map((m, i) => (
            <li key={i} className={cn("flex", m.role === "user" ? "justify-end" : "justify-start")}>
              <div className={cn("max-w-[90%] space-y-2 rounded-2xl px-4 py-3 text-sm", m.role === "user" ? "bg-muted" : "bg-card shadow-(--card-shadow)")}>
                <p className="text-[0.6875rem] font-medium text-muted-foreground">{m.role === "user" ? "Question" : "Agent"}</p>
                {m.role === "agent" ? <ChatMarkdown text={m.text} /> : <p className="whitespace-pre-wrap">{m.text}</p>}
                {m.files.length ? <p className="flex flex-wrap items-center gap-1.5 text-[0.6875rem] text-muted-foreground"><FileTextIcon className="size-3" />{m.files.join(", ")} (contents not shared)</p> : null}
                {m.citations.length ? (
                  <div className="border-t pt-2">
                    <p className="text-[0.6875rem] font-medium text-muted-foreground">Sources</p>
                    <ul className="mt-1 space-y-0.5 text-[0.6875rem] text-muted-foreground">{m.citations.map((c, j) => <li key={j}>{c.text}</li>)}</ul>
                  </div>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      ) : <p className="text-sm text-muted-foreground">No messages yet.</p>}
      {chat.waiting?.length ? (
        <ol className="mt-4 space-y-2" aria-label="Waiting for the owner">
          {chat.waiting.map((w, i) => (
            <li key={i} className="flex justify-end">
              <div className="max-w-[90%] space-y-1 rounded-2xl border border-dashed px-4 py-3 text-sm">
                <p className="text-[0.6875rem] font-medium text-muted-foreground">{w.name}, waiting for the owner to send it</p>
                <p className="whitespace-pre-wrap">{w.text}</p>
              </div>
            </li>
          ))}
        </ol>
      ) : null}
      <form onSubmit={submit} className="mt-8 space-y-2 border-t pt-4">
        <label className="block text-xs font-medium" htmlFor="guest-name">Your name</label>
        <input id="guest-name" value={name} maxLength={60} onChange={e => setName(e.target.value)} className="w-full rounded-lg border bg-background px-3 py-2 text-sm" placeholder="So the owner knows who asked" />
        <label className="block text-xs font-medium" htmlFor="guest-message">Message</label>
        <textarea id="guest-message" value={draft} maxLength={4000} rows={3} onChange={e => setDraft(e.target.value)} className="w-full rounded-lg border bg-background px-3 py-2 text-sm" placeholder="Ask a question or add context" />
        <div className="flex items-center justify-between gap-3">
          <p role="status" className="text-xs text-muted-foreground">
            {sending === "full" ? "Five messages are already waiting. Try again once the owner has answered." : sending === "failed" ? "Couldn't send. Try again." : "The owner reviews your message before the agent sees it."}
          </p>
          <button type="submit" disabled={!name.trim() || !draft.trim() || sending === "sending"} className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">{sending === "sending" ? "Sending…" : "Send"}</button>
        </div>
      </form>
    </main>
  )
}
