import { useState } from "react"
import { Link, useParams } from "react-router"
import { BookmarkIcon, FilmIcon, SearchIcon, SparklesIcon } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { PageHeader, Panel, PanelHeader } from "@/components/page"
import { api } from "@/lib/api"
import { askAgentPath } from "@/lib/nav"
import { useApi } from "@/lib/use-api"

interface UgcPost {
  readonly slug: string
  readonly title?: string
  readonly hook?: string | null
  readonly brand?: string | null
  readonly creator?: string | null
  readonly platform?: string | null
  readonly views?: number | null
  readonly saved?: boolean
}

interface UgcAggregate {
  readonly name: string
  readonly posts?: number
  readonly totalViews?: number | null
}

export function UgcPage() {
  const { id = "" } = useParams()
  const [tab, setTab] = useState<"catalog" | "working" | "brands" | "creators">("catalog")
  const [q, setQ] = useState("")
  const [savingSlug, setSavingSlug] = useState<string | null>(null)

  const catalog = useApi(
    `ugc:catalog:${id}:${q}`,
    () => api<{ posts?: ReadonlyArray<UgcPost> }>(`/api/businesses/${encodeURIComponent(id)}/ugc/catalog${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`),
  )
  const working = useApi(
    `ugc:working:${id}`,
    () => api<{ posts?: ReadonlyArray<UgcPost> }>(`/api/businesses/${encodeURIComponent(id)}/ugc/working`),
  )
  const brands = useApi(
    `ugc:brands:${id}`,
    () => api<{ brands?: ReadonlyArray<UgcAggregate> }>(`/api/businesses/${encodeURIComponent(id)}/ugc/brands`),
  )
  const creators = useApi(
    `ugc:creators:${id}`,
    () => api<{ creators?: ReadonlyArray<UgcAggregate> }>(`/api/businesses/${encodeURIComponent(id)}/ugc/creators`),
  )

  const toggleSave = async (post: UgcPost) => {
    setSavingSlug(post.slug)
    try {
      await api(`/api/businesses/${encodeURIComponent(id)}/ugc/posts/${encodeURIComponent(post.slug)}/save`, {
        method: "POST",
        body: JSON.stringify({ saved: !post.saved }),
      })
      toast.success(post.saved ? "Removed from saved" : "Saved to Creator Library")
      await Promise.all([catalog.reload(), working.reload()])
    } catch {
      toast.error("Could not update saved state")
    } finally {
      setSavingSlug(null)
    }
  }

  const posts = tab === "working" ? (working.data?.posts ?? []) : (catalog.data?.posts ?? [])

  return (
    <div className="rise-in w-full space-y-5 pb-8">
      <PageHeader
        title="Creator Ads & UGC"
        description="Collected creator posts, winning hooks, long-running ads, and competitor brand patterns."
        actions={
          <Button asChild size="sm">
            <Link to={askAgentPath(id, "Search our UGC creator library for the top-performing hooks and draft 3 ad concepts for our main offer.")}>
              <SparklesIcon className="mr-1.5 size-3.5" />Adapt hooks with agent
            </Link>
          </Button>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={tab} onValueChange={v => setTab(v as typeof tab)}>
          <TabsList>
            <TabsTrigger value="catalog">Catalog</TabsTrigger>
            <TabsTrigger value="working">Working now</TabsTrigger>
            <TabsTrigger value="brands">Brands</TabsTrigger>
            <TabsTrigger value="creators">Creators</TabsTrigger>
          </TabsList>
        </Tabs>
        {tab === "catalog" ? (
          <div className="relative w-full max-w-xs">
            <SearchIcon className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
            <Input className="h-8 pl-8 text-xs" value={q} onChange={e => setQ(e.target.value)} placeholder="Filter by hook, brand, or topic…" />
          </div>
        ) : null}
      </div>

      {tab === "brands" || tab === "creators" ? (
        <Panel className="overflow-hidden">
          <PanelHeader title={tab === "brands" ? "Brands" : "Creators"} description="Aggregated from collected posts" />
          {((tab === "brands" ? brands.data?.brands : creators.data?.creators) ?? []).length === 0 ? (
            <p className="p-5 text-xs text-muted-foreground">No {tab} collected yet. Ask the agent to research competitor ads or creator hooks.</p>
          ) : (
            <ul className="divide-y divide-border/60">
              {((tab === "brands" ? brands.data?.brands : creators.data?.creators) ?? []).map(item => (
                <li key={item.name} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                  <span className="font-medium">{item.name}</span>
                  <span className="text-xs text-muted-foreground">{item.posts ?? 0} posts{item.totalViews ? ` · ${item.totalViews.toLocaleString()} views` : ""}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      ) : (catalog.loading && !catalog.data) ? (
        <Skeleton className="h-48 rounded-xl" />
      ) : posts.length === 0 ? (
        <Panel className="space-y-2 p-6 text-xs text-muted-foreground">
          <FilmIcon className="size-4" />
          <p>No creator posts collected yet. Ask the agent to research winning ads or hooks in your category.</p>
        </Panel>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {posts.map(post => (
            <Panel key={post.slug} className="flex flex-col justify-between gap-3 p-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="outline">{post.platform ?? "UGC"}</Badge>
                  <Button size="sm" variant="ghost" disabled={savingSlug === post.slug} onClick={() => void toggleSave(post)}>
                    <BookmarkIcon className={`size-3.5 ${post.saved ? "fill-current" : ""}`} />
                  </Button>
                </div>
                <p className="text-sm font-medium">{post.hook || post.title || post.slug}</p>
                <p className="text-xs text-muted-foreground">{[post.brand, post.creator, post.views ? `${post.views.toLocaleString()} views` : null].filter(Boolean).join(" · ")}</p>
              </div>
              <Button asChild size="sm" variant="outline">
                <Link to={askAgentPath(id, `Adapt this hook for our product: "${post.hook || post.title || post.slug}"`)}>Adapt hook</Link>
              </Button>
            </Panel>
          ))}
        </div>
      )}
    </div>
  )
}
