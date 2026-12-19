import { describe, expect, it } from "vitest"
import { adsFromFindings, formatStages, libraryPost, longRunningAds, outlierHooks, postsFromFindings, searchLibrary, slugOf, type LibraryPost } from "./ugc-library.js"

const post = (over: Partial<LibraryPost>): LibraryPost => ({
  slug: "p0", platform: "TikTok", sourceUrl: "https://www.tiktok.com/@a/video/1", account: "a", brand: "A", caption: "how to pack", openingLine: "how to pack",
  hook: "Tutorial", style: "Unknown", topic: null, kind: "video", views: 100, likes: 1, comments: 0, saves: 1, shares: 0, followers: 1000, durationSec: 12,
  coverUrl: null, publishedAt: "2026-11-01T00:00:00.000Z", paid: false, viewsPerFollower: 0.1, saveRatePct: 1, engagementRatePct: 2, creatorSize: "Nano (<10K)", viewMultiple: null,
  ...over,
})

describe("collected creator posts", () => {
  it("keeps a public TikTok or Instagram post and reads the hook from the caption", () => {
    const saved = libraryPost({ url: "https://www.tiktok.com/@Example/video/99?utm=1", text: "How to pack a weekend bag", author: "Example", authorFollowers: 5000, views: 8000, durationS: 12 }, "TikTok", null, "Example")
    expect(saved).toMatchObject({ slug: slugOf("https://www.tiktok.com/@Example/video/99"), platform: "TikTok", account: "Example", hook: "Tutorial", creatorSize: "Nano (<10K)", views: 8000 })
    expect(libraryPost({ url: "https://example.com/watch" }, "TikTok", null, null)).toBeNull()
    expect(postsFromFindings("social.youtube_channel_videos", { posts: [{ url: "https://www.youtube.com/watch?v=1" }] })).toEqual([])
  })

  it("ranks a post at least twice the account's usual views", () => {
    const rows = [10, 10, 100].map((views, i) => post({ slug: `p${i}`, views, sourceUrl: `https://www.tiktok.com/@a/video/${i}` }))
    expect(outlierHooks(rows).map(row => row.views)).toEqual([100])
    expect(outlierHooks(rows)[0]?.viewMultiple).toBe(10)
  })

  it("calls a hook early, spreading, or crowded from the collected sample", () => {
    const early = [10, 10, 80].map((views, i) => post({ slug: `e${i}`, views, sourceUrl: `https://www.tiktok.com/@solo/video/${i}`, account: "solo" }))
    expect(formatStages(early)).toEqual([expect.objectContaining({ hook: "Tutorial", stage: "early", accounts: 1 })])
    const crowded = Array.from({ length: 6 }, (_, account) => [10, 11, 12].map((views, i) => post({
      slug: `c${account}${i}`, views, account: `a${account}`, sourceUrl: `https://www.tiktok.com/@a${account}/video/${i}`,
    }))).flat()
    expect(formatStages(crowded)).toEqual([expect.objectContaining({ hook: "Tutorial", stage: "crowded", accounts: 6 })])
  })

  it("keeps ads shown for 60 days and drops the rest", () => {
    const now = Date.parse("2026-12-01T00:00:00.000Z")
    const ads = longRunningAds([
      { id: "long", network: "meta", url: "https://www.facebook.com/ads/library/?id=long", text: "Still up", image: null, creator: null, advertiser: "A", start: "2026-08-01T00:00:00.000Z", end: null },
      { id: "short", network: "meta", url: null, text: "New", image: null, creator: null, advertiser: "A", start: "2026-11-20T00:00:00.000Z", end: null },
    ], now)
    expect(ads.map(ad => ad.id)).toEqual(["long"])
    expect(ads[0]).toMatchObject({ running: true, days: 122 })
  })

  it("searches collected posts and stops at one page", () => {
    const rows = Array.from({ length: 30 }, (_, i) => post({ slug: `s${i}`, sourceUrl: `https://www.tiktok.com/@a/video/${i}`, caption: i < 2 ? "tent review" : "how to pack", hook: i < 2 ? "Review" : "Tutorial", publishedAt: `2026-11-${String(i + 1).padStart(2, "0")}T00:00:00.000Z` }))
    const page = searchLibrary(rows, { q: "tent", sort: "newest" })
    expect(page.count).toBe(2)
    expect(page.posts.every(row => row.hook === "Review")).toBe(true)
    expect(searchLibrary(rows, {}).limited).toBe(true)
    expect(searchLibrary(rows, {}).posts).toHaveLength(24)
    expect(adsFromFindings({ network: "google", advertiser: "a.com", ads: [{ id: "1", url: "javascript:alert(1)", start: "2026-01-01T00:00:00.000Z" }] })[0]?.url).toBeNull()
  })
})
