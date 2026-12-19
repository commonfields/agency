// Reading short-form posts and comparing their formats, from hand-written
// TikTok pages and team figures. No real service is called.
import { describe, expect, it } from "vitest"
import { Effect, Layer } from "effect"
import { capability, findCapabilities } from "./catalog.js"
import { compareFormats, fromTeam, parseTiktokPost, postMetrics, postsFromSearch, readFormat, tiktokPostRef, type PostReading } from "./formats.js"
import type { ResearchNetService } from "./net.js"
import { WebAccess, type WebAccessService } from "../web-access.js"
import { isRefused, type Observed, type Refused } from "./types.js"

const item = (o: Record<string, unknown> = {}) => ({
  id: "7400000000000000001", desc: "3 apps that replaced my planner #productivity #studytok", createTime: "1764547200",
  video: { duration: 24 }, author: { uniqueId: "rivalapp" }, music: { title: "original sound", original: true },
  stats: { playCount: 50000, diggCount: 4000, commentCount: 120, shareCount: 300, collectCount: "1500" },
  authorStats: { followerCount: 10000 }, textExtra: [{ hashtagName: "productivity" }, { hashtagName: "studytok" }], isAd: false, ...o,
})
const page = (it: unknown, statusCode = 0) => `<html><head></head><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({ __DEFAULT_SCOPE__: { "webapp.video-detail": { statusCode, itemInfo: { itemStruct: it } } } })}</script></body></html>`
const URL1 = "https://www.tiktok.com/@rivalapp/video/7400000000000000001"

const fakeNet = (pages: Record<string, string>): ResearchNetService => ({
  page: async url => pages[url] !== undefined
    ? { state: "OK", url, finalUrl: url, status: 200, body: pages[url]!, headers: {}, contentType: "text/html" }
    : { state: "UNREADABLE", url, finalUrl: url, status: 404, body: null, headers: {}, contentType: null },
  api: async () => ({ status: null, body: null, failure: "NOT_ALLOWED" }),
  dns: async () => ({ mx: [], txt: [], ns: [], cname: [] }),
})
const ctx = (net: ResearchNetService) => ({ accountId: "a", userId: "u", businessId: "b", net, now: new Date("2026-12-03T10:00:00Z") })
const web = (results: Record<string, Array<{ url: string }>>): WebAccessService => ({
  fetch: (() => { throw new Error("not used") }) as unknown as WebAccessService["fetch"], render: null, provider: "test",
  search: async (q: string) => (Object.entries(results).find(([k]) => q.includes(k))?.[1] ?? []).map(r => ({ ...r, title: "", description: "" })),
} as unknown as WebAccessService)
const run = (id: string, net: ResearchNetService, input: unknown, w: WebAccessService = web({})) =>
  Effect.runPromise(capability(id)!.run(ctx(net), input).pipe(Effect.provide(Layer.succeed(WebAccess, w))) as Effect.Effect<Observed | Refused>)
const ok = (r: Observed | Refused) => { if (isRefused(r)) throw new Error(r.message); return r }

describe("a TikTok post's page", () => {
  it("reads caption, figures, sound and the account's followers", () => {
    const p = parseTiktokPost(page(item()), `${URL1}?is_from_webapp=1`)!
    expect(p).toMatchObject({ platform: "tiktok", url: URL1, account: "@rivalapp", followers: 10000, date: "2025-12-01", kind: "video", seconds: 24,
      hashtags: ["productivity", "studytok"], sound: { original: true }, promoted: false, views: 50000, saves: 1500, source: "READ" })
    expect(postMetrics(p)).toEqual({ viewsPerFollower: 5, saveRatePct: 3, shareRatePct: 0.6, engagementRatePct: 11.84 })
  })
  it("knows a photo carousel by its slides", () => {
    const p = parseTiktokPost(page(item({ imagePost: { images: [{}, {}, {}, {}] } })), URL1)!
    expect(p).toMatchObject({ kind: "carousel", slides: 4, seconds: null })
  })
  it("returns nothing for a removed post or a browser check page", () => {
    expect(parseTiktokPost(page(item(), 10204), URL1)).toBeNull()
    expect(parseTiktokPost("<html><body>Please wait...</body></html>", URL1)).toBeNull()
  })
  it("accepts only post addresses and drops tracking parameters", () => {
    expect(tiktokPostRef("https://m.tiktok.com/@Rival.App/photo/7400000000000000002?lang=en")).toMatchObject({ handle: "rival.app", kind: "photo", url: "https://www.tiktok.com/@Rival.App/photo/7400000000000000002" })
    expect(tiktokPostRef("https://www.tiktok.com/@rivalapp")).toBeNull()
    expect(tiktokPostRef("https://evil.test/@rivalapp/video/7400000000000000001")).toBeNull()
  })
})

describe("reading a post's format", () => {
  const f = (caption: string, o: Partial<PostReading> = {}) => readFormat({ caption, kind: "video", seconds: 30, sound: { title: null, original: true }, ...o })
  it("reads the hook from the caption's opening, ignoring hashtags", () => {
    expect(f("5 mistakes new founders make #startup").hook).toBe("LISTICLE")
    expect(f("How to plan a week in 10 minutes").hook).toBe("TUTORIAL")
    expect(f("Notion vs paper: which one wins").hook).toBe("COMPARISON")
    expect(f("Honest review after 30 days").hook).toBe("REVIEW")
    expect(f("pov: it's sunday night and nothing is done").hook).toBe("RELATABLE")
    expect(f("storytime: the day we lost our biggest client").hook).toBe("STORY")
    expect(f("Would you use this every day?").hook).toBe("QUESTION")
    expect(f("Introducing dark mode").hook).toBe("ANNOUNCEMENT")
    expect(f("a little treat for later #productivity").hook).toBe("SHOWCASE")
    expect(f("#fyp #productivity").hook).toBe("UNKNOWN")
  })
  it("reads the style from post type, sound and length", () => {
    expect(f("x", { kind: "carousel", seconds: null }).style).toBe("PHOTO_CAROUSEL")
    expect(f("x", { sound: { title: "song", original: false } }).style).toBe("BORROWED_SOUND")
    expect(f("x", { seconds: 7 }).style).toBe("SHORT_LOOP")
    expect(f("x", { seconds: 75 }).style).toBe("LONG_FORM")
    expect(f("x").style).toBe("ORIGINAL_SOUND")
    expect(f("x", { sound: null }).style).toBe("UNKNOWN")
  })
})

describe("comparing formats", () => {
  const post = (account: string, caption: string, views: number, followers: number, saves = 0, o: Partial<PostReading> = {}): PostReading => ({
    platform: "tiktok", url: null, account, followers, date: null, kind: "video", seconds: 30, slides: null, caption, hashtags: [], sound: { title: null, original: true },
    promoted: null, views, likes: null, comments: null, shares: null, saves, source: "READ", ...o })
  it("ranks hooks by median views per follower and names the hooks the business has not tried", () => {
    const r = compareFormats([
      post("@rival", "3 tools I use daily", 30000, 1000, 900), post("@rival", "5 ways to plan", 20000, 1000, 400), post("@other", "7 habits", 50000, 10000, 500),
      post("@rival", "Introducing teams", 2000, 1000), post("@us", "Introducing sync", 1000, 2000), post("@us", "our office", 500, 2000),
    ], ["us"])
    expect(r.byHook[0]).toMatchObject({ format: "LISTICLE", posts: 3, accounts: 2, medianViewsPerFollower: 20, medianSaveRatePct: 2 })
    expect(r.byHook.find(g => g.format === "ANNOUNCEMENT")).toMatchObject({ posts: 2, thin: true })
    expect(r.own).toMatchObject({ posts: 2, medianViewsPerFollower: 0.38, othersMedianViewsPerFollower: 12.5, hooksOthersUseThatYouDoNot: [{ hook: "LISTICLE", posts: 3 }] })
    expect(r.topPosts[0]).toMatchObject({ account: "@rival", viewsPerFollower: 30, hook: "LISTICLE" })
  })
  it("takes team figures for platforms it cannot read", () => {
    const p = fromTeam({ platform: "instagram", account: "rival", caption: "How to style it 3 ways #ootd", slides: 6, views: 8000, saves: 400, followers: 4000 })
    expect(p).toMatchObject({ account: "@rival", kind: "carousel", hashtags: ["ootd"], source: "TEAM" })
    expect(readFormat(p)).toMatchObject({ hook: "LISTICLE", style: "PHOTO_CAROUSEL" })
  })
  it("keeps only one account's post addresses from search results", () => {
    expect(postsFromSearch([{ url: URL1 }, { url: `${URL1}?lang=en` }, { url: "https://www.tiktok.com/@someoneelse/video/7400000000000000009" }, { url: "https://www.tiktok.com/@rivalapp" }], "@RivalApp")).toEqual([URL1])
  })
})

describe("the capabilities", () => {
  it("social.tiktok_post reads one post and refuses other addresses", async () => {
    const r = ok(await run("social.tiktok_post", fakeNet({ [URL1]: page(item()) }), { url: URL1 }))
    expect(r.findings).toMatchObject({ post: { account: "@rivalapp" }, metrics: { viewsPerFollower: 5 }, format: { hook: "LISTICLE", style: "ORIGINAL_SOUND" } })
    expect(await run("social.tiktok_post", fakeNet({}), { url: "https://www.instagram.com/p/ABCDEFGHIJK/" })).toMatchObject({ refused: "INVALID" })
    expect(await run("social.tiktok_post", fakeNet({}), { url: URL1 })).toMatchObject({ refused: "UNAVAILABLE" })
  })
  it("formats.compare finds an account's posts through search, reads them, adds team posts and lists what it could not read", async () => {
    const URL2 = "https://www.tiktok.com/@rivalapp/video/7400000000000000002", URL3 = "https://www.tiktok.com/@rivalapp/video/7400000000000000003"
    const net = fakeNet({ [URL1]: page(item()), [URL2]: page(item({ id: "7400000000000000002", desc: "pov: monday", imagePost: { images: [{}, {}] } })) })
    const r = ok(await run("formats.compare", net, { handles: ["@rivalapp"], posts: [{ platform: "instagram", account: "us", caption: "Our new office", views: 100, followers: 1000 }], own: ["us"] },
      web({ "@rivalapp": [{ url: URL1 }, { url: URL2 }, { url: URL3 }] })))
    expect(r.status).toBe("OBSERVED")
    expect(r.findings).toMatchObject({ posts: 3, accounts: 2, search: [{ handle: "@rivalapp", found: 3 }], unread: [{ url: URL3 }] })
    expect(r.coverage).toMatchObject({ read: 2, fromTeam: 1 })
    expect((r.findings["own"] as { hooksOthersUseThatYouDoNot: unknown[] }).hooksOthersUseThatYouDoNot).toEqual([])
  })
  it("is found by what people ask for", () => {
    expect(findCapabilities("which UGC hooks and video styles work on TikTok").slice(0, 2).map(c => c.id)).toEqual(expect.arrayContaining(["formats.compare", "social.tiktok_post"]))
  })
})
