// Public posts, ads and shop listings for growth and seasonal analysis. Every
// platform's answer becomes the same post, ad or product shape, so reports can
// rank, count and date them the same way. Counts are as returned: a page is a
// page, never scaled up to a total.
import { Schema } from "effect"
import { Domain, normalizeDomain, normalizeUrl } from "../inputs.js"
import { MARKETS, taskResult } from "./defs-seo.js"
import { arr, obj, txt, num, ok, none } from "./defs-public.js"
import type { AnyEndpoint, Parsed } from "./types.js"

const Handle = Schema.String.pipe(Schema.pattern(/^@?[A-Za-z0-9._-]{1,60}$/))
const Cursor = Schema.optional(Schema.String.pipe(Schema.pattern(/^[A-Za-z0-9_=:.,+/-]{1,600}$/)))
const Query = Schema.String.pipe(Schema.minLength(2), Schema.maxLength(120))
const Day = Schema.String.pipe(Schema.pattern(/^\d{4}-\d{2}-\d{2}$/), Schema.filter(s => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s))
const Region = Schema.optional(Schema.String.pipe(Schema.pattern(/^[A-Z]{2}$/)))
const Sort = Schema.optional(Schema.Literal("latest", "popular"))
const handle = (h: string) => h.replace(/^@/, "").toLowerCase()
const SC = "https://api.scrapecreators.com"
const get = (path: string, query: Record<string, string | number | boolean | undefined>) => ({ method: "GET" as const, url: `${SC}${path}`, query })

/** The shared shape of one public post, whatever the platform. */
export const SocialPost = Schema.Struct({
  id: Schema.String, url: Schema.NullOr(Schema.String), publishedAt: Schema.NullOr(Schema.String), text: Schema.NullOr(Schema.String), image: Schema.NullOr(Schema.String),
  views: Schema.NullOr(Schema.Number), likes: Schema.NullOr(Schema.Number), comments: Schema.NullOr(Schema.Number), shares: Schema.NullOr(Schema.Number), saves: Schema.NullOr(Schema.Number),
  paid: Schema.NullOr(Schema.Boolean), author: Schema.NullOr(Schema.String), authorFollowers: Schema.NullOr(Schema.Number), durationS: Schema.NullOr(Schema.Number),
})
export type SocialPost = typeof SocialPost.Type
export const SocialPosts = Schema.Struct({ platform: Schema.String, account: Schema.NullOr(Schema.String), query: Schema.optional(Schema.NullOr(Schema.String)), posts: Schema.Array(SocialPost), next: Schema.NullOr(Schema.String) })
export const LibraryAd = Schema.Struct({ id: Schema.String, network: Schema.String, url: Schema.NullOr(Schema.String), start: Schema.NullOr(Schema.String), end: Schema.NullOr(Schema.String), text: Schema.NullOr(Schema.String), image: Schema.NullOr(Schema.String), creator: Schema.NullOr(Schema.String) })
export type LibraryAd = typeof LibraryAd.Type
export const LibraryAds = Schema.Struct({ network: Schema.String, advertiser: Schema.String, ads: Schema.Array(LibraryAd), estimate: Schema.NullOr(Schema.Number), next: Schema.NullOr(Schema.String) })
export const ShopProduct = Schema.Struct({ id: Schema.String, url: Schema.NullOr(Schema.String), title: Schema.NullOr(Schema.String), image: Schema.NullOr(Schema.String), price: Schema.NullOr(Schema.Number), listPrice: Schema.NullOr(Schema.Number), currency: Schema.NullOr(Schema.String), sold: Schema.NullOr(Schema.Number), rating: Schema.NullOr(Schema.Number), reviews: Schema.NullOr(Schema.Number) })
export type ShopProduct = typeof ShopProduct.Type
export const ShopProducts = Schema.Struct({ marketplace: Schema.String, query: Schema.String, products: Schema.Array(ShopProduct), total: Schema.NullOr(Schema.Number) })
export const TrendWeeks = Schema.Struct({ keywords: Schema.Array(Schema.String), weeks: Schema.Array(Schema.Struct({ from: Schema.String, values: Schema.Array(Schema.NullOr(Schema.Number)) })) })

const iso = (v: unknown): string | null => {
  const n = num(v)
  if (n !== null) return n > 1e9 && n < 1e11 ? new Date(n * 1000).toISOString() : n >= 1e11 && n < 1e14 ? new Date(n).toISOString() : null
  const s = txt(v, 80)
  if (!s) return null
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}
const url = (v: unknown) => { const s = txt(v, 2000); return s ? normalizeUrl(s) : null }
const first = (v: unknown) => url(arr(v)[0])
const count = (v: unknown) => { const n = num(v); return n !== null && n >= 0 ? n : null }
const flag = (v: unknown) => typeof v === "boolean" ? v : null
const cursor = (v: unknown) => { const s = txt(v, 600); return s && s !== "0" && /^[A-Za-z0-9_=:.,+/-]+$/.test(s) ? s : null }
const post = (p: Partial<SocialPost> & { id: string }): SocialPost => ({ ...{ url: null, publishedAt: null, image: null, views: null, likes: null, comments: null, shares: null, saves: null, paid: null, author: null, authorFollowers: null, durationS: null }, ...p, text: p.text ? p.text.slice(0, 600) : null })
const posts = (platform: string, account: string | null, list: SocialPost[], next: string | null, note: string, query?: string): Parsed => list.length
  ? ok({ platform, account, ...(query ? { query } : {}), posts: list.slice(0, 100), next }, { note: `${note} One page of posts as returned; engagement is the platform's public count at collection time.` })
  : none("No posts on this page. That is not proof the account never posts.")
const failed = (j: unknown): Parsed | null => { const r = obj(j); return r["success"] === false || typeof r["error"] === "string" ? { failed: "PROVIDER_FAILED" } : null }
const tiktok = (a: Record<string, unknown>) => {
  const s = obj(a["statistics"]), v = obj(a["video"]), author = obj(a["author"])
  const id = txt(a["aweme_id"], 40)
  return id ? [post({ id, url: url(a["url"]) ?? url(a["share_url"]), publishedAt: iso(a["create_time_utc"]) ?? iso(a["create_time"]), text: txt(a["desc"], 600), image: first(obj(v["cover"])["url_list"]),
    views: count(s["play_count"]), likes: count(s["digg_count"]), comments: count(s["comment_count"]), shares: count(s["share_count"]), saves: count(s["collect_count"]),
    paid: flag(a["is_paid_partnership"]) ?? (a["is_ad"] === true || a["is_ads"] === true ? true : null), author: txt(author["unique_id"], 60), authorFollowers: count(author["follower_count"]),
    durationS: (() => { const d = count(v["duration"]); return d === null ? null : d > 1000 ? Math.round(d / 1000) : d })() })] : []
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each endpoint narrows its own input through its schema
const social = (id: string, title: string, description: string, docs: string, input: Schema.Schema<any, any, never>, subject: (i: any) => string, request: (i: any) => ReturnType<typeof get>, parse: (j: unknown, i: any) => Parsed, platform = "social"): AnyEndpoint =>
  ({ id, provider: "scrapecreators", platform, title, description, label: "SEEN", input, subject, request, parse: (j: unknown, i: unknown) => failed(j) ?? parse(j, i), docs, cache: "day" })

const AccountInput = Schema.Struct({ handle: Handle, cursor: Cursor })
const SortedAccountInput = Schema.Struct({ handle: Handle, sort: Sort, cursor: Cursor })
const TikTokSearch = Schema.Struct({ query: Query, period: Schema.optional(Schema.Literal("yesterday", "this-week", "this-month", "last-3-months", "last-6-months", "all-time")), sort: Schema.optional(Schema.Literal("relevance", "most-liked", "date-posted")), cursor: Cursor })
const LinkedInInput = Schema.Struct({ url: Schema.String.pipe(Schema.pattern(/^https:\/\/(www\.)?linkedin\.com\/(company|school)\/[A-Za-z0-9_%-]{1,100}\/?$/)), page: Schema.optional(Schema.Int.pipe(Schema.between(1, 7))) })
const GoogleAdsInput = Schema.Struct({ domain: Domain, region: Region, from: Schema.optional(Day), to: Schema.optional(Day), cursor: Cursor })
const MetaPagesInput = Schema.Struct({ query: Query })
const MetaAdsInput = Schema.Struct({ pageId: Schema.String.pipe(Schema.pattern(/^\d{3,30}$/)), country: Region, status: Schema.optional(Schema.Literal("ALL", "ACTIVE", "INACTIVE")), from: Schema.optional(Day), to: Schema.optional(Day), cursor: Cursor })
const ShopInput = Schema.Struct({ query: Query, region: Region, page: Schema.optional(Schema.Int.pipe(Schema.between(1, 20))) })
const Market = Schema.String.pipe(Schema.filter(s => Object.hasOwn(MARKETS, s)))
const TrendInput = Schema.Struct({ keywords: Schema.Array(Query).pipe(Schema.minItems(1), Schema.maxItems(5)), from: Day, to: Day, market: Schema.optional(Market) }).pipe(Schema.filter(i => i.from <= i.to))

export const SOCIAL_ENDPOINTS: readonly AnyEndpoint[] = [
  social("social.instagram_posts", "An Instagram account's recent posts", "Read one page of a public Instagram account's posts and reels: caption, image, date, plays, likes, comments and the paid-partnership flag where Instagram shows it. Page on with cursor.",
    "https://docs.scrapecreators.com/v2/instagram/user/posts", AccountInput, (i: typeof AccountInput.Type) => handle(i.handle),
    i => get("/v2/instagram/user/posts", { handle: handle(i.handle), next_max_id: i.cursor, trim: true }),
    (j, i: typeof AccountInput.Type) => posts("instagram", handle(i.handle), arr(obj(j)["items"]).flatMap(x => { const r = obj(x), id = txt(r["id"], 60) ?? txt(r["pk"], 60)
      return id ? [post({ id, url: url(r["url"]) ?? (txt(r["code"], 40) ? `https://www.instagram.com/p/${txt(r["code"], 40)}/` : null), publishedAt: iso(r["taken_at"]) ?? iso(r["created_at"]), text: txt(obj(r["caption"])["text"], 600),
        image: url(obj(arr(obj(r["image_versions2"])["candidates"])[0])["url"]) ?? url(r["display_uri"]), views: count(r["play_count"]) ?? count(r["ig_play_count"]), likes: count(r["like_count"]), comments: count(r["comment_count"]),
        paid: flag(r["is_paid_partnership"]), author: handle(i.handle), durationS: count(r["video_duration"]) })] : [] }), obj(j)["more_available"] === false ? null : cursor(obj(j)["next_max_id"]), "Instagram account posts.")),
  social("social.tiktok_account", "Recent posts from one TikTok account", "Read one page of a public TikTok account's videos, latest or most popular: caption, cover, date, plays, likes, comments, shares, saves, length and paid flags. Page on with cursor; keep the same sort.",
    "https://docs.scrapecreators.com/v3/tiktok/profile/videos", SortedAccountInput, (i: typeof SortedAccountInput.Type) => handle(i.handle),
    i => get("/v3/tiktok/profile/videos", { handle: handle(i.handle), sort_by: i.sort ?? "latest", max_cursor: i.cursor, trim: true }),
    (j, i: typeof SortedAccountInput.Type) => posts("tiktok", handle(i.handle), arr(obj(j)["aweme_list"]).flatMap(x => tiktok(obj(x))), obj(j)["has_more"] === false ? null : cursor(obj(j)["max_cursor"]), "TikTok account videos.")),
  social("social.tiktok_search", "TikTok videos about a topic", "Search public TikTok videos by keyword within a recent period: creator, follower count, caption, cover, date, engagement and paid-partnership or ad flags. Use it to find creator posts about a brand or product. Results are a search sample, never every post.",
    "https://docs.scrapecreators.com/v1/tiktok/search/keyword", TikTokSearch, (i: typeof TikTokSearch.Type) => i.query.toLowerCase(),
    i => get("/v1/tiktok/search/keyword", { query: i.query, date_posted: i.period ?? "last-3-months", sort_by: i.sort ?? "relevance", cursor: i.cursor, trim: true }),
    (j, i: typeof TikTokSearch.Type) => posts("tiktok", null, arr(obj(j)["search_item_list"]).flatMap(x => tiktok(obj(obj(x)["aweme_info"]))), cursor(obj(j)["cursor"]), "TikTok keyword search sample.", i.query)),
  social("social.youtube_channel_videos", "A YouTube channel's videos", "Read one page of a YouTube channel's videos, latest or most popular: title, thumbnail, publish date and views. Page on with cursor.",
    "https://docs.scrapecreators.com/v1/youtube/channel-videos", SortedAccountInput, (i: typeof SortedAccountInput.Type) => handle(i.handle),
    i => get("/v1/youtube/channel-videos", { handle: handle(i.handle), sort: i.sort ?? "latest", continuationToken: i.cursor }),
    (j, i: typeof SortedAccountInput.Type) => posts("youtube", handle(i.handle), arr(obj(j)["videos"]).flatMap(x => { const r = obj(x), id = txt(r["id"], 40)
      return id ? [post({ id, url: url(r["url"]) ?? `https://www.youtube.com/watch?v=${id}`, publishedAt: iso(r["publishedTime"]), text: txt(r["title"], 300), image: url(r["thumbnail"]), views: count(r["viewCountInt"]), author: handle(i.handle), durationS: count(r["lengthSeconds"]) })] : [] }),
      cursor(obj(j)["continuationToken"]), "YouTube channel videos. Likes and comments are not part of this list.")),
  social("social.x_posts", "An X account's popular posts", "Read up to 100 of a public X account's popular posts (not a full timeline): text, media, date, views, likes, reposts and replies.",
    "https://docs.scrapecreators.com/v1/twitter/user-tweets", Schema.Struct({ handle: Handle }), (i: { handle: string }) => handle(i.handle),
    i => get("/v1/twitter/user-tweets", { handle: handle(i.handle), trim: true }),
    (j, i: { handle: string }) => posts("x", handle(i.handle), arr(obj(j)["tweets"]).flatMap(x => { const r = obj(x), l = obj(r["legacy"]), id = txt(r["rest_id"], 40) ?? txt(l["id_str"], 40)
      return id ? [post({ id, url: `https://x.com/${handle(i.handle)}/status/${id}`, publishedAt: iso(l["created_at"]), text: txt(l["full_text"], 600), image: url(obj(arr(obj(l["extended_entities"])["media"])[0] ?? arr(obj(l["entities"])["media"])[0])["media_url_https"]),
        views: count(obj(r["views"])["count"]), likes: count(l["favorite_count"]), comments: count(l["reply_count"]), shares: count(l["retweet_count"]), saves: count(l["bookmark_count"]), author: handle(i.handle) })] : [] }), null, "X account's popular posts, not its latest.")),
  social("social.linkedin_company_posts", "A LinkedIn company page's posts", "Read one page (1-7) of a LinkedIn company page's public posts: text, date and link. Reactions are not part of this list.",
    "https://docs.scrapecreators.com/v1/linkedin/company/posts", LinkedInInput, (i: typeof LinkedInInput.Type) => i.url.toLowerCase().replace(/\/$/, ""),
    i => get("/v1/linkedin/company/posts", { url: i.url, page: i.page ?? 1 }),
    (j, i: typeof LinkedInInput.Type) => posts("linkedin", i.url.split("/").filter(Boolean).at(-1) ?? null, arr(obj(j)["posts"]).flatMap(x => { const r = obj(x), id = txt(r["id"], 80)
      return id ? [post({ id, url: url(r["url"]), publishedAt: iso(r["datePublished"]), text: txt(r["text"], 600) })] : [] }), (i.page ?? 1) < 7 ? String((i.page ?? 1) + 1) : null, "LinkedIn company page posts.")),
  social("ads.google_transparency", "A domain's ads in Google's ad library", "List one page of an advertiser's ads from Google's public ad transparency library by domain: first and last date shown, image and ad link, plus the library's own count estimate. Spend is not public.",
    "https://docs.scrapecreators.com/v1/google/company/ads", GoogleAdsInput, (i: typeof GoogleAdsInput.Type) => normalizeDomain(i.domain)!,
    i => get("/v1/google/company/ads", { domain: normalizeDomain(i.domain)!, region: i.region, start_date: i.from, end_date: i.to, cursor: i.cursor }),
    (j, i: typeof GoogleAdsInput.Type) => {
      const ads = arr(obj(j)["ads"]).flatMap(x => { const r = obj(x), id = txt(r["creativeId"], 80)
        return id ? [{ id, network: "google", url: url(r["adUrl"]), start: iso(r["firstShown"]), end: iso(r["lastShown"]), text: null, image: url(r["imageUrl"]), creator: null }] : [] })
      return ads.length ? ok({ network: "google", advertiser: normalizeDomain(i.domain)!, ads: ads.slice(0, 100), estimate: count(obj(j)["number_of_ads_estimate"]), next: cursor(obj(j)["cursor"]) }, { note: "Google ad transparency library. Dates are first and last shown; spend and results are not public." })
        : none("No ads in Google's library for this domain and filter.")
    }, "ads"),
  social("ads.meta_pages", "Find a brand's page in Meta's ad library", "Search Meta's public ad library for advertiser pages by name, returning page ID, name, category, Instagram handle and follower counts. Pick the page whose handle or category matches before reading its ads.",
    "https://docs.scrapecreators.com/v1/facebook/adLibrary/search/companies", MetaPagesInput, (i: typeof MetaPagesInput.Type) => i.query.toLowerCase(),
    i => get("/v1/facebook/adLibrary/search/companies", { query: i.query }),
    (j) => { const pages = arr(obj(j)["searchResults"]).flatMap(x => { const r = obj(x), id = txt(r["page_id"], 40); return id ? [{ pageId: id, name: txt(r["name"], 200), category: txt(r["category"], 100), instagram: txt(r["ig_username"], 60), instagramFollowers: count(r["ig_followers"]), pageLikes: count(r["likes"]) }] : [] })
      return pages.length ? ok({ pages: pages.slice(0, 30) }, { note: "Matching advertiser pages; a name match can be another company." }) : none("No matching advertiser pages.") }, "ads"),
  social("ads.meta_page_ads", "A page's ads in Meta's ad library", "List one page of a Facebook/Instagram advertiser's ads from Meta's public ad library: start and end dates, copy, title, image or video preview, and whether it runs as branded content from a creator. Page on with cursor until it is empty to count every ad.",
    "https://docs.scrapecreators.com/v1/facebook/adLibrary/company/ads", MetaAdsInput, (i: typeof MetaAdsInput.Type) => i.pageId,
    i => get("/v1/facebook/adLibrary/company/ads", { pageId: i.pageId, country: i.country ?? "ALL", status: i.status ?? "ALL", start_date: i.from, end_date: i.to, cursor: i.cursor, trim: true }),
    (j, i: typeof MetaAdsInput.Type) => {
      const ads = arr(obj(j)["results"]).flatMap(x => { const r = obj(x), s = obj(r["snapshot"]), id = txt(r["ad_archive_id"], 40)
        return id ? [{ id, network: "meta", url: `https://www.facebook.com/ads/library/?id=${id}`, start: iso(r["start_date"]), end: r["is_active"] === true ? null : iso(r["end_date"]), text: txt(obj(s["body"])["text"], 600) ?? txt(s["title"], 300),
          image: url(obj(arr(s["videos"])[0])["video_preview_image_url"]) ?? url(obj(arr(s["images"])[0])["original_image_url"]) ?? url(obj(arr(s["images"])[0])["resized_image_url"]), creator: txt(obj(s["branded_content"])["page_name"], 200) }] : [] })
      return ads.length ? ok({ network: "meta", advertiser: i.pageId, ads: ads.slice(0, 100), estimate: count(obj(j)["searchResultsCount"]), next: cursor(obj(j)["cursor"]) }, { note: "Meta ad library. An ad still running has no end date. Spend is not public outside political ads." })
        : none("No ads in Meta's library for this page and filter.")
    }, "ads"),
  social("commerce.tiktok_shop", "TikTok Shop listings for a search", "Search TikTok Shop listings: product, shop link, image, price, list price, lifetime sold count, rating and reviews. Results differ between calls: combine several searches and say it is a sample. Sold counts are lifetime; two dated snapshots give units sold between them.",
    "https://docs.scrapecreators.com/v1/tiktok/shop/search", ShopInput, (i: typeof ShopInput.Type) => i.query.toLowerCase(),
    i => get("/v1/tiktok/shop/search", { query: i.query, region: i.region ?? "US", page: i.page ?? 1 }),
    (j, i: typeof ShopInput.Type) => {
      const products = arr(obj(j)["products"]).flatMap(x => { const r = obj(x), p = obj(r["product_price_info"]), id = txt(r["product_id"], 40)
        return id ? [{ id, url: url(obj(r["seo_url"])["canonical_url"]), title: txt(r["title"], 300), image: first(obj(r["image"])["url_list"]), price: num(p["sale_price_decimal"]), listPrice: num(p["origin_price_decimal"]),
          currency: txt(p["currency_name"], 10), sold: count(obj(r["sold_info"])["sold_count"]), rating: num(obj(r["rate_info"])["score"]), reviews: count(obj(r["rate_info"])["review_count"]) }] : [] })
      return products.length ? ok({ marketplace: "tiktok_shop", query: i.query, products: products.slice(0, 60), total: count(obj(j)["total_products"]) }, { note: "TikTok Shop search sample. Sold counts are lifetime totals at collection time." }) : none("No listings for this search.")
    }, "commerce"),
  { id: "seo.search_trend", provider: "seo_data", platform: "search", title: "Weekly search interest for up to five terms", label: "SEEN", input: TrendInput, cache: "day",
    docs: "https://docs.dataforseo.com/v3/keywords_data/dataforseo_trends/explore/live/",
    description: "Read relative weekly search interest (0-100) for one to five terms in a market between two dates. All terms share one scale within a call; separate calls are separate scales, so compare shape and timing across them, not height.",
    subject: (i: typeof TrendInput.Type) => i.keywords.map(k => k.toLowerCase()).join("|"),
    request: (i: typeof TrendInput.Type) => { const m = MARKETS[i.market ?? "US"]!; return { method: "POST", url: "https://api.dataforseo.com/v3/keywords_data/dataforseo_trends/explore/live", body: [{ keywords: i.keywords, location_code: m.location, date_from: i.from, date_to: i.to, type: "web" }] } },
    parse: (j: unknown, i: typeof TrendInput.Type) => {
      const t = taskResult(j); if ("failed" in t) return t
      const graph = t.items.map(obj).find(x => x["type"] === "dataforseo_trends_graph")
      const weeks = arr(graph?.["data"]).flatMap(x => { const r = obj(x), from = txt(r["date_from"], 20); return from ? [{ from, values: arr(r["values"]).slice(0, 5).map(v => num(v)) }] : [] })
      return weeks.length ? ok({ keywords: [...i.keywords], weeks }, { note: "Relative interest on a 0-100 scale for this call only; not search volume." }) : none("No trend data for these terms.")
    } },
]
