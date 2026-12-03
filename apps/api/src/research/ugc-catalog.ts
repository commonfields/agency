import { Effect, Schema } from "effect"
import type { ResearchNetService } from "./net.js"
import { refuse, type AnyCapability } from "./types.js"

const ORIGIN = "https://www.ugcformats.com"
const SLUG = /^[a-z0-9][a-z0-9-]{0,199}$/
const searchFields = {
  q: Schema.optional(Schema.String.pipe(Schema.maxLength(160))),
  category: Schema.optional(Schema.String.pipe(Schema.maxLength(100))),
  platform: Schema.optional(Schema.Literal("TikTok", "Instagram")),
  style: Schema.optional(Schema.String.pipe(Schema.maxLength(80))),
  hookType: Schema.optional(Schema.String.pipe(Schema.maxLength(80))),
  sort: Schema.optional(Schema.Literal("views")),
  offset: Schema.optional(Schema.Int.pipe(Schema.nonNegative(), Schema.lessThanOrEqualTo(100_000))),
}
export const UgcSearch = Schema.Struct(searchFields)
export const PostInput = Schema.Struct({ slug: Schema.String.pipe(Schema.pattern(SLUG)) })

const text = Schema.optional(Schema.NullOr(Schema.String))
const number = Schema.optional(Schema.NullOr(Schema.Number.pipe(Schema.finite(), Schema.nonNegative())))
const RawPost = Schema.Struct({
  slug: Schema.String.pipe(Schema.pattern(SLUG)),
  title: text, category: text, platform: text, hookType: text, style: text, views: number, publishedAt: text, openingLine: text,
  durationSec: number,
  media: Schema.optional(Schema.NullOr(Schema.Struct({ cover: text, video: text }))),
  source: Schema.optional(Schema.NullOr(Schema.Struct({ url: text, creatorHandle: text, followers: number, caption: text, region: text,
    stats: Schema.optional(Schema.NullOr(Schema.Struct({ likes: number, comments: number, saves: number, shares: number }))),
    transcript: Schema.optional(Schema.NullOr(Schema.Array(Schema.Struct({ t: Schema.Number, text: Schema.String })))) }))),
})
const PostList = Schema.Struct({
  count: Schema.Int.pipe(Schema.nonNegative()), next: text, formats: Schema.Array(Schema.Unknown),
})

const clip = (value: string | null | undefined, length: number) => value?.trim().slice(0, length) || null
const sourceLink = (value: string | null | undefined) => {
  try {
    const url = new URL(value ?? "")
    const host = url.hostname.toLowerCase()
    if (url.protocol !== "https:" || url.username || url.password || url.port
      || !["tiktok.com", "www.tiktok.com", "instagram.com", "www.instagram.com"].includes(host)) return null
    url.search = ""
    url.hash = ""
    return url.href
  } catch { return null }
}
const mediaLink = (raw: string | null | undefined, kind: "covers" | "videos") => {
  try {
    const url = new URL(raw ?? "")
    const suffix = kind === "covers" ? /\.(jpg|jpeg|png|webp)$/i : /\.mp4$/i
    return url.origin === "https://ugcformatsmedia.com" && !url.username && !url.password
      && url.pathname.startsWith(`/${kind}/`) && suffix.test(url.pathname) && !url.search && !url.hash ? url.href : null
  } catch { return null }
}
const project = (raw: unknown) => {
  const decoded = Schema.decodeUnknownEither(RawPost)(raw)
  if (decoded._tag === "Left") return null
  const post = decoded.right
  return {
    slug: post.slug, title: clip(post.title, 220), brand: clip(post.category, 100), platform: clip(post.platform, 40),
    hook: clip(post.hookType, 60), style: clip(post.style, 60),
    caption: clip(post.source?.caption, 6000), region: clip(post.source?.region, 60), durationSec: post.durationSec ?? null,
    likes: post.source?.stats?.likes ?? null, comments: post.source?.stats?.comments ?? null,
    saves: post.source?.stats?.saves ?? null, shares: post.source?.stats?.shares ?? null,
    transcript: (post.source?.transcript ?? []).slice(0, 200).map(line => ({ t: Math.max(0, line.t), text: line.text.slice(0, 1000) })),
    views: post.views ?? null, publishedAt: clip(post.publishedAt, 32), openingLine: clip(post.openingLine, 280),
    creator: clip(post.source?.creatorHandle, 80), followers: post.source?.followers ?? null,
    coverUrl: mediaLink(post.media?.cover, "covers"), videoUrl: mediaLink(post.media?.video, "videos"),
    sourceUrl: sourceLink(post.source?.url), url: `${ORIGIN}/formats/${post.slug}`,
  }
}
const get = async (net: ResearchNetService, url: URL): Promise<unknown> => {
  const response = await net.api(url.href, "json")
  if (response.status !== 200 || response.failure !== null || !response.body || (response.finalUrl && new URL(response.finalUrl).origin !== ORIGIN)) return null
  try { return JSON.parse(response.body) } catch { return null }
}
export const readUgcCatalog = async (net: ResearchNetService, input: typeof UgcSearch.Type, limit: number) => {
  const url = new URL("/api/formats", ORIGIN)
  url.searchParams.set("limit", String(limit))
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && value !== "") url.searchParams.set(key, String(value))
  }
  const decoded = Schema.decodeUnknownEither(PostList)(await get(net, url))
  if (decoded._tag === "Left") return null
  const { count, next, formats } = decoded.right
  const posts = formats.slice(0, limit).flatMap(raw => {
    const post = project(raw)
    return post ? [post] : []
  })
  const offset = input.offset ?? 0
  return { count, offset, nextOffset: next && formats.length > 0 ? offset + formats.length : null, posts }
}

export const readUgcPost = async (net: ResearchNetService, slug: string) =>
  SLUG.test(slug) ? project(await get(net, new URL(`/api/formats/${slug}`, ORIGIN))) : null

export const UgcBrands = Schema.Struct({ q: Schema.optional(Schema.String.pipe(Schema.maxLength(100))) })
const RawBrand = Schema.Struct({
  slug: Schema.String.pipe(Schema.pattern(SLUG)), name: Schema.String, category: text, industry: text, kind: text,
  about: text, creators: number, medianViews: number, dataAsOf: text,
  totals: Schema.optional(Schema.Struct({ posts: number, views: number })),
})
export const readUgcBrands = async (net: ResearchNetService, input: typeof UgcBrands.Type) => {
  const url = new URL("/api/brands", ORIGIN)
  if (input.q) url.searchParams.set("q", input.q)
  const decoded = Schema.decodeUnknownEither(Schema.Struct({ count: Schema.Int.pipe(Schema.nonNegative()), brands: Schema.Array(Schema.Unknown) }))(await get(net, url))
  if (decoded._tag === "Left") return null
  const brands = decoded.right.brands.slice(0, 500).flatMap(raw => {
    const result = Schema.decodeUnknownEither(RawBrand)(raw)
    if (result._tag === "Left") return []
    const b = result.right
    return [{ slug: b.slug, name: b.name.slice(0, 100), category: clip(b.category, 100), industry: clip(b.industry, 100),
      kind: clip(b.kind, 40), about: clip(b.about, 800), creators: b.creators ?? null, medianViews: b.medianViews ?? null,
      posts: b.totals?.posts ?? null, views: b.totals?.views ?? null, dataAsOf: clip(b.dataAsOf, 32), url: `${ORIGIN}/brands/${b.slug}` }]
  })
  return { count: decoded.right.count, brands }
}

const sourceNote = "UGC Formats catalog snapshot. Views and classifications are provider data. The library is a search-derived sample. Public access returns up to 24 results per search; count may include sign-in-only results. Publication date is shown when supplied."
export const UGC_CATALOG_CAPABILITIES: ReadonlyArray<AnyCapability> = [
  {
    id: "ugc.catalog_search", title: "Search the UGC Formats post library", platform: "social", source: "PUBLIC_API", label: "SEEN", cache: "day",
    description: "Find public TikTok and Instagram UGC examples by keyword, brand, hook or style. Use q for a keyword or brand name, or category for the exact brand name from ugc.catalog_brands. Includes views, opening lines and source links, with offset pagination. Use ugc.catalog_post when a post slug is already known.",
    input: UgcSearch, subject: (input: typeof UgcSearch.Type) => input.q || "UGC Formats",
    run: (ctx, input: typeof UgcSearch.Type) => Effect.promise(async () => {
      const page = await readUgcCatalog(ctx.net, input, 8)
      return page ? {
        status: page.posts.length ? "OBSERVED" as const : "NO_DATA" as const,
        findings: page, coverage: { note: sourceNote },
        citations: page.posts.map(post => ({ kind: "web" as const, id: post.url, text: `UGC Formats: ${post.brand ?? post.slug}` })),
      } : refuse("UNAVAILABLE", "The UGC Formats catalog did not answer.")
    }),
  },
  {
    id: "ugc.catalog_post", title: "Read a selected UGC Formats post", platform: "social", source: "PUBLIC_API", label: "SEEN", cache: "day",
    description: "Read the caption, timed transcript, creator, original source link, opening line, format, and engagement metrics for one catalog post. Pass its slug from the gallery or ugc.catalog_search.",
    input: PostInput, subject: (input: typeof PostInput.Type) => input.slug,
    run: (ctx, input: typeof PostInput.Type) => Effect.promise(async () => {
      const post = await readUgcPost(ctx.net, input.slug)
      return post ? {
        status: "OBSERVED" as const, findings: post, coverage: { note: sourceNote },
        citations: [{ kind: "web" as const, id: post.url, text: `UGC Formats: ${post.brand ?? post.slug}` }],
      } : refuse("UNAVAILABLE", "The UGC Formats post could not be read.")
    }),
  },
  {
    id: "ugc.catalog_brands", title: "Browse UGC brands", platform: "social", source: "PUBLIC_API", label: "SEEN", cache: "day",
    description: "Browse the public UGC Formats brand directory, filtered by q. Includes provider-reported post counts, views, median views, creators and industry. Use the exact brand name as category in ugc.catalog_search to read its posts. These are catalog aggregates, not verified sales or ROI.",
    input: UgcBrands, subject: (input: typeof UgcBrands.Type) => input.q || "UGC brands",
    run: (ctx, input: typeof UgcBrands.Type) => Effect.promise(async () => {
      const page = await readUgcBrands(ctx.net, input)
      return page ? { status: page.brands.length ? "OBSERVED" as const : "NO_DATA" as const,
        findings: page, coverage: { note: sourceNote },
        citations: [{ kind: "web" as const, id: `${ORIGIN}/brands`, text: "UGC Formats brand directory" }],
      } : refuse("UNAVAILABLE", "The UGC brand directory did not answer.")
    }),
  },
]
