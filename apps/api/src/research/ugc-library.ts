// Creator posts OpenRecord collected itself. A hook is read from the caption.
// A view multiple is this post's views divided by that account's usual views.
// A format is early, spreading, or crowded from how many accounts use the hook
// and whether the multiple is still high. An ad is long-running at 60 days.
import { createHash } from "node:crypto"
import { readFormat, type PostReading } from "./formats.js"

export const PAGE = 24
const HOOK_TITLE: Record<string, string> = {
  COMPARISON: "Comparison", LISTICLE: "Listicle", TUTORIAL: "Tutorial", REVIEW: "Review",
  ANNOUNCEMENT: "Announcement", CHALLENGE: "Challenge", RELATABLE: "Relatable", STORY: "Story",
  QUESTION: "Question", SHOWCASE: "Showcase", UNKNOWN: "Unknown",
}
const STYLE_TITLE: Record<string, string> = {
  PHOTO_CAROUSEL: "Photo carousel", BORROWED_SOUND: "Borrowed sound", SHORT_LOOP: "Short loop",
  LONG_FORM: "Long form", ORIGINAL_SOUND: "Original sound", UNKNOWN: "Unknown",
}

export interface CollectedPost {
  readonly id?: string
  readonly url?: string | null
  readonly text?: string | null
  readonly views?: number | null
  readonly likes?: number | null
  readonly comments?: number | null
  readonly shares?: number | null
  readonly saves?: number | null
  readonly author?: string | null
  readonly authorFollowers?: number | null
  readonly durationS?: number | null
  readonly publishedAt?: string | null
  readonly image?: string | null
  readonly paid?: boolean | null
}
export interface LibraryPost {
  readonly slug: string
  readonly platform: "TikTok" | "Instagram"
  readonly sourceUrl: string
  readonly account: string | null
  readonly brand: string | null
  readonly caption: string | null
  readonly openingLine: string | null
  readonly hook: string
  readonly style: string
  readonly topic: string | null
  readonly kind: "video" | "carousel"
  readonly views: number | null
  readonly likes: number | null
  readonly comments: number | null
  readonly saves: number | null
  readonly shares: number | null
  readonly followers: number | null
  readonly durationSec: number | null
  readonly coverUrl: string | null
  readonly publishedAt: string | null
  readonly paid: boolean | null
  readonly viewsPerFollower: number | null
  readonly saveRatePct: number | null
  readonly engagementRatePct: number | null
  readonly creatorSize: string | null
  readonly viewMultiple: number | null
}
export interface CollectedAd {
  readonly id: string
  readonly network: "meta" | "google"
  readonly url: string | null
  readonly text: string | null
  readonly image: string | null
  readonly creator: string | null
  readonly advertiser: string | null
  readonly start: string | null
  readonly end: string | null
}
export interface LongAd {
  readonly id: string
  readonly network: "meta" | "google"
  readonly advertiser: string | null
  readonly url: string | null
  readonly text: string | null
  readonly creator: string | null
  readonly days: number
  readonly running: boolean
}

const clip = (value: unknown, length: number) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, length) || null : null
const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null
const https = (value: unknown) => {
  try {
    const url = new URL(String(value ?? ""))
    if (url.protocol !== "https:" || url.username || url.password) return null
    return url.href.slice(0, 2000)
  } catch { return null }
}
const postLink = (value: unknown) => {
  const href = https(value)
  if (!href) return null
  const host = new URL(href).hostname.toLowerCase()
  if (!["tiktok.com", "www.tiktok.com", "instagram.com", "www.instagram.com"].includes(host)) return null
  const url = new URL(href)
  url.search = ""; url.hash = ""
  return url.href
}
export const slugOf = (url: string) => `p${createHash("sha256").update(url).digest("hex").slice(0, 20)}`
export const creatorSize = (followers: number | null) => followers === null ? null
  : followers < 10_000 ? "Nano (<10K)" : followers < 100_000 ? "Micro (10K–100K)" : followers < 1_000_000 ? "Mid (100K–1M)" : "Large (1M+)"
const ratio = (a: number | null, b: number | null, scale = 1) => a !== null && b ? Math.round((a / b) * scale * 100) / 100 : null
const median = (values: ReadonlyArray<number>) => {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}
const openingOf = (caption: string | null) => {
  const text = (caption ?? "").replace(/#[\p{L}\p{N}_]+/gu, " ").replace(/\s+/g, " ").trim()
  return text ? text.slice(0, 140) : null
}

/** One public TikTok or Instagram post, or null when the link is not one of those. */
export const libraryPost = (raw: CollectedPost, platform: "TikTok" | "Instagram", topic: string | null, brand: string | null): LibraryPost | null => {
  const sourceUrl = postLink(raw.url)
  if (!sourceUrl) return null
  const caption = clip(raw.text, 600)
  const seconds = num(raw.durationS)
  const format = readFormat({ caption, kind: "video", seconds, sound: null } satisfies Pick<PostReading, "caption" | "kind" | "seconds" | "sound">)
  const style = STYLE_TITLE[format.style] ?? "Unknown"
  const views = num(raw.views), followers = num(raw.authorFollowers)
  const likes = num(raw.likes), comments = num(raw.comments), saves = num(raw.saves), shares = num(raw.shares)
  return {
    slug: slugOf(sourceUrl), platform, sourceUrl, account: clip(raw.author, 60), brand: clip(brand, 100), caption,
    openingLine: openingOf(caption), hook: HOOK_TITLE[format.hook] ?? "Unknown", style, topic: clip(topic, 80),
    kind: style === "Photo carousel" ? "carousel" : "video",
    views, likes, comments, saves, shares, followers, durationSec: seconds, coverUrl: https(raw.image),
    publishedAt: clip(raw.publishedAt, 40), paid: typeof raw.paid === "boolean" ? raw.paid : null,
    viewsPerFollower: ratio(views, followers), saveRatePct: ratio(saves, views, 100),
    engagementRatePct: views ? ratio([likes, comments, shares, saves].reduce<number>((n, x) => n + (x ?? 0), 0), views, 100) : null,
    creatorSize: creatorSize(followers), viewMultiple: null,
  }
}

/** View multiple against the account's own median, once the account has three counted posts. */
export const withMultiples = (posts: ReadonlyArray<LibraryPost>): LibraryPost[] => {
  const byAccount = new Map<string, number[]>()
  for (const post of posts) {
    if (post.account && post.views !== null) {
      const key = `${post.platform}:${post.account.toLowerCase()}`
      byAccount.set(key, [...(byAccount.get(key) ?? []), post.views])
    }
  }
  return posts.map(post => {
    const usual = post.account ? byAccount.get(`${post.platform}:${post.account.toLowerCase()}`) ?? [] : []
    const mid = usual.length >= 3 ? median(usual) : null
    return { ...post, viewMultiple: ratio(post.views, mid) }
  })
}

export interface LibraryQuery {
  readonly q?: string | undefined
  readonly category?: string | undefined
  readonly topic?: string | undefined
  readonly industry?: string | undefined
  readonly platform?: "TikTok" | "Instagram" | undefined
  readonly type?: "video" | "carousel" | undefined
  readonly kind?: "app" | "product" | undefined
  readonly style?: string | undefined
  readonly hookType?: string | undefined
  readonly creator?: string | undefined
  readonly sort?: "newest" | "views" | "reach" | undefined
}
const matches = (post: LibraryPost, input: LibraryQuery, skip?: keyof LibraryQuery) => {
  const q = input.q?.trim().toLowerCase()
  if (q && ![post.caption, post.openingLine, post.account, post.brand, post.topic, post.hook].some(v => v?.toLowerCase().includes(q))) return false
  if (skip !== "category" && input.category && post.brand?.toLowerCase() !== input.category.toLowerCase()) return false
  if (skip !== "topic" && input.topic && post.topic?.toLowerCase() !== input.topic.toLowerCase()) return false
  if (input.industry || input.kind) return false
  if (input.platform && post.platform !== input.platform) return false
  if (input.type && post.kind !== input.type) return false
  if (skip !== "style" && input.style && post.style !== input.style) return false
  if (skip !== "hookType" && input.hookType && post.hook !== input.hookType) return false
  if (skip !== "creator" && input.creator && post.creatorSize !== input.creator) return false
  return true
}
const facet = (posts: ReadonlyArray<LibraryPost>, value: (post: LibraryPost) => string | null) => {
  const counts = new Map<string, number>()
  for (const post of posts) {
    const v = value(post)
    if (v) counts.set(v, (counts.get(v) ?? 0) + 1)
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count).slice(0, 12)
}
export const searchLibrary = (posts: ReadonlyArray<LibraryPost>, input: LibraryQuery) => {
  const scored = withMultiples(posts)
  const matched = scored.filter(post => matches(post, input))
  const sorted = [...matched].sort((a, b) => {
    if (input.sort === "views") return (b.views ?? -1) - (a.views ?? -1)
    if (input.sort === "reach") return (b.viewMultiple ?? b.viewsPerFollower ?? -1) - (a.viewMultiple ?? a.viewsPerFollower ?? -1)
    return Date.parse(b.publishedAt ?? "") - Date.parse(a.publishedAt ?? "") || b.slug.localeCompare(a.slug)
  })
  return {
    count: matched.length,
    posts: sorted.slice(0, PAGE),
    limited: matched.length > PAGE,
    facets: {
      category: facet(scored.filter(post => matches(post, input, "category")), post => post.brand),
      topic: facet(scored.filter(post => matches(post, input, "topic")), post => post.topic),
      industry: [] as Array<{ value: string; count: number }>,
      platform: facet(matched, post => post.platform),
      hookType: facet(scored.filter(post => matches(post, input, "hookType")), post => post.hook),
      style: facet(scored.filter(post => matches(post, input, "style")), post => post.style),
      creator: facet(scored.filter(post => matches(post, input, "creator")), post => post.creatorSize),
    },
  }
}

export const brandRollup = (posts: ReadonlyArray<LibraryPost>, q?: string | undefined) => {
  const groups = new Map<string, LibraryPost[]>()
  for (const post of withMultiples(posts)) {
    if (!post.brand) continue
    if (q && !post.brand.toLowerCase().includes(q.toLowerCase())) continue
    groups.set(post.brand, [...(groups.get(post.brand) ?? []), post])
  }
  const brands = [...groups].map(([name, rows]) => ({
    slug: slugOf(`brand:${name.toLowerCase()}`), name, category: name, industry: null, kind: null, about: null, logoUrl: null,
    creators: new Set(rows.flatMap(row => row.account ? [row.account.toLowerCase()] : [])).size,
    posts: rows.length, views: rows.reduce((n, row) => n + (row.views ?? 0), 0),
    medianViews: median(rows.flatMap(row => row.views === null ? [] : [row.views])),
    medianSaveRatePct: median(rows.flatMap(row => row.saveRatePct === null ? [] : [row.saveRatePct])),
    lastPost: rows.map(row => row.publishedAt).filter((v): v is string => !!v).sort().at(-1) ?? null,
  })).sort((a, b) => b.views - a.views)
  return { count: brands.length, brands }
}

export const creatorRollup = (posts: ReadonlyArray<LibraryPost>, q?: string | undefined, offset = 0) => {
  const groups = new Map<string, LibraryPost[]>()
  for (const post of posts) {
    if (!post.account) continue
    const key = `${post.platform}:${post.account.toLowerCase()}`
    if (q && !post.account.toLowerCase().includes(q.toLowerCase()) && !post.topic?.toLowerCase().includes(q.toLowerCase())) continue
    groups.set(key, [...(groups.get(key) ?? []), post])
  }
  const all = [...groups].map(([, rows]) => {
    const latest = [...rows].sort((a, b) => (b.followers ?? 0) - (a.followers ?? 0))[0]!
    const views = rows.reduce((n, row) => n + (row.views ?? 0), 0)
    return {
      handle: latest.account!, platform: latest.platform, profileUrl: null, followers: latest.followers, size: latest.creatorSize,
      category: latest.brand, region: null, bio: null, photoUrl: null, posts: rows.length, views, viewsPerPost: ratio(views, rows.length),
    }
  }).sort((a, b) => (b.views ?? 0) - (a.views ?? 0))
  const creators = all.slice(offset, offset + PAGE)
  return { count: all.length, offset, nextOffset: offset + creators.length < all.length ? offset + PAGE : null, creators }
}

/** Posts at least twice the account's usual, strongest first. */
export const outlierHooks = (posts: ReadonlyArray<LibraryPost>) => withMultiples(posts)
  .filter(post => (post.viewMultiple ?? 0) >= 2)
  .sort((a, b) => (b.viewMultiple ?? 0) - (a.viewMultiple ?? 0))
  .slice(0, PAGE)

export type FormatStage = "early" | "spreading" | "crowded"
/** Early: few accounts whose best post is still twice their usual. Spreading: several accounts, best posts still high. Crowded: many accounts and the best posts have fallen back. */
export const formatStages = (posts: ReadonlyArray<LibraryPost>): Array<{ hook: string; accounts: number; posts: number; medianMultiple: number | null; stage: FormatStage }> => {
  const scored = withMultiples(posts).filter(post => post.hook !== "Unknown")
  const groups = new Map<string, LibraryPost[]>()
  for (const post of scored) groups.set(post.hook, [...(groups.get(post.hook) ?? []), post])
  return [...groups].flatMap(([hook, rows]) => {
    const accounts = new Set(rows.flatMap(row => row.account ? [`${row.platform}:${row.account.toLowerCase()}`] : [])).size
    const best = new Map<string, number>()
    for (const row of rows) {
      if (!row.account || row.viewMultiple === null) continue
      const key = `${row.platform}:${row.account.toLowerCase()}`
      best.set(key, Math.max(best.get(key) ?? 0, row.viewMultiple))
    }
    const medianMultiple = median([...best.values()])
    const stage: FormatStage | null = accounts <= 2 && (medianMultiple ?? 0) >= 2 ? "early"
      : accounts >= 6 && (medianMultiple ?? 99) < 1.5 ? "crowded"
      : accounts >= 3 && (medianMultiple ?? 0) >= 1.5 ? "spreading" : null
    return stage ? [{ hook, accounts, posts: rows.length, medianMultiple, stage }] : []
  }).sort((a, b) => a.stage.localeCompare(b.stage) || b.posts - a.posts)
}

const DAY = 86_400_000
/** An ad shown for 60 days or more. One still without an end date is still running. */
export const longRunningAds = (ads: ReadonlyArray<CollectedAd>, now: number): LongAd[] => ads.flatMap(ad => {
  const start = ad.start ? Date.parse(ad.start) : NaN
  if (Number.isNaN(start)) return []
  const end = ad.end ? Date.parse(ad.end) : now
  if (Number.isNaN(end) || end - start < 60 * DAY) return []
  return [{ id: ad.id, network: ad.network, advertiser: ad.advertiser, url: https(ad.url), text: clip(ad.text, 300), creator: clip(ad.creator, 200), days: Math.floor((end - start) / DAY), running: !ad.end }]
}).sort((a, b) => b.days - a.days).slice(0, 40)

export const postsFromFindings = (operation: string, findings: Record<string, unknown>, brand: string | null = null): LibraryPost[] => {
  const platform = operation.includes("instagram") ? "Instagram" as const : operation.includes("tiktok") ? "TikTok" as const : null
  if (!platform || !Array.isArray(findings["posts"])) return []
  const topic = clip(findings["query"], 80)
  const account = clip(findings["account"], 60)
  return findings["posts"].flatMap(raw => {
    if (!raw || typeof raw !== "object") return []
    const post = libraryPost(raw as CollectedPost, platform, topic, brand ?? account)
    return post ? [post] : []
  })
}
export const adsFromFindings = (findings: Record<string, unknown>): CollectedAd[] => {
  const network = findings["network"] === "google" ? "google" as const : findings["network"] === "meta" ? "meta" as const : null
  if (!network || !Array.isArray(findings["ads"])) return []
  const advertiser = clip(findings["advertiser"], 200)
  return findings["ads"].flatMap(raw => {
    if (!raw || typeof raw !== "object") return []
    const ad = raw as Record<string, unknown>
    const id = clip(ad["id"], 80)
    return id ? [{ id, network, url: https(ad["url"]), text: clip(ad["text"], 600), image: https(ad["image"]), creator: clip(ad["creator"], 200), advertiser, start: clip(ad["start"], 40), end: clip(ad["end"], 40) }] : []
  })
}
