// The public creator-post library behind the UGC page and the ugc.* agent
// tools: posts with their hook, style, transcript and figures, brand and
// creator directories, and counts for every filter.
//
// The library answers slowly for a filter combination it has not seen (over
// a minute) and returns only the first 24 posts of any search without its own
// sign-in. So every answer is kept here: fresh for six hours, then shown at
// once while a newer copy loads; when the library does not answer, the last
// copy is shown and marked stale. Copies are kept in memory and on disk, so a
// restarted API still answers at once. Identical requests in flight share one
// call. Everything that comes back is untrusted third-party data, checked
// field by field, and media is only accepted from the library's own host.
import { createHash } from "node:crypto"
import { readContainedFile, writeContainedFile } from "@openrecord/fs-containment"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { Effect, Schema } from "effect"
import type { ResearchNetService } from "./net.js"
import { refuse, type AnyCapability } from "./types.js"

const ORIGIN = "https://www.ugcformats.com"
const MEDIA = "https://ugcformatsmedia.com"
const SLUG = /^[a-z0-9][a-z0-9-]{0,199}$/
const HANDLE = /^[A-Za-z0-9._-]{1,60}$/
/** The most posts the library returns for one search without its own sign-in. */
export const PAGE = 24
const FRESH_MS = 6 * 3_600_000
const UPSTREAM_TIMEOUT_MS = 100_000

// ---------------------------------------------------------------- Cache

type Entry = { readonly at: number; readonly body: unknown }
const memory = new Map<string, Entry>()
const inflight = new Map<string, Promise<unknown>>()
let diskDir: string | null = process.env["VITEST"] ? null : (process.env["OPENRECORD_UGC_CACHE_DIR"] ?? join(tmpdir(), "openrecord-ugc-cache"))
/** Tests: forget every copy, and keep copies on disk only in `dir`. */
export const resetUgcCache = (dir: string | null = null) => { memory.clear(); inflight.clear(); diskDir = dir }

// The configured directory's parent must exist; cache failures never prevent a live read.
const fileOf = (href: string) => diskDir ? {
  root: dirname(diskDir),
  candidate: `${basename(diskDir)}/${createHash("sha256").update(href).digest("hex")}.json`,
} : null
const readDisk = async (href: string): Promise<Entry | null> => {
  const file = fileOf(href)
  if (!file) return null
  try {
    const stored = await readContainedFile(file.root, file.candidate)
    if (!stored) return null
    const e = JSON.parse(new TextDecoder().decode(stored.bytes)) as { href?: unknown; at?: unknown; body?: unknown }
    return e.href === href && typeof e.at === "number" ? { at: e.at, body: e.body } : null
  } catch { return null }
}
const remember = async (href: string, entry: Entry) => {
  if (memory.size >= 500) memory.delete(memory.keys().next().value!)
  memory.set(href, entry)
  const file = fileOf(href)
  if (file) await writeContainedFile(file.root, file.candidate, JSON.stringify({ href, ...entry }), { createParents: true }).catch(() => undefined)
}

const fetchJson = async (net: ResearchNetService, href: string): Promise<unknown> => {
  const r = await net.api(href, "json", { timeoutMs: UPSTREAM_TIMEOUT_MS })
  if (r.status !== 200 || r.failure !== null || !r.body) return null
  try { if (r.finalUrl && new URL(r.finalUrl).origin !== ORIGIN) return null } catch { return null }
  try { return JSON.parse(r.body) } catch { return null }
}
const load = (net: ResearchNetService, href: string, valid: (body: unknown) => boolean) => {
  const running = inflight.get(href)
  if (running) return running
  const p = fetchJson(net, href).then(async body => {
    if (body === null || !valid(body)) return null
    await remember(href, { at: Date.now(), body })
    return body
  }).finally(() => inflight.delete(href))
  inflight.set(href, p)
  return p
}

export interface Copy { readonly body: unknown; readonly at: number; readonly stale: boolean }
/** The library's answer: a fresh copy, else a stale one at once while a new one loads, else a new one (or the stale one if the library fails). */
export const cachedGet = async (net: ResearchNetService, href: string, valid: (body: unknown) => boolean, refresh = false): Promise<Copy | null> => {
  const kept = memory.get(href) ?? await readDisk(href)
  if (kept && !memory.has(href)) memory.set(href, kept)
  if (kept && !refresh && Date.now() - kept.at < FRESH_MS) return { ...kept, stale: false }
  if (kept && !refresh) { void load(net, href, valid); return { ...kept, stale: true } }
  const body = await load(net, href, valid)
  if (body !== null) return { body, at: Date.now(), stale: false }
  return kept ? { ...kept, stale: true } : null
}

// ---------------------------------------------------------------- Shapes

const clip = (value: unknown, length: number) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, length) || null : null
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null
const obj = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {}
const sourceLink = (value: unknown) => {
  try {
    const url = new URL(String(value ?? ""))
    if (url.protocol !== "https:" || url.username || url.password || url.port
      || !["tiktok.com", "www.tiktok.com", "instagram.com", "www.instagram.com"].includes(url.hostname.toLowerCase())) return null
    url.search = ""; url.hash = ""
    return url.href
  } catch { return null }
}
/** Media only from the library's own host, under one folder, with no query. */
export const mediaLink = (raw: unknown, kind: "covers" | "videos" | "brands" | "creators") => {
  try {
    const url = new URL(String(raw ?? ""))
    const suffix = kind === "videos" ? /\.mp4$/i : /\.(jpg|jpeg|png|webp)$/i
    return url.origin === MEDIA && !url.username && !url.password && url.pathname.startsWith(`/${kind}/`) && suffix.test(url.pathname) && !url.search && !url.hash ? url.href : null
  } catch { return null }
}
const pct = (v: unknown) => { const n = num(v); return n === null ? null : Math.round(n * 10_000) / 100 }

export const projectPost = (raw: unknown) => {
  const p = obj(raw)
  if (typeof p["slug"] !== "string" || !SLUG.test(p["slug"])) return null
  const src = obj(p["source"]), stats = obj(src["stats"]), rates = obj(src["rates"]), media = obj(p["media"])
  const views = num(p["views"]), followers = num(src["followers"])
  const transcript = Array.isArray(src["transcript"]) ? (src["transcript"] as unknown[]).slice(0, 200).flatMap(l => {
    const line = obj(l), t = num(line["t"]), text = clip(line["text"], 1000)
    return t !== null && text ? [{ t, text }] : []
  }) : []
  const handle = clip(src["creatorHandle"], 80)
  return {
    slug: p["slug"], title: clip(p["title"], 220), brand: clip(p["category"], 100), platform: clip(p["platform"], 40),
    hook: clip(p["hookType"], 60), style: clip(p["style"], 60), topic: clip(p["topic"], 80), industry: clip(p["industry"], 80),
    brandKind: clip(p["brandKind"], 40), creatorSize: clip(p["creator"], 40),
    caption: clip(src["caption"], 6000), region: clip(src["region"], 60), language: clip(src["language"], 20), sound: clip(src["sound"], 200),
    hashtags: Array.isArray(src["hashtags"]) ? (src["hashtags"] as unknown[]).flatMap(h => { const v = clip(h, 60); return v ? [v] : [] }).slice(0, 30) : [],
    durationSec: num(p["durationSec"]),
    likes: num(stats["likes"]), comments: num(stats["comments"]), saves: num(stats["saves"]), shares: num(stats["shares"]),
    engagementRatePct: pct(rates["engagement"]), saveRatePct: pct(rates["save"]),
    viewsPerFollower: num(rates["views_per_follower"]) ?? (views !== null && followers ? Math.round((views / followers) * 100) / 100 : null),
    transcript, views, publishedAt: clip(p["publishedAt"], 32), openingLine: clip(p["openingLine"], 280),
    creator: handle && HANDLE.test(handle) ? handle : null, followers,
    coverUrl: mediaLink(media["cover"], "covers"), videoUrl: mediaLink(media["video"], "videos"),
    sourceUrl: sourceLink(src["url"]), url: `${ORIGIN}/formats/${p["slug"]}`,
  }
}
export type UgcPost = NonNullable<ReturnType<typeof projectPost>>

const FACETS = ["category", "topic", "industry", "platform", "hookType", "style", "creator"] as const
const projectFacets = (raw: unknown) => Object.fromEntries(FACETS.map(k => [k, Array.isArray(obj(raw)[k])
  ? (obj(raw)[k] as unknown[]).slice(0, 500).flatMap(f => { const v = clip(obj(f)["value"], 100), n = num(obj(f)["count"]); return v && n !== null ? [{ value: v, count: n }] : [] })
  : []])) as Record<typeof FACETS[number], Array<{ value: string; count: number }>>

// ---------------------------------------------------------------- Posts

const filterText = (max: number) => Schema.optional(Schema.String.pipe(Schema.maxLength(max)))
export const UgcSearch = Schema.Struct({
  q: filterText(160),
  /** The brand's exact name, as the brand directory and the `category` filter list it. */
  category: filterText(100),
  topic: filterText(80),
  industry: filterText(80),
  platform: Schema.optional(Schema.Literal("TikTok", "Instagram")),
  type: Schema.optional(Schema.Literal("video", "carousel")),
  kind: Schema.optional(Schema.Literal("app", "product")),
  style: filterText(80),
  hookType: filterText(80),
  /** Creator size, as the `creator` filter lists it, for example "Nano (<10K)". */
  creator: filterText(40),
  sort: Schema.optional(Schema.Literal("newest", "views", "reach")),
})
export type UgcSearch = typeof UgcSearch.Type
export const PostInput = Schema.Struct({ slug: Schema.String.pipe(Schema.pattern(SLUG)) })

const isList = (b: unknown) => typeof obj(b)["count"] === "number" && Array.isArray(obj(b)["formats"])
export const catalogUrl = (input: UgcSearch) => {
  const url = new URL("/api/formats", ORIGIN)
  url.searchParams.set("limit", String(PAGE))
  for (const [key, value] of Object.entries(input)) if (value !== undefined && value !== "") url.searchParams.set(key, String(value))
  return url.href
}

export const readUgcCatalog = async (net: ResearchNetService, input: UgcSearch, refresh = false) => {
  const copy = await cachedGet(net, catalogUrl(input), isList, refresh)
  if (!copy) return null
  const b = obj(copy.body)
  const posts = (b["formats"] as unknown[]).slice(0, PAGE).flatMap(raw => { const p = projectPost(raw); return p ? [p] : [] })
  const count = num(b["count"]) ?? posts.length
  return { count, posts, facets: projectFacets(b["facets"]), limited: count > posts.length, cachedAt: new Date(copy.at).toISOString(), stale: copy.stale }
}

export const readUgcPost = async (net: ResearchNetService, slug: string, refresh = false) => {
  if (!SLUG.test(slug)) return null
  const copy = await cachedGet(net, `${ORIGIN}/api/formats/${slug}`, b => projectPost(b) !== null, refresh)
  return copy ? projectPost(copy.body) : null
}

// ---------------------------------------------------------------- Brands and creators

export const UgcBrands = Schema.Struct({ q: filterText(100) })
export const readUgcBrands = async (net: ResearchNetService, input: typeof UgcBrands.Type, refresh = false) => {
  const url = new URL("/api/brands", ORIGIN)
  if (input.q) url.searchParams.set("q", input.q)
  const copy = await cachedGet(net, url.href, b => typeof obj(b)["count"] === "number" && Array.isArray(obj(b)["brands"]), refresh)
  if (!copy) return null
  const b = obj(copy.body)
  const brands = (b["brands"] as unknown[]).slice(0, 500).flatMap(raw => {
    const r = obj(raw), slug = r["slug"], name = clip(r["name"], 100), totals = obj(r["totals"])
    if (typeof slug !== "string" || !SLUG.test(slug) || !name) return []
    return [{ slug, name, category: clip(r["category"], 100), industry: clip(r["industry"], 100), kind: clip(r["kind"], 40), about: clip(r["about"], 800),
      logoUrl: mediaLink(r["logo"], "brands"), creators: num(r["creators"]), medianViews: num(r["medianViews"]), medianSaveRatePct: pct(r["medianSaveRate"]),
      posts: num(totals["posts"]), views: num(totals["views"]), lastPost: clip(r["lastPost"], 32), dataAsOf: clip(r["dataAsOf"], 32), url: `${ORIGIN}/brands/${slug}` }]
  })
  return { count: num(b["count"]) ?? brands.length, brands, cachedAt: new Date(copy.at).toISOString(), stale: copy.stale }
}

export const UgcCreators = Schema.Struct({ q: filterText(100), offset: Schema.optional(Schema.Int.pipe(Schema.between(0, 10_000))) })
export const readUgcCreators = async (net: ResearchNetService, input: typeof UgcCreators.Type, refresh = false) => {
  const url = new URL("/api/creators", ORIGIN)
  url.searchParams.set("limit", String(PAGE))
  if (input.q) url.searchParams.set("q", input.q)
  if (input.offset) url.searchParams.set("offset", String(input.offset))
  const copy = await cachedGet(net, url.href, b => typeof obj(b)["count"] === "number" && Array.isArray(obj(b)["creators"]), refresh)
  if (!copy) return null
  const b = obj(copy.body)
  const creators = (b["creators"] as unknown[]).slice(0, PAGE).flatMap(raw => {
    const r = obj(raw), handle = clip(r["handle"], 60), totals = obj(r["totals"])
    if (!handle || !HANDLE.test(handle)) return []
    return [{ handle, platform: clip(r["platform"], 40), profileUrl: sourceLink(r["profileUrl"]), followers: num(r["followers"]), size: clip(r["size"], 40),
      category: clip(r["category"], 100), region: clip(r["region"], 20), bio: clip(r["bio"], 300), photoUrl: mediaLink(r["photo"], "creators"),
      posts: num(totals["posts"]), views: num(totals["views"]), viewsPerPost: num(r["viewsPerPost"]) }]
  })
  const count = num(b["count"]) ?? creators.length, offset = input.offset ?? 0
  return { count, offset, nextOffset: offset + creators.length < count && creators.length === PAGE ? offset + PAGE : null, creators, cachedAt: new Date(copy.at).toISOString(), stale: copy.stale }
}

// ---------------------------------------------------------------- Agent tools

const top = (list: ReadonlyArray<{ value: string; count: number }>, n: number) => [...list].sort((a, b) => b.count - a.count).slice(0, n)
const sourceNote = "Public creator-post library, read through OpenRecord's cache (cachedAt shows when). Views and classifications are the library's; it is a search-derived sample, and one search returns at most 24 posts, so narrow with filters. Views and engagement do not establish sales or ROI. Link to the library's page (url) when showing a post."
const citation = (p: UgcPost) => ({ kind: "web" as const, id: p.sourceUrl ?? p.url, text: `${p.brand ?? "Creator post"}: ${p.openingLine?.slice(0, 80) ?? p.slug}` })
export const UGC_CATALOG_CAPABILITIES: ReadonlyArray<AnyCapability> = [
  {
    id: "ugc.catalog_search", title: "Search the creator-post library (UGC examples)", platform: "social", source: "PUBLIC_API", label: "SEEN", cache: "day",
    description: "Find public TikTok and Instagram UGC examples by keyword (q), brand (category: the exact brand name), topic, industry, platform, type (video or carousel), kind (app or product brand), hookType, style and creator size, sorted by newest, views or reach. Returns up to 24 posts with opening lines, figures and source links, the total number of matches, and how matches split by hook, style, industry and creator size (facets), so you can see which formats dominate a market before reading single posts with ugc.catalog_post.",
    input: UgcSearch, subject: (input: UgcSearch) => [input.q, input.category, input.topic, input.industry, input.hookType, input.style].filter(Boolean).join(" ") || "creator posts",
    run: (ctx, input: UgcSearch) => Effect.promise(async () => {
      const page = await readUgcCatalog(ctx.net, input)
      if (!page) return refuse("UNAVAILABLE", "The creator-post library did not answer and no earlier copy is kept. Say the examples are unknown right now.")
      const f = page.facets
      return {
        status: page.posts.length ? "OBSERVED" as const : "NO_DATA" as const,
        findings: { count: page.count, posts: page.posts.map(p => ({ ...p, transcript: undefined, caption: p.caption?.slice(0, 300) ?? null })),
          split: { hookType: top(f.hookType, 10), style: top(f.style, 10), industry: top(f.industry, 10), creatorSize: top(f.creator, 4), platform: f.platform, brands: top(f.category, 10) },
          ...(page.limited ? { note: `Showing ${page.posts.length} of ${page.count}; add filters to see others.` } : {}) },
        coverage: { note: sourceNote, cachedAt: page.cachedAt, stale: page.stale },
        citations: page.posts.slice(0, 8).map(citation),
      }
    }),
  },
  {
    id: "ugc.catalog_post", title: "Read one creator post: transcript, caption and figures", platform: "social", source: "PUBLIC_API", label: "SEEN", cache: "day",
    description: "Read the timed transcript, caption, opening line, hook, style, creator and followers, views, likes, comments, saves, shares, save and engagement rates and views per follower for one library post. Pass its slug from ugc.catalog_search or the UGC page.",
    input: PostInput, subject: (input: typeof PostInput.Type) => input.slug,
    run: (ctx, input: typeof PostInput.Type) => Effect.promise(async () => {
      const post = await readUgcPost(ctx.net, input.slug)
      return post ? { status: "OBSERVED" as const, findings: post, coverage: { note: sourceNote }, citations: [citation(post)] }
        : refuse("UNAVAILABLE", "The post could not be read from the library. Say it is unknown right now.")
    }),
  },
  {
    id: "ugc.catalog_brands", title: "Browse brands in the creator-post library", platform: "social", source: "PUBLIC_API", label: "SEEN", cache: "day",
    description: "Brands with creator posts in the library, filtered by q: post counts, total and median views, median save rate, creators and industry. Use the exact brand name as category in ugc.catalog_search to read its posts. Library aggregates, not sales or ROI.",
    input: UgcBrands, subject: (input: typeof UgcBrands.Type) => input.q || "UGC brands",
    run: (ctx, input: typeof UgcBrands.Type) => Effect.promise(async () => {
      const page = await readUgcBrands(ctx.net, input)
      return page ? { status: page.brands.length ? "OBSERVED" as const : "NO_DATA" as const, findings: page, coverage: { note: sourceNote },
        citations: [{ kind: "web" as const, id: `${ORIGIN}/brands`, text: "Creator-post library brands" }] }
        : refuse("UNAVAILABLE", "The brand directory did not answer. Say it is unknown right now.")
    }),
  },
  {
    id: "ugc.catalog_creators", title: "Browse creators in the creator-post library", platform: "social", source: "PUBLIC_API", label: "SEEN", cache: "day",
    description: "Creators in the library, filtered by q (handle, name or niche): followers, size, niche, region, posts, total views and views per post, 24 at a time (offset). Use to shortlist creators whose posts travel for their size.",
    input: UgcCreators, subject: (input: typeof UgcCreators.Type) => input.q || "UGC creators",
    run: (ctx, input: typeof UgcCreators.Type) => Effect.promise(async () => {
      const page = await readUgcCreators(ctx.net, input)
      return page ? { status: page.creators.length ? "OBSERVED" as const : "NO_DATA" as const, findings: page, coverage: { note: sourceNote },
        citations: [{ kind: "web" as const, id: `${ORIGIN}/creators`, text: "Creator-post library creators" }] }
        : refuse("UNAVAILABLE", "The creator directory did not answer. Say it is unknown right now.")
    }),
  },
]
