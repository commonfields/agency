import { useEffect, useMemo, useState } from "react"
import { createPortal } from "react-dom"
import { useNavigate, useParams } from "react-router"
import {
  BookmarkPlusIcon,
  Building2Icon,
  ExternalLinkIcon,
  GaugeIcon,
  LayoutGridIcon,
  PlayIcon,
  RefreshCwIcon,
  UsersIcon,
  XIcon,
} from "lucide-react"
import { useChrome } from "@/components/app-shell"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { api } from "@/lib/api"
import { useApi } from "@/lib/use-api"
import { cn } from "@/lib/utils"

type UgcSection = "posts" | "brands" | "creators" | "working" | "saved"

interface UgcPost {
  readonly id: string
  readonly platform?: string
  readonly creatorHandle?: string
  readonly brand?: string
  readonly caption?: string
  readonly hook?: string
  readonly style?: string
  readonly views?: number
  readonly likes?: number
  readonly url?: string
  readonly thumbnailUrl?: string
  readonly videoUrl?: string
}

interface UgcBrand {
  readonly name: string
  readonly category?: string
  readonly postCount?: number
  readonly totalViews?: number
}

interface UgcCreator {
  readonly handle: string
  readonly platform?: string
  readonly followers?: number
  readonly postCount?: number
  readonly avgViews?: number
}

function compact(n?: number): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—"
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(Math.round(n))
}

export function UgcPage() {
  const { id = "" } = useParams()
  const navigate = useNavigate()
  const { setWorkspace } = useChrome()
  useEffect(() => {
    setWorkspace(true)
    return () => setWorkspace(false)
  }, [setWorkspace])

  const [section, setSection] = useState<UgcSection>("posts")
  const [platformFilter, setPlatformFilter] = useState<string | null>(null)
  const [styleFilter, setStyleFilter] = useState<string | null>(null)
  const [selectedPost, setSelectedPost] = useState<UgcPost | null>(null)

  const catalog = useApi(`ugc-catalog:${id}`, () =>
    api<{ posts?: UgcPost[]; items?: UgcPost[]; count?: number }>(`/api/businesses/${encodeURIComponent(id)}/ugc/catalog?limit=48`),
  )
  const working = useApi(`ugc-working:${id}`, () =>
    api<{ outliers?: UgcPost[]; posts?: UgcPost[]; items?: UgcPost[] }>(`/api/businesses/${encodeURIComponent(id)}/ugc/working`),
  )
  const brands = useApi(`ugc-brands:${id}`, () =>
    api<{ brands?: UgcBrand[]; items?: UgcBrand[] }>(`/api/businesses/${encodeURIComponent(id)}/ugc/brands`),
  )
  const creators = useApi(`ugc-creators:${id}`, () =>
    api<{ creators?: UgcCreator[]; items?: UgcCreator[] }>(`/api/businesses/${encodeURIComponent(id)}/ugc/creators`),
  )

  const posts = useMemo(() => catalog.data?.posts ?? catalog.data?.items ?? [], [catalog.data])
  const workingPosts = useMemo(() => working.data?.outliers ?? working.data?.posts ?? working.data?.items ?? [], [working.data])
  const brandList = useMemo(() => brands.data?.brands ?? brands.data?.items ?? [], [brands.data])
  const creatorList = useMemo(() => creators.data?.creators ?? creators.data?.items ?? [], [creators.data])

  const platforms = useMemo(() => [...new Set(posts.map((p) => p.platform).filter(Boolean) as string[])], [posts])
  const styles = useMemo(() => [...new Set(posts.map((p) => p.style).filter(Boolean) as string[])].slice(0, 8), [posts])

  const filteredPosts = useMemo(() => {
    return posts.filter((p) => {
      if (platformFilter && p.platform !== platformFilter) return false
      if (styleFilter && p.style !== styleFilter) return false
      return true
    })
  }, [posts, platformFilter, styleFilter])

  const navItems: Array<{ key: UgcSection; label: string; icon: typeof LayoutGridIcon; count?: number }> = [
    { key: "posts", label: "Posts", icon: LayoutGridIcon, count: posts.length },
    { key: "brands", label: "Brands", icon: Building2Icon, count: brandList.length },
    { key: "creators", label: "Creators", icon: UsersIcon, count: creatorList.length },
    { key: "working", label: "Working", icon: GaugeIcon, count: workingPosts.length },
    { key: "saved", label: "Saved research", icon: BookmarkPlusIcon },
  ]

  return (
    <div className="flex h-full min-h-0 w-full gap-2 p-2">
      {/* Desktop 232px filter sidebar */}
      <aside className="hidden w-[232px] shrink-0 flex-col overflow-y-auto px-1 pt-1 pb-6 md:flex">
        <div className="space-y-0.5">
          {navItems.map((item) => {
            const Icon = item.icon
            const on = section === item.key
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setSection(item.key)}
                className={cn(
                  "flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-xs transition-colors",
                  on ? "bg-accent font-medium text-foreground shadow-(--control-shadow)" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <Icon className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {typeof item.count === "number" && item.count > 0 ? (
                  <span className="text-[11px] tabular-nums text-muted-foreground">{item.count}</span>
                ) : null}
              </button>
            )
          })}
        </div>

        {section === "posts" && (platforms.length > 0 || styles.length > 0) ? (
          <div className="mt-5 space-y-4">
            {platforms.length > 0 ? (
              <div className="space-y-1">
                <div className="flex items-center justify-between px-2.5 text-[11px] font-medium text-muted-foreground">
                  <span>Platform</span>
                  {platformFilter ? (
                    <button type="button" onClick={() => setPlatformFilter(null)} className="text-foreground hover:underline">
                      Clear
                    </button>
                  ) : null}
                </div>
                {platforms.map((pl) => (
                  <button
                    key={pl}
                    type="button"
                    onClick={() => setPlatformFilter((prev) => (prev === pl ? null : pl))}
                    className={cn(
                      "flex h-7 w-full items-center rounded-md px-2.5 text-left text-xs capitalize transition-colors",
                      platformFilter === pl ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60",
                    )}
                  >
                    {pl}
                  </button>
                ))}
              </div>
            ) : null}

            {styles.length > 0 ? (
              <div className="space-y-1">
                <div className="flex items-center justify-between px-2.5 text-[11px] font-medium text-muted-foreground">
                  <span>Style</span>
                  {styleFilter ? (
                    <button type="button" onClick={() => setStyleFilter(null)} className="text-foreground hover:underline">
                      Clear
                    </button>
                  ) : null}
                </div>
                {styles.map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStyleFilter((prev) => (prev === st ? null : st))}
                    className={cn(
                      "flex h-7 w-full items-center rounded-md px-2.5 text-left text-xs transition-colors",
                      styleFilter === st ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60",
                    )}
                  >
                    <span className="truncate">{st}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </aside>

      {/* Main scrolling content */}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pt-4 pb-10 lg:px-7">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-foreground">
              {navItems.find((i) => i.key === section)?.label ?? "Library"}
            </h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Public creator posts, formats and outlier ads to study and adapt.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void catalog.reload()
              void working.reload()
              void brands.reload()
              void creators.reload()
            }}
          >
            <RefreshCwIcon className="mr-1.5 size-3.5" />
            Refresh
          </Button>
        </div>

        {section === "posts" || section === "working" ? (
          (section === "posts" ? catalog.loading : working.loading) && !(section === "posts" ? posts.length : workingPosts.length) ? (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-[320px] rounded-xl" />
              ))}
            </div>
          ) : (section === "posts" ? filteredPosts : workingPosts).length === 0 ? (
            <div className="rounded-xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
              No creator posts found for this filter yet.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {(section === "posts" ? filteredPosts : workingPosts).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedPost(p)}
                  className="group flex h-[336px] flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-[transform,box-shadow] hover:-translate-y-0.5 hover:shadow-md"
                >
                  <div className="relative min-h-0 flex-1 overflow-hidden bg-accent/50">
                    {p.thumbnailUrl ? (
                      <img src={p.thumbnailUrl} alt={p.caption ?? ""} loading="lazy" className="size-full object-cover" />
                    ) : (
                      <div className="flex size-full items-center justify-center text-muted-foreground">
                        <PlayIcon className="size-6 opacity-60" />
                      </div>
                    )}
                    {p.platform ? (
                      <Badge variant="secondary" className="absolute top-2 left-2 text-[10px] capitalize">
                        {p.platform}
                      </Badge>
                    ) : null}
                    {typeof p.views === "number" ? (
                      <span className="absolute right-2 bottom-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white">
                        {compact(p.views)} views
                      </span>
                    ) : null}
                  </div>
                  <div className="space-y-1 p-3">
                    <p className="line-clamp-2 text-xs font-medium text-foreground">{p.hook || p.caption || "Creator post"}</p>
                    <p className="truncate text-[11px] text-muted-foreground">
                      {p.creatorHandle ? `@${p.creatorHandle}` : p.brand ?? "Creator"}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )
        ) : section === "brands" ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {brandList.map((b) => (
              <div key={b.name} className="rounded-xl border border-border bg-card p-4">
                <p className="text-sm font-medium text-foreground">{b.name}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {b.category ?? "Brand"} · {b.postCount ?? 0} posts · {compact(b.totalViews)} views
                </p>
              </div>
            ))}
          </div>
        ) : section === "creators" ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {creatorList.map((c) => (
              <div key={c.handle} className="rounded-xl border border-border bg-card p-4">
                <p className="text-sm font-medium text-foreground">@{c.handle}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {c.platform ?? "Creator"} · {compact(c.followers)} followers · {compact(c.avgViews)} avg views
                </p>
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-xl border border-border bg-card p-8 text-center text-xs text-muted-foreground">
            Saved UGC research reports from the agent appear here.
          </div>
        )}
      </div>

      {/* Desktop post detail popup */}
      {selectedPost
        ? createPortal(
            <div
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[4px]"
              onMouseDown={(e) => {
                if (e.target === e.currentTarget) setSelectedPost(null)
              }}
            >
              <div
                role="dialog"
                aria-label="Creator post details"
                className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl md:flex-row"
              >
                <div className="flex w-full items-center justify-center bg-black md:w-72">
                  {selectedPost.videoUrl ? (
                    <video src={selectedPost.videoUrl} controls autoPlay muted playsInline className="max-h-[420px] w-full object-contain" />
                  ) : selectedPost.thumbnailUrl ? (
                    <img src={selectedPost.thumbnailUrl} alt="" className="max-h-[420px] w-full object-cover" />
                  ) : (
                    <PlayIcon className="size-8 text-white/60" />
                  )}
                </div>
                <div className="flex min-w-0 flex-1 flex-col justify-between gap-4 overflow-y-auto p-5">
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-foreground">
                          {selectedPost.creatorHandle ? `@${selectedPost.creatorHandle}` : selectedPost.brand ?? "Creator post"}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {selectedPost.platform ?? "Social"} · {compact(selectedPost.views)} views · {compact(selectedPost.likes)} likes
                        </p>
                      </div>
                      <Button variant="ghost" size="icon-sm" onClick={() => setSelectedPost(null)} aria-label="Close">
                        <XIcon className="size-4" />
                      </Button>
                    </div>
                    {selectedPost.hook ? (
                      <div>
                        <p className="text-[11px] font-medium text-muted-foreground">Hook</p>
                        <p className="mt-0.5 text-sm text-foreground">{selectedPost.hook}</p>
                      </div>
                    ) : null}
                    {selectedPost.caption ? (
                      <div>
                        <p className="text-[11px] font-medium text-muted-foreground">Caption</p>
                        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{selectedPost.caption}</p>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                    <Button
                      size="sm"
                      onClick={() => {
                        const prompt = `Analyze this creator post (${selectedPost.url ?? selectedPost.id}) and adapt its hook and format for our next campaign.`
                        setSelectedPost(null)
                        navigate(`/businesses/${id}/agent?prompt=${encodeURIComponent(prompt)}`)
                      }}
                    >
                      Ask agent to adapt
                    </Button>
                    {selectedPost.url ? (
                      <Button asChild size="sm" variant="outline">
                        <a href={selectedPost.url} target="_blank" rel="noreferrer">
                          Open post <ExternalLinkIcon className="ml-1.5 size-3.5" />
                        </a>
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
