// GitHub App connection + repository target binding for approved website experiments.
import { useState, type FormEvent } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { api, ApiError } from "@/lib/api"
import { GrowthExecutions, executionError } from "@/lib/growth-execution"
import { useApi } from "@/lib/use-api"

export interface GitHubRepository {
  readonly installationId: string
  readonly fullName: string
}

export interface GitHubInstallationsStatus {
  readonly repositories: ReadonlyArray<GitHubRepository>
}

export const GitHub = {
  installations: () => api<GitHubInstallationsStatus>("/api/github/installations"),
  connect: (businessId: string) =>
    api<{ authorizationUrl: string }>(`/api/businesses/${encodeURIComponent(businessId)}/github/connect`, {
      method: "POST",
      body: "{}",
    }),
  disconnect: (installationId: string) =>
    api<{ disconnected: boolean }>(`/api/github/installations/${encodeURIComponent(installationId)}/disconnect`, {
      method: "POST",
      body: "{}",
    }),
}

export function githubError(err: unknown): string {
  if (err instanceof ApiError && err.tag === "GitHubConnectionUnavailable") {
    return "GitHub App sign-in is not configured on this server yet."
  }
  return "Could not start GitHub connection. Try again."
}

export const GITHUB_CALLBACK_COPY: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "GitHub connected. Bind a repository below so approved website experiments can open pull requests." },
  failed: { ok: false, text: "GitHub connection did not finish. Try connecting again." },
  unavailable: { ok: false, text: "GitHub App sign-in is not configured on this server yet." },
}

export function GitHubSetup({
  businessId,
  repositories,
  onChange,
}: {
  businessId: string
  repositories: ReadonlyArray<GitHubRepository>
  onChange: () => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedRepo, setSelectedRepo] = useState(repositories[0]?.fullName ?? "")
  const [baseBranch, setBaseBranch] = useState("main")
  const [pathsText, setPathsText] = useState("app/, src/, content/, pages/")

  const targets = useApi(`gh-targets:${businessId}`, () => GrowthExecutions.targets(businessId))
  const sites = useApi(`gh-sites:${businessId}`, () => GrowthExecutions.sites(businessId))
  const [siteTargetId, setSiteTargetId] = useState("")

  const installations = Array.from(
    repositories.reduce((map, repo) => {
      const list = map.get(repo.installationId) ?? []
      list.push(repo.fullName)
      map.set(repo.installationId, list)
      return map
    }, new Map<string, string[]>()),
  )

  const connect = async () => {
    setBusy("connect")
    setError(null)
    try {
      const { authorizationUrl } = await GitHub.connect(businessId)
      window.location.assign(authorizationUrl)
    } catch (e) {
      setError(githubError(e))
      setBusy(null)
    }
  }

  const disconnect = async (installationId: string) => {
    setBusy(installationId)
    setError(null)
    try {
      await GitHub.disconnect(installationId)
      toast.success("GitHub installation disconnected")
      onChange()
    } catch {
      setError("Could not disconnect that GitHub installation.")
    } finally {
      setBusy(null)
    }
  }

  const bindTarget = async (e: FormEvent) => {
    e.preventDefault()
    const repoName = selectedRepo || repositories[0]?.fullName || ""
    const [owner, repository] = repoName.split("/")
    const chosenSite = siteTargetId || sites.data?.sites[0]?.id || ""
    const allowedPaths = pathsText.split(/[,\n]/).map(s => s.trim()).filter(Boolean)
    if (!owner || !repository || !chosenSite || !allowedPaths.length) {
      setError("Select a repository, website, base branch, and at least one allowed path.")
      return
    }
    setBusy("bind")
    setError(null)
    try {
      await GrowthExecutions.connect(businessId, {
        owner,
        repository,
        baseBranch: baseBranch.trim() || "main",
        siteTargetId: chosenSite,
        allowedPaths,
        idempotencyKey: crypto.randomUUID(),
      })
      toast.success(`Bound ${owner}/${repository} to this business`)
      await targets.reload()
      onChange()
    } catch (err) {
      setError(executionError(err))
    } finally {
      setBusy(null)
    }
  }

  const boundTargets = targets.data?.targets ?? []
  const siteChoices = sites.data?.sites ?? []

  return (
    <div className="space-y-4 text-xs">
      <p className="text-muted-foreground">
        OpenRecord opens pull requests for approved website and SEO experiments. It never merges or pushes directly to your main branch.
      </p>

      {installations.length > 0 ? (
        <ul className="divide-y divide-border/60 rounded-lg border border-border/70 bg-background/60">
          {installations.map(([installationId, repos]) => (
            <li key={installationId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
              <div className="min-w-0">
                <p className="font-mono text-xs text-foreground">{repos.join(", ")}</p>
                <p className="text-[11px] text-muted-foreground">Installation #{installationId}</p>
              </div>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void disconnect(installationId)}>
                {busy === installationId ? "Disconnecting…" : "Disconnect"}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={installations.length ? "outline" : "default"} disabled={busy !== null} onClick={() => void connect()}>
          {busy === "connect" ? "Opening GitHub…" : installations.length ? "Add or update repositories" : "Connect GitHub App"}
        </Button>
      </div>

      {/* Port of desktop's channel_setup.rs: bind repository, branch, and allowed paths to this business */}
      {boundTargets.length > 0 ? (
        <div className="space-y-2 border-t border-border/60 pt-3">
          <p className="font-medium text-foreground">Connected website repositories</p>
          <ul className="divide-y divide-border/60 rounded-lg border border-border/70 bg-background/60">
            {boundTargets.map(t => (
              <li key={t.id} className="space-y-0.5 px-3 py-2.5">
                <p className="font-mono text-xs text-foreground">{t.owner}/{t.repository} ({t.baseBranch})</p>
                <p className="text-[11px] text-muted-foreground">Allowed paths: {t.allowedPaths.join(", ")}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {repositories.length > 0 && siteChoices.length > 0 ? (
        <form onSubmit={bindTarget} className="space-y-3 border-t border-border/60 pt-3">
          <p className="font-medium text-foreground">Bind repository to this business</p>
          <div className="grid max-w-xl gap-2.5 sm:grid-cols-2">
            <div className="grid gap-1">
              <Label htmlFor="gh-repo" className="text-[11px] text-muted-foreground">Repository</Label>
              <select
                id="gh-repo"
                value={selectedRepo || repositories[0]?.fullName || ""}
                onChange={e => setSelectedRepo(e.currentTarget.value)}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
              >
                {repositories.map(r => (
                  <option key={r.fullName} value={r.fullName}>{r.fullName}</option>
                ))}
              </select>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="gh-branch" className="text-[11px] text-muted-foreground">Base branch</Label>
              <Input id="gh-branch" value={baseBranch} onChange={e => setBaseBranch(e.currentTarget.value)} placeholder="main" className="h-8 text-xs" />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="gh-site" className="text-[11px] text-muted-foreground">Website</Label>
              <select
                id="gh-site"
                value={siteTargetId || siteChoices[0]?.id || ""}
                onChange={e => setSiteTargetId(e.currentTarget.value)}
                className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
              >
                {siteChoices.map(s => (
                  <option key={s.id} value={s.id}>{s.canonicalOrigin}</option>
                ))}
              </select>
            </div>
            <div className="grid gap-1">
              <Label htmlFor="gh-paths" className="text-[11px] text-muted-foreground">Allowed paths (comma-separated)</Label>
              <Input id="gh-paths" value={pathsText} onChange={e => setPathsText(e.currentTarget.value)} placeholder="app/, content/" className="h-8 text-xs" />
            </div>
          </div>
          <Button size="sm" variant="outline" type="submit" disabled={busy !== null}>
            {busy === "bind" ? "Binding…" : "Bind repository"}
          </Button>
        </form>
      ) : null}

      {error ? <p role="alert" className="text-xs text-wrong">{error}</p> : null}
    </div>
  )
}
