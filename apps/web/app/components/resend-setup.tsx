// Resend API key + verified sender configuration for approved campaign emails.
import { useState, type FormEvent } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { api, ApiError } from "@/lib/api"

export interface ResendState {
  readonly available: boolean
  readonly connected: boolean
  readonly hint: string | null
  readonly sender: string | null
  readonly postalAddress: string | null
}

export function ResendSetup({
  businessId,
  state,
  onChange,
}: {
  businessId: string
  state: ResendState
  onChange: () => void
}) {
  const [apiKey, setApiKey] = useState("")
  const [sender, setSender] = useState(state.sender ?? "")
  const [postalAddress, setPostalAddress] = useState(state.postalAddress ?? "")
  const [busy, setBusy] = useState<"key" | "disconnect" | "sender" | null>(null)
  const [error, setError] = useState<string | null>(null)

  const saveKey = async (e: FormEvent) => {
    e.preventDefault()
    if (!apiKey.trim()) return
    setBusy("key")
    setError(null)
    try {
      await api(`/api/businesses/${encodeURIComponent(businessId)}/research-connections/resend`, {
        method: "PUT",
        body: JSON.stringify({ credential: apiKey.trim() }),
      })
      setApiKey("")
      toast.success("Resend API key saved")
      onChange()
    } catch (err) {
      setError(
        err instanceof ApiError && err.tag === "CredentialFormat"
          ? "That doesn't look like a Resend API key (expected re_...)."
          : "Could not save the Resend API key. Try again.",
      )
    } finally {
      setBusy(null)
    }
  }

  const disconnectKey = async () => {
    setBusy("disconnect")
    setError(null)
    try {
      await api(`/api/businesses/${encodeURIComponent(businessId)}/research-connections/resend`, {
        method: "DELETE",
      })
      toast.success("Resend disconnected")
      onChange()
    } catch {
      setError("Could not disconnect Resend.")
    } finally {
      setBusy(null)
    }
  }

  const saveSender = async (e: FormEvent) => {
    e.preventDefault()
    if (!sender.trim() || !postalAddress.trim()) return
    setBusy("sender")
    setError(null)
    try {
      await api(`/api/businesses/${encodeURIComponent(businessId)}/prospects/sender`, {
        method: "POST",
        body: JSON.stringify({ sender: sender.trim(), postalAddress: postalAddress.trim() }),
      })
      toast.success("Verified sender saved")
      onChange()
    } catch {
      setError("Could not save sender details. Enter a valid email and mailing address.")
    } finally {
      setBusy(null)
    }
  }

  if (!state.available) {
    return (
      <p className="text-xs text-muted-foreground">
        Encrypted credential storage is not configured on this server yet.
      </p>
    )
  }

  return (
    <div className="space-y-4 text-xs">
      <div className="space-y-2">
        <p className="font-medium text-foreground">1. Resend API key</p>
        {state.connected ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-muted-foreground">
              Connected with key ending <span className="font-mono text-foreground">{state.hint ?? "••••"}</span>.
            </span>
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void disconnectKey()}>
              {busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
            </Button>
          </div>
        ) : (
          <form onSubmit={saveKey} className="space-y-2">
            <p className="text-muted-foreground">
              Create an API key for your verified sending domain in{" "}
              <a href="https://resend.com/api-keys" target="_blank" rel="noreferrer noopener" className="underline">
                Resend
              </a>
              . OpenRecord only sends drafts you explicitly approve.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.currentTarget.value)}
                placeholder="re_..."
                autoComplete="off"
                spellCheck={false}
                aria-label="Resend API key"
                className="w-72 font-mono text-xs"
              />
              <Button size="sm" type="submit" disabled={busy !== null || !apiKey.trim()}>
                {busy === "key" ? "Saving…" : "Connect Resend"}
              </Button>
            </div>
          </form>
        )}
      </div>

      <form onSubmit={saveSender} className="space-y-2 border-t border-border/60 pt-3">
        <p className="font-medium text-foreground">2. Verified sender &amp; footer</p>
        <p className="text-muted-foreground">
          Required for campaign email drafts. Every sent email includes your postal address and a one-click unsubscribe link.
        </p>
        <div className="grid max-w-lg gap-2 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label htmlFor="resend-sender" className="text-[11px] text-muted-foreground">From email</Label>
            <Input
              id="resend-sender"
              type="email"
              value={sender}
              onChange={(e) => setSender(e.currentTarget.value)}
              placeholder="hello@yourdomain.com"
              className="text-xs"
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="resend-postal" className="text-[11px] text-muted-foreground">Mailing address</Label>
            <Input
              id="resend-postal"
              value={postalAddress}
              onChange={(e) => setPostalAddress(e.currentTarget.value)}
              placeholder="123 Main St, City, State"
              className="text-xs"
            />
          </div>
        </div>
        <Button size="sm" variant="outline" type="submit" disabled={busy !== null || !sender.trim() || !postalAddress.trim()}>
          {busy === "sender" ? "Saving…" : state.sender ? "Update sender" : "Save sender"}
        </Button>
      </form>

      {error ? <p role="alert" className="text-xs text-wrong">{error}</p> : null}
    </div>
  )
}
