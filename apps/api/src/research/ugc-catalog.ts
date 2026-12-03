import { Effect, Schema } from "effect"
import type { ResearchNetService } from "./net.js"
import { refuse, type AnyCapability } from "./types.js"

const ORIGIN = "https://www.ugcformats.com"
const SLUG = /^[a-z0-9][a-z0-9-]{0,199}$/
const searchFields = {
  q: Schema.optional(Schema.String.pipe(Schema.maxLength(160))),
  platform: Schema.optional(Schema.Literal("TikTok", "Instagram")),
  style: Schema.optional(Schema.String.pipe(Schema.maxLength(80))),
  hookType: Schema.optional(Schema.String.pipe(Schema.maxLength(80))),
  sort: Schema.optional(Schema.Literal("views")),
  offset: Schema.optional(Schema.Int.pipe(Schema.nonNegative(), Schema.lessThanOrEqualTo(100_000))),
}
export const UgcSearch = Schema.Struct(searchFields)
const PostInput = Schema.Struct({ slug: Schema.String.pipe(Schema.pattern(SLUG)) })

const text = Schema.optional(Schema.NullOr(Schema.String))
const number = Schema.optional(Schema.NullOr(Schema.Number.pipe(Schema.finite(), Schema.nonNegative())))
const RawPost = Schema.Struct({
  slug: Schema.String.pipe(Schema.pattern(SLUG)),
  title: text, category: text, platform: text, hookType: text, style: text, views: number, publishedAt: text, openingLine: text,
  media: Schema.optional(Schema.NullOr(Schema.Struct({ cover: text, video: text }))),
  source: Schema.optional(Schema.NullOr(Schema.Struct({ url: text, creatorHandle: text, followers: number }))),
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

const sourceNote = "UGC Formats catalog snapshot. Views and classifications are provider data. The library is a search-derived sample. Public access returns up to 24 results per search; count may include sign-in-only results. Publication date is shown when supplied."
export const UGC_CATALOG_CAPABILITIES: ReadonlyArray<AnyCapability> = [
  {
    id: "ugc.catalog_search", title: "Search the UGC Formats post library", platform: "social", source: "PUBLIC_API", label: "SEEN", cache: "day",
    description: "Find public TikTok and Instagram UGC examples by keyword, brand, hook or style. Use q for a keyword or brand name. Includes views, opening lines and source links, with offset pagination. Use ugc.catalog_post when a post slug is already known.",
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
    description: "Read the original source link, opening line, format, and metrics for one catalog post. Pass its slug from the gallery or ugc.catalog_search.",
    input: PostInput, subject: (input: typeof PostInput.Type) => input.slug,
    run: (ctx, input: typeof PostInput.Type) => Effect.promise(async () => {
      const post = project(await get(ctx.net, new URL(`/api/formats/${input.slug}`, ORIGIN)))
      return post ? {
        status: "OBSERVED" as const, findings: post, coverage: { note: sourceNote },
        citations: [{ kind: "web" as const, id: post.url, text: `UGC Formats: ${post.brand ?? post.slug}` }],
      } : refuse("UNAVAILABLE", "The UGC Formats post could not be read.")
    }),
  },
]
