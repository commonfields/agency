import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import { SOCIAL_ENDPOINTS } from "./endpoints/defs-social.js"
import { ENDPOINTS } from "./endpoints/run.js"
import { analyseGrowth, engagement, GrowthReportInput, renderGrowthReport, type Observation } from "./growth-analysis.js"
import { analyseBrandSeason, gradeTests, holidayOf, renderSeasonalReport, SeasonalInvestigationInput, SeasonalReportInput, seasons, verdict } from "./seasonal-campaign.js"
import { spearman } from "./report-kit.js"
import { findToolSpec } from "../agent-registry.js"

const ep = (id: string) => SOCIAL_ENDPOINTS.find(e => e.id === id)!
const parse = (id: string, json: unknown, input: unknown) => ep(id).parse(json, input) as { status: string; findings: any }
const E = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const obs = (n: number, operation: string, subject: string, findings: unknown, observedAt = "2026-12-01T00:00:00Z"): Observation => ({ id: E(n), operation, subject, observedAt, findings })
const post = (id: string, views: number, publishedAt: string, extra: Record<string, unknown> = {}) => ({ id, url: `https://x.com/a/status/${id}`, publishedAt, text: "Post", image: null, views, likes: null, comments: null, shares: null, saves: null, paid: null, author: "brand", authorFollowers: null, durationS: null, ...extra })

describe("public post, ad and listing collectors", () => {
  it("registers every collector once, on pinned provider hosts", () => {
    for (const e of SOCIAL_ENDPOINTS) expect(ENDPOINTS.filter(x => x.id === e.id)).toHaveLength(1)
    for (const e of SOCIAL_ENDPOINTS) expect(new URL(e.request(Schema.decodeUnknownSync(e.input)(sample(e.id)), new Date()).url).hostname).toBe(e.provider === "seo_data" ? "api.dataforseo.com" : "api.scrapecreators.com")
  })
  it("normalises each platform to the same post shape", () => {
    const ig = parse("social.instagram_posts", { items: [{ id: "1", code: "abc", taken_at: 1764547200, caption: { text: "Hi #a" }, image_versions2: { candidates: [{ url: "https://cdn.example.com/1.jpg" }] }, play_count: 900, like_count: 50, comment_count: 5, is_paid_partnership: true }], next_max_id: "n2", more_available: true }, { handle: "@Brand" })
    expect(ig.findings).toMatchObject({ platform: "instagram", account: "brand", next: "n2", posts: [{ id: "1", url: "https://www.instagram.com/p/abc/", publishedAt: "2025-12-01T00:00:00.000Z", views: 900, likes: 50, paid: true }] })
    const tt = parse("social.tiktok_account", { aweme_list: [{ aweme_id: "7", url: "https://www.tiktok.com/@b/video/7", create_time: 1764547200, desc: "Hook", video: { cover: { url_list: ["https://p.example.com/c.jpg"] }, duration: 21000 }, statistics: { play_count: 5000, digg_count: 300, comment_count: 9, share_count: 4, collect_count: 7 }, author: { unique_id: "b", follower_count: 12000 } }], max_cursor: "99", has_more: true }, { handle: "b" })
    expect(tt.findings.posts[0]).toMatchObject({ views: 5000, likes: 300, saves: 7, durationS: 21, author: "b", authorFollowers: 12000 })
    const search = parse("social.tiktok_search", { search_item_list: [{ aweme_info: { aweme_id: "8", create_time: 1764547200, desc: "deal", is_paid_partnership: true, statistics: { play_count: 10 }, author: { unique_id: "creator", follower_count: 50000 } } }], cursor: 12 }, { query: "Brand black friday" })
    expect(search.findings).toMatchObject({ account: null, query: "Brand black friday", next: "12", posts: [{ paid: true, author: "creator" }] })
    expect(parse("social.youtube_channel_videos", { videos: [{ id: "v1", title: "I built", thumbnail: "https://i.ytimg.com/v.jpg", publishedTime: "2025-11-01T00:00:00Z", viewCountInt: 1200 }], continuationToken: "t" }, { handle: "b" }).findings.posts[0]).toMatchObject({ url: "https://www.youtube.com/watch?v=v1", views: 1200 })
    expect(parse("social.x_posts", { tweets: [{ rest_id: "5", views: { count: "4400" }, legacy: { full_text: "We hit $1M", created_at: "Tue Aug 27 12:02:20 +0000 2024", favorite_count: 30, reply_count: 2, retweet_count: 3 } }] }, { handle: "Founder" }).findings.posts[0]).toMatchObject({ url: "https://x.com/founder/status/5", views: 4400, publishedAt: "2024-08-27T12:02:20.000Z" })
    expect(parse("social.linkedin_company_posts", { posts: [{ id: "p", url: "https://www.linkedin.com/posts/p", datePublished: "2025-10-01T00:00:00Z", text: "Hiring" }] }, { url: "https://www.linkedin.com/company/brand", page: 7 }).findings).toMatchObject({ account: "brand", next: null })
  })
  it("reads ad libraries, shop listings and weekly trends", () => {
    expect(parse("ads.google_transparency", { ads: [{ creativeId: "CR1", adUrl: "https://adstransparency.google.com/x", firstShown: "2025-10-01", lastShown: "2025-11-30" }], number_of_ads_estimate: 40, cursor: "c" }, { domain: "brand.com" }).findings).toMatchObject({ network: "google", advertiser: "brand.com", estimate: 40, ads: [{ id: "CR1", start: "2025-10-01T00:00:00.000Z" }] })
    const meta = parse("ads.meta_page_ads", { results: [{ ad_archive_id: "11", start_date: 1761955200, end_date: 1764547200, is_active: false, snapshot: { body: { text: "40% off" }, branded_content: { page_name: "Creator" } } }, { ad_archive_id: "12", start_date: 1761955200, is_active: true, snapshot: {} }], cursor: "" }, { pageId: "123" })
    expect(meta.findings.ads).toEqual([expect.objectContaining({ id: "11", text: "40% off", creator: "Creator", end: "2025-12-01T00:00:00.000Z" }), expect.objectContaining({ id: "12", end: null })])
    expect(meta.findings.next).toBeNull()
    expect(parse("ads.meta_pages", { searchResults: [{ page_id: "123", name: "Brand", ig_username: "brand" }] }, { query: "Brand" }).findings.pages[0]).toMatchObject({ pageId: "123", instagram: "brand" })
    expect(parse("commerce.tiktok_shop", { products: [{ product_id: "p1", title: "Brand Serum", product_price_info: { sale_price_decimal: "20.00", origin_price_decimal: "25.00", currency_name: "USD" }, sold_info: { sold_count: 1000 } }] }, { query: "brand serum" }).findings.products[0]).toMatchObject({ price: 20, listPrice: 25, sold: 1000 })
    const trend = { status_code: 20000, tasks: [{ status_code: 20000, result: [{ items: [{ type: "dataforseo_trends_graph", data: [{ date_from: "2025-09-14", values: [20, 4] }, { date_from: "2025-11-23", values: [80, null] }] }] }] }] }
    expect(ep("seo.search_trend").parse(trend, { keywords: ["brand", "rival"], from: "2025-09-01", to: "2025-12-15" })).toMatchObject({ status: "OBSERVED", findings: { weeks: [{ from: "2025-09-14", values: [20, 4] }, { values: [80, null] }] } })
    expect(parse("social.x_posts", { success: false, error: "bad" }, { handle: "a" })).toEqual({ failed: "PROVIDER_FAILED" })
    expect(parse("social.tiktok_account", { aweme_list: [] }, { handle: "a" }).status).toBe("NO_DATA")
  })
})

describe("growth analysis", () => {
  const months = Array.from({ length: 14 }, (_, i) => ({ year: 2025, month: i + 1, organicTraffic: i < 6 ? 1000 + i * 10 : 1000 * 2 ** (i - 5) })).map(m => ({ ...m, year: m.month > 12 ? 2026 : 2025, month: ((m.month - 1) % 12) + 1, organicKeywords: null }))
  const history = obs(1, "seo.traffic_history", "brand.com", { months })
  const tiktok = obs(2, "social.tiktok_account", "brand", { platform: "tiktok", account: "brand", posts: Array.from({ length: 24 }, (_, i) => post(`t${i}`, (i + 1) * 100, "2026-10-01T00:00:00Z", { text: i >= 18 ? "I made $500 in 3 days?" : "new drop", durationS: i >= 18 ? 15 : 60 })).concat([post("fresh", 99999, "2026-11-29T00:00:00Z")]), next: null })
  const moves = [{ date: "2025-07-03", channel: "X" as const, title: "Founder launch thread", label: "SEEN" as const, evidenceIds: [E(2)] }, { date: "2025-07-20", channel: "Ads" as const, title: "Meta ads start", label: "SEEN" as const, evidenceIds: [E(2)] }]
  const a = analyseGrowth([history, tiktok], "brand.com", moves)
  it("marks the inflection and credits clustered moves together", () => {
    expect(a.inflection).toBe("2025-07")
    expect(a.lifts).toHaveLength(1)
    expect(a.lifts[0]!.moves).toHaveLength(2)
    expect(a.lifts[0]!.lift).toBeGreaterThan(50)
    expect(a.multiple).toBeCloseTo(256 * 1000 / 1000, 0)
    expect(a.leads.every(l => l.lags.every(g => g.rho === null))).toBe(true)
  })
  it("ranks posts within the channel, leaves out unsettled posts and counts traits", () => {
    const t = a.platforms.find(p => p.platform === "tiktok")!
    expect(t.pulled).toBe(25)
    expect(t.ranked).toBe(24)
    expect(t.top.map(x => x.post.id)).not.toContain("fresh")
    expect(t.top).toHaveLength(6)
    expect(t.counted.find(c => c.trait === "Asks a question")).toMatchObject({ top: 6, topOf: 6, bottom: 0, bottomOf: 12 })
    expect(t.counted.find(c => c.trait === "Under 30 seconds")).toMatchObject({ top: 6, bottom: 0 })
    expect(t.tooFew).toBe(false)
    expect(engagement("instagram", post("i", 5, "2026-01-01", { likes: 3, comments: 2 }))).toBe(5)
  })
  it("renders a script-free report with plays, pins and no banned separators", () => {
    const input = Schema.decodeUnknownSync(GrowthReportInput)({ domain: "brand.com", brand: "Brand", observationIds: [E(1), E(2)], moves,
      plays: [{ title: "Post founder build threads", channel: "X", effort: "A week", label: "INFERRED", evidenceIds: [E(2)], firstResult: "Two weeks, profile visits", cost: "Staff time", prompt: "Draft five build-in-public threads for our product using the formula I built [outcome] in [time]." }],
      findings: [{ section: "The path", finding: "Sign up with Google, no card", label: "SEEN", evidenceIds: [E(1)] }] })
    const html = renderGrowthReport(a, input, "2026-12-01")
    expect(html).toContain("How Brand gets its users")
    expect(html).toContain("Prompt to start this")
    expect(html).toContain("Founder launch thread")
    expect(html).not.toMatch(/<script|onload=|<iframe| · /)
  })
  it("refuses unsafe input and exposes read vs draft effects", () => {
    expect(Schema.decodeUnknownEither(GrowthReportInput)({ domain: "127.0.0.1", brand: "B", observationIds: [E(1)], moves: [], plays: [] })._tag).toBe("Left")
    expect(findToolSpec("investigate_growth")).toMatchObject({ effect: "read" })
    expect(findToolSpec("build_growth_report")).toMatchObject({ effect: "record", replay: "deduplicated" })
    expect(findToolSpec("investigate_seasonal_campaign")).toMatchObject({ effect: "read" })
    expect(findToolSpec("build_seasonal_report")).toMatchObject({ effect: "record", replay: "deduplicated" })
    expect(spearman([1, 2, 3, 4, 5], [2, 4, 6, 8, 10])).toBeCloseTo(1)
    expect(spearman([1, 1, 1, 1, 1], [1, 2, 3, 4, 5])).toBeNull()
  })
})

describe("seasonal campaign analysis", () => {
  it("computes holiday dates and picks the seasons from today", () => {
    const bf = seasons("black_friday", new Date("2026-12-05T00:00:00Z"))
    expect(bf).toMatchObject({ mode: "live", latest: { day0: "2026-11-27", peakEnd: "2026-11-30", baseline: ["2026-09-18", "2026-10-16"] }, prior: { day0: "2025-11-28" }, finalOn: "2026-12-14", tooEarly: true })
    expect(seasons("black_friday", new Date("2027-01-20T00:00:00Z"))).toMatchObject({ mode: "retro", latest: { day0: "2026-11-27" }, prior: { day0: "2025-11-28" }, tooEarly: false })
    expect(seasons("mothers_day_us", new Date("2026-03-01T00:00:00Z")).latest).toMatchObject({ day0: "2026-04-26", peakEnd: "2026-05-10" })
    expect(seasons("black_friday", new Date("2026-05-01T00:00:00Z"))).toMatchObject({ mode: "retro", latest: { day0: "2025-11-28" } })
    expect(seasons(holidayOf({ holiday: "Summer sale", day0: "2025-07-01", peakEnd: "2025-07-15" }), new Date("2026-06-01T00:00:00Z")).latest.day0).toBe("2026-07-01")
  })
  const today = new Date("2027-01-20T00:00:00Z"), s = seasons("black_friday", today)
  const brand = { name: "Brand", domain: "brand.com", handles: ["brand"], metaPageIds: ["123"], dupeListingIds: ["dupe"] }
  const rows = [
    obs(1, "ads.meta_page_ads", "123", { network: "meta", advertiser: "123", estimate: 1, next: null, ads: [{ id: "a1", network: "meta", url: null, start: "2026-11-20T00:00:00Z", end: "2026-11-26T00:00:00Z", text: "30% off", image: null, creator: null }] }),
    obs(2, "social.tiktok_search", "brand black friday", { platform: "tiktok", account: null, query: "Brand black friday", next: null, posts: [post("c1", 200000, "2026-11-25T00:00:00Z", { author: "creator", authorFollowers: 50000, paid: true }), post("own1", 100, "2026-11-25T00:00:00Z", { author: "brand" })] }),
    obs(3, "commerce.tiktok_shop", "brand serum", { marketplace: "tiktok_shop", query: "Brand serum", total: null, products: [{ id: "p1", url: null, title: "Brand Serum", image: null, price: 20, listPrice: 25, currency: "USD", sold: 1000, rating: null, reviews: null }, { id: "dupe", url: null, title: "Serum", image: null, price: 5, listPrice: null, currency: "USD", sold: 10, rating: null, reviews: null }] }, "2026-11-20T00:00:00Z"),
    obs(4, "commerce.tiktok_shop", "brand serum", { marketplace: "tiktok_shop", query: "Brand serum", total: null, products: [{ id: "p1", url: null, title: "Brand Serum", image: null, price: 20, listPrice: 25, currency: "USD", sold: 1600, rating: null, reviews: null }, { id: "dupe", url: null, title: "Serum", image: null, price: 5, listPrice: null, currency: "USD", sold: 60, rating: null, reviews: null }] }, "2026-12-01T00:00:00Z"),
    obs(5, "seo.search_trend", "brand", { keywords: ["Brand"], weeks: [{ from: "2026-09-20", values: [10] }, { from: "2026-10-04", values: [10] }, { from: "2026-11-22", values: [40] }] }),
  ]
  const now = analyseBrandSeason(rows, brand, s.latest, [], today)
  it("counts units per week, estimates spend with ranges and reads sales between snapshots", () => {
    expect(now.ads).toHaveLength(1)
    expect(now.collabs.map(p => p.id)).toEqual(["c1"])
    expect(now.owned.map(p => p.id)).toEqual(["own1"])
    const w = now.units.find(u => u.start === "2026-11-20")!
    expect(w).toMatchObject({ paid: 1, collabs: 1, owned: 1, views: 200100 })
    expect(now.spend.find(x => x.week === "W-1")!.ads).toEqual({ low: 350, mid: 1050, high: 2800 })
    expect(now.total.mid).toBe(1050 + 750 + 1000)
    expect(now.realUnits).toBe(600)
    expect(now.dupeUnits).toBe(50)
    expect(now.depth).toBeCloseTo(0.2)
    expect(now.usual).toBe(10)
    expect(now.peakMultiple).toBe(4)
    expect(now.firstUnit).toBe(1)
  })
  it("grades the six tests and only calls a verdict with a sales result", () => {
    const tests = gradeTests(now, null, [])
    expect(tests.find(t => t.test === "Demand rose")!.grade).toBe("Pass")
    expect(tests.find(t => t.test === "Price held")!.grade).toBe("Mixed")
    expect(tests.find(t => t.test === "Demand was kept")!.grade).toBe("Pass")
    expect(tests.find(t => t.test === "Spend paid back")!.grade).toBe("Pass")
    expect(verdict(tests, false)).toBe("Too early to call")
    const reviewed = gradeTests(now, null, [{ brand: "brand", test: "Sales rose", grade: "Pass", number: "Q4 is 34% of the year", comparedWith: "25% for an average quarter", trust: "Medium", evidenceIds: [E(3)] }])
    expect(reviewed.find(t => t.test === "Sales rose")).toMatchObject({ grade: "Pass", source: "Reviewed" })
    expect(verdict(reviewed, false)).toBe("Worked")
    expect(verdict(reviewed, true)).toBe("Too early to call")
  })
  it("renders both seasons and refuses moves for brands nobody named", () => {
    const input = Schema.decodeUnknownSync(SeasonalReportInput)({ brands: [brand], holiday: "black_friday", observationIds: rows.map(r => r.id), moves: [], plays: [{ title: "Start creator seeding six weeks out", startWeeksBefore: 6, effort: "A week", watch: "Collab posts per week", label: "INFERRED", evidenceIds: [E(2)] }] })
    const before = analyseBrandSeason(rows, brand, s.prior, [], today), tests = gradeTests(now, before, [])
    const html = renderSeasonalReport(input, s, [{ brand, now, before, tests, verdict: verdict(tests, s.tooEarly) }], "2026-12-01", rows)
    expect(html).toContain("Black Friday 2026 marketing: Brand")
    expect(Schema.decodeUnknownEither(SeasonalInvestigationInput)({ brands: [{ name: "Brand", domain: "brand.com" }], holiday: "Summer sale" })._tag).toBe("Left")
    expect(Schema.decodeUnknownEither(SeasonalInvestigationInput)({ brands: [{ name: "Brand", domain: "brand.com" }], holiday: "Summer sale", day0: "2026-07-01", peakEnd: "2026-07-15" })._tag).toBe("Right")
    expect(html).toContain("Last year (2025)")
    expect(html).toContain("Start creator seeding")
    expect(html).not.toMatch(/<script|onload=|<iframe| · /)
  })
})

function sample(id: string): unknown {
  return ({ "social.instagram_posts": { handle: "brand" }, "social.tiktok_account": { handle: "brand" }, "social.tiktok_search": { query: "brand deal" }, "social.youtube_channel_videos": { handle: "brand" }, "social.x_posts": { handle: "brand" },
    "social.linkedin_company_posts": { url: "https://www.linkedin.com/company/brand" }, "ads.google_transparency": { domain: "brand.com" }, "ads.meta_pages": { query: "brand" }, "ads.meta_page_ads": { pageId: "123" },
    "commerce.tiktok_shop": { query: "brand serum" }, "seo.search_trend": { keywords: ["brand"], from: "2026-01-01", to: "2026-02-01" } } as Record<string, unknown>)[id]
}
