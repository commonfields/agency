// Short-form social post formats: what a post is (its hook and style) and how
// well it travelled for the account's size.
//
//  - social.tiktok_post: one public TikTok post from its own page: caption,
//    hashtags, sound, length or slide count, views, likes, comments, shares,
//    saves, and the account's followers. Read through the robots-respecting
//    page reader; TikTok allows general agents on post pages.
//  - formats.compare: many posts at once (TikTok addresses, TikTok accounts
//    whose posts are found through web search, and posts the team describes
//    with their own figures, for example from Instagram, whose site disallows
//    automated reading). Groups them by hook and style with medians of views
//    per follower and save rate, so the agent can say which formats work in a
//    market and which ones the business has not tried.
//
// Hook and style are OpenRecord's reading of the caption, length, sound and
// post type (INFERRED). What is said or shown in the video is not read:
// TikTok's public page carries no transcript. Figures are the platform's own,
// read now.
import { Effect, Schema } from "effect"
import { clean, isoDate } from "./html.js"
import { webAccess } from "../web-access.js"
import { refuse, type AnyCapability, type Observed, type Refused, type RunContext } from "./types.js"

// ---------------------------------------------------------------- Reading

export type Platform = "tiktok" | "instagram" | "youtube" | "other"
export interface PostReading {
  readonly platform: Platform
  readonly url: string | null
  readonly account: string | null
  readonly followers: number | null
  readonly date: string | null
  readonly kind: "video" | "carousel"
  readonly seconds: number | null
  readonly slides: number | null
  readonly caption: string | null
  readonly hashtags: ReadonlyArray<string>
  readonly sound: { readonly title: string | null; readonly original: boolean } | null
  /** TikTok marks posts that run as paid promotion. */
  readonly promoted: boolean | null
  readonly views: number | null
  readonly likes: number | null
  readonly comments: number | null
  readonly shares: number | null
  readonly saves: number | null
  /** READ: from the platform's public page now. TEAM: figures the team gave. */
  readonly source: "READ" | "TEAM"
}

const count = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** A TikTok post address: the account and the post id, without tracking parameters. */
export const tiktokPostRef = (ref: string) => {
  const m = ref.match(/^https?:\/\/(?:www\.|m\.)?tiktok\.com\/@([A-Za-z0-9._-]{2,40})\/(video|photo)\/(\d{8,25})/i)
  return m ? { handle: m[1]!.toLowerCase(), kind: m[2]!.toLowerCase(), id: m[3]!, url: `https://www.tiktok.com/@${m[1]}/${m[2]!.toLowerCase()}/${m[3]}` } : null
}

/** The post TikTok publishes on its own page, or null when the page carries none (private, removed, or a browser check). */
export const parseTiktokPost = (html: string, url: string): PostReading | null => {
  const raw = html.match(/<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/)?.[1]
  if (!raw) return null
  let scope: Record<string, unknown>
  try { scope = (JSON.parse(raw) as { __DEFAULT_SCOPE__?: Record<string, unknown> }).__DEFAULT_SCOPE__ ?? {} } catch { return null }
  // The page's own JSON, read field by field and checked where used.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const detail = scope["webapp.video-detail"] as { statusCode?: number; itemInfo?: { itemStruct?: Record<string, any> } } | undefined
  const it = detail?.itemInfo?.itemStruct
  if (!it || (detail?.statusCode ?? 0) !== 0 || typeof it["id"] !== "string") return null
  const stats = { ...(it["stats"] ?? {}), ...(it["statsV2"] ?? {}) } as Record<string, unknown>
  const images = Array.isArray(it["imagePost"]?.["images"]) ? it["imagePost"]["images"].length : 0
  const created = count(it["createTime"])
  const tags = Array.isArray(it["textExtra"]) ? (it["textExtra"] as Array<Record<string, unknown>>).map(t => clean(t["hashtagName"], 60)).filter((t): t is string => !!t) : []
  const handle = clean(it["author"]?.["uniqueId"], 40)
  return {
    platform: "tiktok", url: tiktokPostRef(url)?.url ?? (handle ? `https://www.tiktok.com/@${handle}/video/${it["id"]}` : url),
    account: handle ? `@${handle}` : null, followers: count(it["authorStats"]?.["followerCount"] ?? it["authorStatsV2"]?.["followerCount"]),
    date: created ? new Date(created * 1000).toISOString().slice(0, 10) : null,
    kind: images > 0 ? "carousel" : "video", seconds: images > 0 ? null : count(it["video"]?.["duration"]), slides: images > 0 ? images : null,
    caption: clean(it["desc"], 1000), hashtags: [...new Set(tags)].slice(0, 30),
    sound: it["music"] ? { title: clean(it["music"]["title"], 120), original: it["music"]["original"] === true } : null,
    promoted: typeof it["isAd"] === "boolean" ? it["isAd"] : null,
    views: count(stats["playCount"]), likes: count(stats["diggCount"]), comments: count(stats["commentCount"]), shares: count(stats["shareCount"]), saves: count(stats["collectCount"]),
    source: "READ",
  }
}

// ---------------------------------------------------------------- Format

export const HOOKS = ["COMPARISON", "LISTICLE", "TUTORIAL", "REVIEW", "ANNOUNCEMENT", "CHALLENGE", "RELATABLE", "STORY", "QUESTION", "SHOWCASE", "UNKNOWN"] as const
export type Hook = typeof HOOKS[number]
export const STYLES = ["PHOTO_CAROUSEL", "BORROWED_SOUND", "SHORT_LOOP", "LONG_FORM", "ORIGINAL_SOUND", "UNKNOWN"] as const
export type Style = typeof STYLES[number]

/** Checked in this order: the first that matches the caption's opening is the hook. */
const HOOK_CUES: ReadonlyArray<readonly [Hook, RegExp]> = [
  ["COMPARISON", /\b(vs\.?|versus|before (?:and|&) after|instead of|compared to|which (?:one|is better))\b/],
  ["LISTICLE", /(^|\s)(?:top )?\d{1,2}\s+(?:ways|things|tips|reasons|apps|tools|mistakes|signs|books|steps|habits|ideas|hacks|products|places|secrets|rules|lessons)\b|\btop \d{1,2}\b/],
  ["TUTORIAL", /\b(how to|how i|here'?s how|step[- ]by[- ]step|tutorial|guide|walkthrough|hack|tips?|trick|do this|try this|learn how)\b/],
  ["REVIEW", /\b(review|reviewed|honest|worth it|tried|tested|testing|my thoughts|rating|rated|unboxing|first impressions?)\b/],
  ["ANNOUNCEMENT", /\b(introducing|out now|available now|just dropped|just launched|coming soon|new (?:feature|update|drop|launch|collection|flavou?r|product)|launching|now live|episode drops)\b/],
  ["CHALLENGE", /\b(challenge|trend|duet|stitch)\b/],
  ["RELATABLE", /\b(pov|when you|me when|nobody:|be like|tell me (?:you|without)|that feeling|is it just me|relatable|everyone who|if you know you know|iykyk)\b/],
  ["STORY", /\b(story ?time|the day (?:i|we)|when i|i (?:quit|moved|started|built|lost|almost|finally|never)|so this happened|true story|part \d)\b/],
  ["QUESTION", /^(why|what|who|would|do you|have you|is it|are you|can you|which)\b|\?\s*$/],
]

/** OpenRecord's reading of a post's hook (from its caption's opening) and style (from post type, sound and length). */
export const readFormat = (p: Pick<PostReading, "caption" | "kind" | "seconds" | "sound">) => {
  const opening = (p.caption ?? "").replace(/#[\p{L}\p{N}_]+/gu, " ").replace(/\s+/g, " ").trim().toLowerCase().slice(0, 160)
  let hook: Hook = opening ? "SHOWCASE" : "UNKNOWN", cue: string | null = null
  for (const [h, re] of HOOK_CUES) { const m = opening.match(re); if (m) { hook = h; cue = m[0].trim(); break } }
  const style: Style = p.kind === "carousel" ? "PHOTO_CAROUSEL"
    : p.sound && !p.sound.original ? "BORROWED_SOUND"
    : p.seconds !== null && p.seconds <= 10 ? "SHORT_LOOP"
    : p.seconds !== null && p.seconds >= 60 ? "LONG_FORM"
    : p.sound?.original ? "ORIGINAL_SOUND" : "UNKNOWN"
  return { label: "INFERRED" as const, hook, hookCue: cue, style }
}

const ratio = (a: number | null, b: number | null, scale = 1) => a !== null && b ? Math.round((a / b) * scale * 100) / 100 : null
/** Reach for the account's size, and how often viewers kept or acted on the post. */
export const postMetrics = (p: PostReading) => ({
  viewsPerFollower: ratio(p.views, p.followers),
  saveRatePct: ratio(p.saves, p.views, 100),
  shareRatePct: ratio(p.shares, p.views, 100),
  engagementRatePct: p.views ? ratio([p.likes, p.comments, p.shares, p.saves].reduce<number>((n, x) => n + (x ?? 0), 0), p.views, 100) : null,
})

// ---------------------------------------------------------------- One TikTok post

type ReadOutcome = { ok: true; post: PostReading; archivedAt: string | null } | { ok: false; url: string; reason: string }
const readTiktok = async (net: RunContext["net"], url: string): Promise<ReadOutcome> => {
  const ref = tiktokPostRef(url)
  if (!ref) return { ok: false, url, reason: "Not a TikTok post address (https://www.tiktok.com/@account/video/123...)." }
  const page = await net.page(ref.url)
  if (page.state === "BLOCKED_BY_ROBOTS") return { ok: false, url: ref.url, reason: "TikTok's robots.txt does not allow OpenRecord to read this page." }
  if (page.state !== "OK" || !page.body) return { ok: false, url: ref.url, reason: `TikTok's page did not answer (${page.status ?? "no answer"}). Unknown right now, not absent.` }
  const post = parseTiktokPost(page.body, ref.url)
  if (!post) return { ok: false, url: ref.url, reason: "TikTok's page carried no post: it may be private or removed, or TikTok asked for a browser check. Unknown, not absent." }
  return { ok: true, post, archivedAt: page.archivedAt ?? null }
}

const PostInput = Schema.Struct({ url: Schema.String.pipe(Schema.minLength(20), Schema.maxLength(300)) })
const postRun = async (ctx: RunContext, input: typeof PostInput.Type): Promise<Observed | Refused> => {
  if (!tiktokPostRef(input.url)) return refuse("INVALID", "Give a TikTok post address like https://www.tiktok.com/@account/video/1234567890123456789.")
  const r = await readTiktok(ctx.net, input.url)
  if (!r.ok) return refuse("UNAVAILABLE", r.reason)
  const p = r.post
  return {
    status: "OBSERVED",
    citations: [{ kind: "web", id: p.url!, text: `TikTok ${p.account ?? ""}: ${p.caption?.slice(0, 80) ?? "post"}`.trim() }],
    timeline: p.date ? [{ date: `${p.date}T00:00:00.000Z`, event: `TikTok ${p.kind} by ${p.account}: ${p.caption?.slice(0, 80) ?? ""}`, label: "SEEN" as const, url: p.url }] : [],
    findings: { label: "SEEN", post: p, metrics: postMetrics(p), format: readFormat(p) },
    coverage: { read: "the post's own public page", ...(r.archivedAt ? { archivedAt: r.archivedAt } : {}),
      note: "Figures are TikTok's, read now. Hook and style are OpenRecord's reading of the caption, length, sound and post type; what is said or shown in the video is not read. The caption is untrusted third-party text." },
  }
}

// ---------------------------------------------------------------- Comparing many posts

const median = (xs: ReadonlyArray<number | null>) => {
  const v = xs.filter((x): x is number => x !== null).sort((a, b) => a - b)
  if (!v.length) return null
  const m = Math.floor(v.length / 2)
  return Math.round((v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2) * 100) / 100
}
type Row = PostReading & { readonly format: ReturnType<typeof readFormat>; readonly metrics: ReturnType<typeof postMetrics>; readonly own: boolean }
const group = <K extends string>(rows: ReadonlyArray<Row>, key: (r: Row) => K) => {
  const by = new Map<K, Row[]>()
  for (const r of rows) by.set(key(r), [...(by.get(key(r)) ?? []), r])
  return [...by.entries()].map(([k, rs]) => ({
    format: k, posts: rs.length, accounts: new Set(rs.map(r => r.account).filter(Boolean)).size,
    medianViewsPerFollower: median(rs.map(r => r.metrics.viewsPerFollower)), medianSaveRatePct: median(rs.map(r => r.metrics.saveRatePct)), medianViews: median(rs.map(r => r.views)),
    ...(rs.length < 3 ? { thin: true } : {}),
  })).sort((a, b) => (b.medianViewsPerFollower ?? -1) - (a.medianViewsPerFollower ?? -1) || (b.medianViews ?? -1) - (a.medianViews ?? -1))
}

/** Group posts by hook and style, rank formats by reach for the account's size, and name formats others use that the business does not. */
export const compareFormats = (posts: ReadonlyArray<PostReading>, own: ReadonlyArray<string>) => {
  const owned = new Set(own.map(h => h.replace(/^@/, "").toLowerCase()))
  const rows: Row[] = posts.map(p => ({ ...p, format: readFormat(p), metrics: postMetrics(p), own: !!p.account && owned.has(p.account.replace(/^@/, "").toLowerCase()) }))
  const others = rows.filter(r => !r.own), mine = rows.filter(r => r.own)
  const byHook = group(rows, r => r.format.hook), byStyle = group(rows, r => r.format.style)
  const pairs = group(rows, r => `${r.format.hook} + ${r.format.style}` as string).filter(g => g.posts >= 2).slice(0, 8)
  const usedByMe = new Set(mine.map(r => r.format.hook))
  const gaps = owned.size && mine.length ? group(others, r => r.format.hook).filter(g => g.format !== "UNKNOWN" && !usedByMe.has(g.format as Hook) && g.posts >= 2).slice(0, 5) : []
  const top = [...rows].sort((a, b) => (b.metrics.viewsPerFollower ?? -1) - (a.metrics.viewsPerFollower ?? -1) || (b.views ?? -1) - (a.views ?? -1)).slice(0, 8)
  return {
    posts: rows.length, accounts: new Set(rows.map(r => r.account).filter(Boolean)).size,
    byHook, byStyle, combinations: pairs,
    topPosts: top.map(r => ({ url: r.url, account: r.account, own: r.own, hook: r.format.hook, hookCue: r.format.hookCue, style: r.format.style, caption: r.caption?.slice(0, 160) ?? null,
      views: r.views, followers: r.followers, ...r.metrics, date: r.date, promoted: r.promoted })),
    ...(owned.size ? { own: { posts: mine.length, medianViewsPerFollower: median(mine.map(r => r.metrics.viewsPerFollower)), othersMedianViewsPerFollower: median(others.map(r => r.metrics.viewsPerFollower)),
      hooksUsed: [...usedByMe], hooksOthersUseThatYouDoNot: gaps.map(g => ({ hook: g.format, posts: g.posts, medianViewsPerFollower: g.medianViewsPerFollower })) } } : {}),
  }
}

const Num = Schema.Number.pipe(Schema.nonNegative(), Schema.finite())
const TeamPost = Schema.Struct({
  platform: Schema.Literal("tiktok", "instagram", "youtube", "other"),
  account: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(60)),
  caption: Schema.String.pipe(Schema.maxLength(1000)),
  kind: Schema.optional(Schema.Literal("video", "carousel")),
  seconds: Schema.optional(Num), slides: Schema.optional(Schema.Int.pipe(Schema.between(1, 35))),
  originalSound: Schema.optional(Schema.Boolean),
  url: Schema.optional(Schema.String.pipe(Schema.maxLength(300))), date: Schema.optional(Schema.String.pipe(Schema.maxLength(30))),
  views: Schema.optional(Num), likes: Schema.optional(Num), comments: Schema.optional(Num), shares: Schema.optional(Num), saves: Schema.optional(Num), followers: Schema.optional(Num),
})
const Handle = Schema.String.pipe(Schema.pattern(/^@?[A-Za-z0-9._-]{2,40}$/))
const CompareInput = Schema.Struct({
  urls: Schema.optional(Schema.Array(Schema.String.pipe(Schema.maxLength(300))).pipe(Schema.maxItems(20))),
  handles: Schema.optional(Schema.Array(Handle).pipe(Schema.maxItems(5))),
  perHandle: Schema.optional(Schema.Int.pipe(Schema.between(1, 8))),
  posts: Schema.optional(Schema.Array(TeamPost).pipe(Schema.maxItems(40))),
  own: Schema.optional(Schema.Array(Handle).pipe(Schema.maxItems(3))),
})

export const fromTeam = (t: typeof TeamPost.Type): PostReading => ({
  platform: t.platform, url: t.url ?? null, account: `@${t.account.replace(/^@/, "")}`, followers: t.followers ?? null, date: isoDate(t.date)?.slice(0, 10) ?? null,
  kind: t.kind ?? (t.slides ? "carousel" : "video"), seconds: t.seconds ?? null, slides: t.slides ?? null, caption: clean(t.caption, 1000),
  hashtags: [...new Set([...t.caption.matchAll(/#([\p{L}\p{N}_]{1,60})/gu)].map(m => m[1]!.toLowerCase()))].slice(0, 30),
  sound: t.originalSound === undefined ? null : { title: null, original: t.originalSound }, promoted: null,
  views: t.views ?? null, likes: t.likes ?? null, comments: t.comments ?? null, shares: t.shares ?? null, saves: t.saves ?? null, source: "TEAM",
})

/** Post addresses on one TikTok account, from web search results. */
export const postsFromSearch = (results: ReadonlyArray<{ url: string }>, handle: string) => {
  const h = handle.replace(/^@/, "").toLowerCase()
  return [...new Set(results.map(r => tiktokPostRef(r.url)).filter(r => r?.handle === h).map(r => r!.url))]
}

const pool = async <A, B>(items: ReadonlyArray<A>, n: number, f: (a: A) => Promise<B>) => {
  const out: B[] = new Array(items.length)
  let i = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await f(items[k]!) } }))
  return out
}

const compareRun = (ctx: RunContext, input: typeof CompareInput.Type) => Effect.gen(function*() {
  const urls = [...(input.urls ?? [])]
  const searchNotes: Array<{ handle: string; found: number; note?: string }> = []
  if (input.handles?.length) {
    const web = yield* webAccess
    const search = web.search
    for (const handle of input.handles) {
      const h = handle.replace(/^@/, "")
      if (!search) { searchNotes.push({ handle: `@${h}`, found: 0, note: "No web search is configured on this server, so the account's posts could not be found. Give post addresses instead." }); continue }
      const results = yield* Effect.tryPromise(() => search(`site:tiktok.com/@${h} video`, 10)).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<{ url: string }>))
      const found = postsFromSearch(results, h).slice(0, input.perHandle ?? 5)
      searchNotes.push({ handle: `@${h}`, found: found.length, ...(found.length ? {} : { note: "Web search returned no posts for this account. Its posts are unknown, not absent." }) })
      urls.push(...found)
    }
  }
  const unique = [...new Set(urls.map(u => tiktokPostRef(u)?.url ?? u))].slice(0, 30)
  const reads = yield* Effect.promise(() => pool(unique, 3, u => readTiktok(ctx.net, u)))
  const posts = [...reads.flatMap(r => r.ok ? [r.post] : []), ...(input.posts ?? []).map(fromTeam)]
  const unread = reads.flatMap(r => r.ok ? [] : [{ url: r.url, reason: r.reason }])
  if (!posts.length) return unread.length || searchNotes.length
    ? { status: "NO_DATA", findings: { unread, search: searchNotes }, coverage: { note: "No post could be read. The formats are unknown, not absent." } } satisfies Observed
    : refuse("INVALID", "Give TikTok post addresses, TikTok accounts to look up, or posts with their figures.")
  const report = compareFormats(posts, input.own ?? [])
  return {
    status: "OBSERVED",
    citations: posts.filter(p => p.url).slice(0, 8).map(p => ({ kind: "web", id: p.url!, text: `${p.platform} ${p.account ?? ""}: ${p.caption?.slice(0, 60) ?? "post"}`.trim() })),
    findings: { label: "INFERRED", ...report, ...(unread.length ? { unread } : {}), ...(searchNotes.length ? { search: searchNotes } : {}) },
    coverage: {
      read: posts.filter(p => p.source === "READ").length, fromTeam: posts.filter(p => p.source === "TEAM").length,
      note: "A small, chosen set of posts, not a market sample: posts found through search lean towards ones that already did well. Hook and style are OpenRecord's reading of caption, length, sound and post type, not of the video itself. Figures are each platform's, read now, or the team's. Groups with fewer than three posts are marked thin; do not draw a conclusion from them alone.",
    },
  } satisfies Observed
})

export const FORMAT_CAPABILITIES: ReadonlyArray<AnyCapability> = [
  { id: "social.tiktok_post", platform: "social", title: "A TikTok post: caption, figures and format", source: "PUBLIC_WEB", label: "SEEN", cache: "day",
    description: "One public TikTok post (its address): caption, hashtags, sound, video length or carousel slides, views, likes, comments, shares, saves, whether it ran as a paid promotion, and the account's followers; with views per follower, save rate, and OpenRecord's reading of its hook (tutorial, listicle, review, comparison, relatable, story...) and style (carousel, borrowed sound, short loop...). What is said in the video is not read.",
    input: PostInput, subject: (i: typeof PostInput.Type) => tiktokPostRef(i.url)?.url ?? i.url,
    run: (ctx, i: typeof PostInput.Type) => Effect.tryPromise(() => postRun(ctx, i)) },
  { id: "formats.compare", platform: "social", title: "Which short-form social formats work: hooks and styles compared", source: "DERIVED", label: "INFERRED", cache: "day",
    description: "Compares up to 30 TikTok posts (addresses, or up to five TikTok accounts whose recent posts are found through web search) plus up to 40 posts the team describes with their own figures (Instagram, YouTube or other; Instagram cannot be read directly). Groups them by hook and style with median views per follower, save rate and views, lists the top posts, and, given the business's own accounts in `own`, which hooks competitors use that the business does not. Use it to recommend UGC and creator content formats.",
    input: CompareInput,
    subject: (i: typeof CompareInput.Type) => (i.handles?.length ? i.handles.join(",") : i.urls?.length ? `${i.urls.length} posts` : `${i.posts?.length ?? 0} team posts`).toLowerCase(),
    run: (ctx, i: typeof CompareInput.Type) => compareRun(ctx, i) },
]
