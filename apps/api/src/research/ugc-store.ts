// The creator library for one business: posts and ads already collected, and
// the watches that name what to collect next. Reads never call another service.
import { SqlClient } from "@effect/sql"
import { Effect } from "effect"
import { adsFromFindings, brandRollup, creatorRollup, formatStages, longRunningAds, outlierHooks, postsFromFindings, searchLibrary, type CollectedAd, type LibraryPost, type LibraryQuery } from "./ugc-library.js"

type Sql = SqlClient.SqlClient
const n = (v: unknown) => typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : v === null || v === undefined ? null : Number(v)
const s = (v: unknown) => typeof v === "string" ? v : null
const rowPost = (row: Record<string, unknown>): LibraryPost => ({
  slug: String(row["slug"]), platform: row["platform"] === "Instagram" ? "Instagram" : "TikTok", sourceUrl: String(row["source_url"]),
  account: s(row["account"]), brand: s(row["brand"]), caption: s(row["caption"]), openingLine: s(row["opening_line"]),
  hook: s(row["hook"]) ?? "Unknown", style: s(row["style"]) ?? "Unknown", topic: s(row["topic"]),
  kind: row["kind"] === "carousel" ? "carousel" : "video",
  views: n(row["views"]), likes: n(row["likes"]), comments: n(row["comments"]), saves: n(row["saves"]), shares: n(row["shares"]),
  followers: n(row["followers"]), durationSec: n(row["duration_sec"]), coverUrl: s(row["cover_url"]),
  publishedAt: row["published_at"] instanceof Date ? row["published_at"].toISOString() : s(row["published_at"]),
  paid: typeof row["paid"] === "boolean" ? row["paid"] : null,
  viewsPerFollower: null, saveRatePct: null, engagementRatePct: null, creatorSize: null, viewMultiple: null,
})
const rates = (post: LibraryPost): LibraryPost => {
  const ratio = (a: number | null, b: number | null, scale = 1) => a !== null && b ? Math.round((a / b) * scale * 100) / 100 : null
  const size = post.followers === null ? null : post.followers < 10_000 ? "Nano (<10K)" : post.followers < 100_000 ? "Micro (10K–100K)" : post.followers < 1_000_000 ? "Mid (100K–1M)" : "Large (1M+)"
  return { ...post, viewsPerFollower: ratio(post.views, post.followers), saveRatePct: ratio(post.saves, post.views, 100),
    engagementRatePct: post.views ? ratio([post.likes, post.comments, post.shares, post.saves].reduce<number>((n, x) => n + (x ?? 0), 0), post.views, 100) : null, creatorSize: size }
}

export const loadPosts = (businessId: string) => Effect.gen(function*() {
  yield* importCollected(businessId)
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT * FROM creator_posts WHERE business_id = ${businessId} ORDER BY collected_at DESC LIMIT 2000`
  return rows.map(row => rates(rowPost(row)))
})
const loadAds = (businessId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT * FROM creator_ads WHERE business_id = ${businessId} ORDER BY collected_at DESC LIMIT 500`
  return rows.map((row): CollectedAd => ({
    id: String(row["ad_id"]), network: row["network"] === "google" ? "google" : "meta", url: s(row["source_url"]), text: s(row["body"]),
    image: s(row["image_url"]), creator: s(row["creator"]), advertiser: s(row["advertiser"]),
    start: row["started_at"] instanceof Date ? row["started_at"].toISOString() : s(row["started_at"]),
    end: row["ended_at"] instanceof Date ? row["ended_at"].toISOString() : s(row["ended_at"]),
  }))
})

const upsertPosts = (sql: Sql, businessId: string, posts: ReadonlyArray<LibraryPost>) => Effect.gen(function*() {
  for (const post of posts) {
    yield* sql`INSERT INTO creator_posts (business_id, slug, platform, source_url, account, brand, caption, opening_line, hook, style, topic, kind, views, likes, comments, saves, shares, followers, duration_sec, cover_url, published_at, paid)
      VALUES (${businessId}, ${post.slug}, ${post.platform}, ${post.sourceUrl}, ${post.account}, ${post.brand}, ${post.caption}, ${post.openingLine}, ${post.hook}, ${post.style}, ${post.topic}, ${post.kind}, ${post.views}, ${post.likes}, ${post.comments}, ${post.saves}, ${post.shares}, ${post.followers}, ${post.durationSec}, ${post.coverUrl}, ${post.publishedAt}, ${post.paid})
      ON CONFLICT (business_id, source_url) DO UPDATE SET account = EXCLUDED.account, brand = COALESCE(EXCLUDED.brand, creator_posts.brand), caption = EXCLUDED.caption, opening_line = EXCLUDED.opening_line, hook = EXCLUDED.hook, style = EXCLUDED.style, topic = COALESCE(EXCLUDED.topic, creator_posts.topic), kind = EXCLUDED.kind, views = EXCLUDED.views, likes = EXCLUDED.likes, comments = EXCLUDED.comments, saves = EXCLUDED.saves, shares = EXCLUDED.shares, followers = EXCLUDED.followers, duration_sec = EXCLUDED.duration_sec, cover_url = EXCLUDED.cover_url, published_at = EXCLUDED.published_at, paid = EXCLUDED.paid, collected_at = now()`
  }
  return posts.length
})
const upsertAds = (sql: Sql, businessId: string, ads: ReadonlyArray<CollectedAd>) => Effect.gen(function*() {
  for (const ad of ads) {
    yield* sql`INSERT INTO creator_ads (business_id, network, ad_id, advertiser, source_url, body, image_url, creator, started_at, ended_at)
      VALUES (${businessId}, ${ad.network}, ${ad.id}, ${ad.advertiser}, ${ad.url}, ${ad.text}, ${ad.image}, ${ad.creator}, ${ad.start}, ${ad.end})
      ON CONFLICT (business_id, network, ad_id) DO UPDATE SET advertiser = EXCLUDED.advertiser, source_url = EXCLUDED.source_url, body = EXCLUDED.body, image_url = EXCLUDED.image_url, creator = EXCLUDED.creator, started_at = EXCLUDED.started_at, ended_at = EXCLUDED.ended_at, collected_at = now()`
  }
  return ads.length
})

export const ingestFindings = (businessId: string, operation: string, findings: Record<string, unknown> | null) => Effect.gen(function*() {
  if (!findings) return { posts: 0, ads: 0 }
  const sql = yield* SqlClient.SqlClient
  const posts = yield* upsertPosts(sql, businessId, postsFromFindings(operation, findings))
  const ads = yield* upsertAds(sql, businessId, adsFromFindings(findings))
  return { posts, ads }
})

/** Fold recent saved research into the library so a watch is not the only way a post arrives. */
export const importCollected = (businessId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT operation, findings FROM research_observations WHERE business_id = ${businessId} AND status = 'OBSERVED'
    AND operation IN ('social.tiktok_account', 'social.tiktok_search', 'social.instagram_posts', 'ads.meta_page_ads', 'ads.google_transparency')
    ORDER BY observed_at DESC NULLS LAST LIMIT 30`
  let posts = 0, ads = 0
  for (const row of rows) {
    const findings = row["findings"] && typeof row["findings"] === "object" ? row["findings"] as Record<string, unknown> : null
    const saved = yield* ingestFindings(businessId, String(row["operation"]), findings)
    posts += saved.posts; ads += saved.ads
  }
  return { posts, ads }
})

const card = (post: LibraryPost) => ({ ...post, url: post.sourceUrl, transcript: [] as Array<{ t: number; text: string }> })
export const queryCatalog = (businessId: string, input: LibraryQuery) => Effect.gen(function*() {
  const page = searchLibrary(yield* loadPosts(businessId), input)
  return { ...page, posts: page.posts.map(card), cachedAt: new Date().toISOString(), stale: false }
})
export const queryPost = (businessId: string, slug: string) => Effect.gen(function*() {
  const posts = yield* loadPosts(businessId)
  const post = posts.find(item => item.slug === slug)
  if (!post) return null
  const related = posts.filter(item => item.slug !== slug && item.hook === post.hook).slice(0, 12).map(card)
  return { post: card(post), related }
})
export const queryBrands = (businessId: string, q?: string | undefined) => Effect.map(loadPosts(businessId), posts => ({ ...brandRollup(posts, q), cachedAt: new Date().toISOString(), stale: false }))
export const queryCreators = (businessId: string, q?: string | undefined, offset = 0) => Effect.map(loadPosts(businessId), posts => ({ ...creatorRollup(posts, q, offset), cachedAt: new Date().toISOString(), stale: false }))

export const listWatches = (businessId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT id, kind, target, enabled, last_status, last_error, next_run_at FROM creator_watches WHERE business_id = ${businessId} ORDER BY kind, target LIMIT 40`
  return rows.map(row => ({ id: String(row["id"]), kind: String(row["kind"]), target: String(row["target"]), enabled: row["enabled"] === true, lastStatus: s(row["last_status"]), lastError: s(row["last_error"]), nextRunAt: row["next_run_at"] instanceof Date ? row["next_run_at"].toISOString() : s(row["next_run_at"]) }))
})
export const queryWorking = (businessId: string) => Effect.gen(function*() {
  const posts = yield* loadPosts(businessId)
  const ads = longRunningAds(yield* loadAds(businessId), Date.now())
  return { watches: yield* listWatches(businessId), outliers: outlierHooks(posts).map(card), stages: formatStages(posts), ads }
})

const HANDLE = /^@?[A-Za-z0-9._-]{1,60}$/
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/
export const WATCH_KINDS = ["tiktok_account", "instagram_account", "tiktok_search", "meta_page", "google_domain"] as const
export type WatchKind = typeof WATCH_KINDS[number]
export const normalizeTarget = (kind: WatchKind, raw: string) => {
  const target = raw.trim().replace(/^@/, "")
  if (kind === "tiktok_account" || kind === "instagram_account") return HANDLE.test(target) ? target.toLowerCase() : null
  if (kind === "tiktok_search") return target.length >= 2 && target.length <= 120 ? target : null
  if (kind === "meta_page") return /^\d{3,30}$/.test(target) ? target : null
  return DOMAIN.test(target.toLowerCase()) ? target.toLowerCase() : null
}
export const createWatch = (businessId: string, userId: string, kind: WatchKind, target: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const count = Number((yield* sql`SELECT count(*)::int AS n FROM creator_watches WHERE business_id = ${businessId}`)[0]?.["n"] ?? 0)
  if (count >= 20) return { error: "LIMIT" as const }
  const rows = yield* sql`INSERT INTO creator_watches (business_id, kind, target, created_by) VALUES (${businessId}, ${kind}, ${target}, ${userId})
    ON CONFLICT (business_id, kind, target) DO UPDATE SET target = EXCLUDED.target RETURNING id`
  return { id: String(rows[0]!["id"]) }
})
export const setWatchEnabled = (businessId: string, userId: string, id: string, enabled: boolean) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  if (enabled) {
    const enabledCount = Number((yield* sql`SELECT count(*)::int AS n FROM creator_watches WHERE business_id = ${businessId} AND enabled AND id <> ${id}`)[0]?.["n"] ?? 0)
    if (enabledCount >= 10) return { error: "LIMIT" as const }
  }
  const rows = yield* sql`UPDATE creator_watches SET enabled = ${enabled}, enabled_by = ${enabled ? userId : null}, revision = revision + 1, next_run_at = now() WHERE id = ${id} AND business_id = ${businessId} RETURNING id`
  return rows[0] ? { id } : { error: "MISSING" as const }
})
export const watchById = (businessId: string, id: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const row = (yield* sql`SELECT id, kind, target FROM creator_watches WHERE id = ${id} AND business_id = ${businessId}`)[0]
  if (!row) return null
  const kind = String(row["kind"])
  return WATCH_KINDS.includes(kind as WatchKind) ? { id: String(row["id"]), kind: kind as WatchKind, target: String(row["target"]) } : null
})
export const markWatch = (id: string, status: string, error: string | null) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`UPDATE creator_watches SET last_status = ${status}, last_error = ${error}, running_since = NULL, next_run_at = now() + interval '24 hours' WHERE id = ${id}`
})

export const watchResearch = (kind: WatchKind, target: string) => {
  if (kind === "tiktok_account") return { capability: "social.tiktok_account", input: { handle: target }, question: `Collect recent TikTok posts from @${target} for this business's creator library` }
  if (kind === "instagram_account") return { capability: "social.instagram_posts", input: { handle: target }, question: `Collect recent Instagram posts from @${target} for this business's creator library` }
  if (kind === "tiktok_search") return { capability: "social.tiktok_search", input: { query: target, period: "this-month" }, question: `Collect TikTok posts about ${target} for this business's creator library` }
  if (kind === "meta_page") return { capability: "ads.meta_page_ads", input: { pageId: target, status: "ALL" }, question: `Collect Meta ads for page ${target} to see which have kept running` }
  return { capability: "ads.google_transparency", input: { domain: target, region: "US" }, question: `Collect Google ads for ${target} to see which have kept running` }
}
