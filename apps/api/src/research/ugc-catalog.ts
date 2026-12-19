// Creator-post tools. They read posts this business collected. A hook is
// OpenRecord's reading of the caption. Views are the platform's public count
// at collection time, not sales.
import { Effect, Schema } from "effect"
import { queryBrands, queryCatalog, queryCreators, queryPost, queryWorking } from "./ugc-store.js"
import { refuse, type AnyCapability } from "./types.js"

const filterText = (max: number) => Schema.optional(Schema.String.pipe(Schema.maxLength(max)))
export const UgcSearch = Schema.Struct({
  q: filterText(160),
  category: filterText(100),
  topic: filterText(80),
  industry: filterText(80),
  platform: Schema.optional(Schema.Literal("TikTok", "Instagram")),
  type: Schema.optional(Schema.Literal("video", "carousel")),
  kind: Schema.optional(Schema.Literal("app", "product")),
  style: filterText(80),
  hookType: filterText(80),
  creator: filterText(40),
  sort: Schema.optional(Schema.Literal("newest", "views", "reach")),
})
export type UgcSearch = typeof UgcSearch.Type
const SLUG = /^[a-z0-9][a-z0-9-]{0,40}$/
export const PostInput = Schema.Struct({ slug: Schema.String.pipe(Schema.pattern(SLUG)) })
export const UgcBrands = Schema.Struct({ q: filterText(100) })
export const UgcCreators = Schema.Struct({ q: filterText(100), offset: Schema.optional(Schema.Int.pipe(Schema.between(0, 10_000))) })
const Empty = Schema.Struct({})

const NOTE = "Posts and ads OpenRecord collected for this business from public TikTok, Instagram, and ad libraries. One search shows 24. A hook and style are OpenRecord's reading of the caption (INFERRED). Views are the platform's public count at collection time. View multiple compares a post with that account's usual views and needs three counted posts. None of this is sales or ROI. Cite the post's own sourceUrl."
const citation = (post: { sourceUrl: string; brand: string | null; openingLine: string | null; slug: string }) => ({ kind: "web" as const, id: post.sourceUrl, text: `${post.brand ?? "Creator post"}: ${post.openingLine?.slice(0, 80) ?? post.slug}` })
const top = (list: ReadonlyArray<{ value: string; count: number }>, n: number) => [...list].sort((a, b) => b.count - a.count).slice(0, n)
const none = "No posts collected for this business match. Add a watch on the UGC page and collect, or say this is unknown."

export const UGC_CATALOG_CAPABILITIES: ReadonlyArray<AnyCapability> = [
  {
    id: "ugc.catalog_search", title: "Search creator posts collected for this business", platform: "social", source: "DERIVED", label: "SEEN", cache: "day",
    description: "Search TikTok and Instagram posts already collected for this business by keyword (q), brand (category), topic, platform, type (video or carousel), hookType, style and creator size. Sorted by newest, views, or reach (view multiple). Returns up to 24 posts, the match count, and how matches split by hook, style and creator size. Collect more with a watch on the UGC page. Then read one with ugc.catalog_post.",
    input: UgcSearch, subject: (input: UgcSearch) => [input.q, input.category, input.topic, input.hookType, input.style].filter(Boolean).join(" ") || "creator posts",
    run: (ctx, input: UgcSearch) => Effect.gen(function*() {
      const page = yield* queryCatalog(ctx.businessId, input)
      const f = page.facets
      return page.posts.length ? { status: "OBSERVED" as const, findings: { count: page.count, posts: page.posts.map(p => ({ ...p, caption: p.caption?.slice(0, 300) ?? null })),
        split: { hookType: top(f.hookType, 10), style: top(f.style, 10), creatorSize: top(f.creator, 4), platform: f.platform, brands: top(f.category, 10) } },
        coverage: { note: NOTE }, citations: page.posts.slice(0, 8).map(citation) }
        : { status: "NO_DATA" as const, findings: { count: 0, posts: [] }, coverage: { note: none } }
    }),
  },
  {
    id: "ugc.catalog_post", title: "Read one collected creator post", platform: "social", source: "DERIVED", label: "SEEN", cache: "day",
    description: "Read one collected post by slug: caption, opening line, hook, style, creator, followers, views, likes, comments, saves, shares, rates, views per follower and view multiple. The slug comes from ugc.catalog_search or the UGC page.",
    input: PostInput, subject: (input: typeof PostInput.Type) => input.slug,
    run: (ctx, input: typeof PostInput.Type) => Effect.gen(function*() {
      const found = yield* queryPost(ctx.businessId, input.slug)
      return found ? { status: "OBSERVED" as const, findings: found.post, coverage: { note: NOTE }, citations: [citation(found.post)] }
        : refuse("NO_DATA", "That post is not in this business's collected posts.")
    }),
  },
  {
    id: "ugc.catalog_brands", title: "Brands in the collected creator posts", platform: "social", source: "DERIVED", label: "SEEN", cache: "day",
    description: "Brands named on collected creator posts: post counts, total and median views, median save rate and creators. Use the exact brand name as category in ugc.catalog_search. Aggregates of collected posts, not sales.",
    input: UgcBrands, subject: (input: typeof UgcBrands.Type) => input.q || "creator brands",
    run: (ctx, input: typeof UgcBrands.Type) => Effect.gen(function*() {
      const page = yield* queryBrands(ctx.businessId, input.q)
      return { status: page.brands.length ? "OBSERVED" as const : "NO_DATA" as const, findings: page, coverage: { note: NOTE } }
    }),
  },
  {
    id: "ugc.catalog_creators", title: "Creators in the collected posts", platform: "social", source: "DERIVED", label: "SEEN", cache: "day",
    description: "Creators on collected posts, filtered by q: followers, size, posts, total views and views per post, 24 at a time (offset).",
    input: UgcCreators, subject: (input: typeof UgcCreators.Type) => input.q || "creators",
    run: (ctx, input: typeof UgcCreators.Type) => Effect.gen(function*() {
      const page = yield* queryCreators(ctx.businessId, input.q, input.offset ?? 0)
      return { status: page.creators.length ? "OBSERVED" as const : "NO_DATA" as const, findings: page, coverage: { note: NOTE } }
    }),
  },
  {
    id: "ugc.outliers", title: "Creator posts well above that account's usual views", platform: "social", source: "DERIVED", label: "INFERRED", cache: "none",
    description: "Collected posts whose views are at least twice that account's median, strongest first. Needs three counted posts from the account before a multiple exists. Cite sourceUrl. This is reach, not sales.",
    input: Empty, subject: () => "outlier creator posts",
    run: (ctx) => Effect.gen(function*() {
      const page = yield* queryWorking(ctx.businessId)
      return { status: page.outliers.length ? "OBSERVED" as const : "NO_DATA" as const, findings: { posts: page.outliers }, coverage: { note: NOTE }, citations: page.outliers.slice(0, 8).map(citation) }
    }),
  },
  {
    id: "ugc.format_stage", title: "Whether a creator hook is early, spreading, or crowded", platform: "social", source: "DERIVED", label: "INFERRED", cache: "none",
    description: "Groups collected posts by hook. The multiple is each account's best post against that account's usual views. Early: two or fewer accounts and a median best multiple of 2 or more. Spreading: three or more accounts and the median best still at least 1.5. Crowded: six or more accounts and the median best under 1.5. Unknown hooks are left out. A stage is a reading of the collected sample, not the whole platform.",
    input: Empty, subject: () => "creator format stage",
    run: (ctx) => Effect.gen(function*() {
      const page = yield* queryWorking(ctx.businessId)
      return { status: page.stages.length ? "OBSERVED" as const : "NO_DATA" as const, findings: { stages: page.stages }, coverage: { note: NOTE } }
    }),
  },
  {
    id: "ugc.long_running_ads", title: "Ads still running or shown for 60 days or more", platform: "ads", source: "DERIVED", label: "SEEN", cache: "none",
    description: "Meta and Google ads collected for this business that were shown for at least 60 days. running is true when the library copy had no end date. Spend and results are not in the ad library. Cite url.",
    input: Empty, subject: () => "long-running ads",
    run: (ctx) => Effect.gen(function*() {
      const page = yield* queryWorking(ctx.businessId)
      return { status: page.ads.length ? "OBSERVED" as const : "NO_DATA" as const, findings: { ads: page.ads }, coverage: { note: "Ad library dates. 60 days or more. Spend is not public." },
        citations: page.ads.flatMap(ad => ad.url ? [{ kind: "web" as const, id: ad.url, text: ad.text?.slice(0, 80) ?? ad.id }] : []).slice(0, 8) }
    }),
  },
]
