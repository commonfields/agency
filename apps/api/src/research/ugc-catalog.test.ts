import { describe, expect, it, vi } from "vitest"
import { readUgcCatalog, readUgcPost, readUgcBrands } from "./ugc-catalog.js"
import type { ResearchNetService } from "./net.js"

const fixtureNet = (body: unknown, finalUrl?: string) => ({
  api: vi.fn(async () => ({ status: 200, body: JSON.stringify(body), failure: null, ...(finalUrl ? { finalUrl } : {}) })),
  page: vi.fn<ResearchNetService["page"]>(),
  dns: vi.fn<ResearchNetService["dns"]>(),
})

describe("UGC Formats catalog", () => {
  it("uses bounded pages and returns attributed metadata with safe source links", async () => {
    const net = fixtureNet({ count: 64, next: "/api/formats?offset=19", formats: [{
      slug: "brand-example", title: "A tutorial", openingLine: "Here is how",
      source: { url: "https://www.tiktok.com/@example/video/1?tracking=1", creatorHandle: "example" },
      media: { cover: "https://ugcformatsmedia.com/covers/example.jpg", video: "https://ugcformatsmedia.com/videos/example.mp4" },
    }] })
    const result = await readUgcCatalog(net, { q: "skin care & beauty", offset: 18, platform: "TikTok" }, 18)
    expect(net.api).toHaveBeenCalledWith("https://www.ugcformats.com/api/formats?limit=18&q=skin+care+%26+beauty&offset=18&platform=TikTok", "json")
    expect(result).toMatchObject({ count: 64, offset: 18, nextOffset: 19, posts: [{
      coverUrl: "https://ugcformatsmedia.com/covers/example.jpg", videoUrl: "https://ugcformatsmedia.com/videos/example.mp4", slug: "brand-example", url: "https://www.ugcformats.com/formats/brand-example",
      sourceUrl: "https://www.tiktok.com/@example/video/1", openingLine: "Here is how",
    }] })
    expect(result?.posts[0]).not.toHaveProperty("media")
  })

  it("handles invalid entries and rejects an unexpected upstream origin or response shape", async () => {
    const body = { count: 1, formats: [{ slug: "safe", source: { url: "javascript:alert(1)" }, media: { cover: "https://evil.example/covers/test.jpg", video: "https://ugcformatsmedia.com/videos/test.mp4?secret=1" } }, { slug: "../private" }] }
    expect(await readUgcCatalog(fixtureNet(body), {}, 18)).toMatchObject({ posts: [{ slug: "safe", sourceUrl: null, coverUrl: null, videoUrl: null }] })
    expect(await readUgcCatalog(fixtureNet(body, "https://example.org/formats"), {}, 18)).toBeNull()
    expect(await readUgcCatalog(fixtureNet({ count: "unknown" }), {}, 18)).toBeNull()
  })
  it("preserves real transcript and engagement fields without accepting arbitrary media", async () => {
    const post = await readUgcPost(fixtureNet({ slug: "sample", durationSec: 7,
      media: { video: "https://ugcformatsmedia.com/videos/sample.mp4" },
      source: { caption: "Original caption", region: "US", followers: 99,
        stats: { likes: 54, comments: 2, shares: 8, saves: 3 }, transcript: [{ t: 0, text: "Opening hook" }] },
    }), "sample")
    expect(post).toMatchObject({ durationSec: 7, caption: "Original caption", followers: 99, likes: 54, comments: 2,
      shares: 8, saves: 3, transcript: [{ t: 0, text: "Opening hook" }] })
    const net = fixtureNet({})
    expect(await readUgcPost(net, "../private")).toBeNull()
    expect(net.api).not.toHaveBeenCalled()
  })
  it("reads attributed brand aggregates and supports exact brand filtering", async () => {
    const net = fixtureNet({ count: 1, brands: [{ slug: "bloom", name: "Bloom", totals: { posts: 14, views: 541000 }, creators: 12, medianViews: 20000, dataAsOf: "2026-12-01" }] })
    expect(await readUgcBrands(net, { q: "Bloom" })).toMatchObject({ count: 1, brands: [{ name: "Bloom", posts: 14, views: 541000, url: "https://www.ugcformats.com/brands/bloom" }] })
    expect(net.api).toHaveBeenCalledWith("https://www.ugcformats.com/api/brands?q=Bloom", "json")
    const catalog = fixtureNet({ count: 0, formats: [] })
    await readUgcCatalog(catalog, { category: "Bath & Body Works" }, 18)
    expect(catalog.api).toHaveBeenCalledWith("https://www.ugcformats.com/api/formats?limit=18&category=Bath+%26+Body+Works", "json")
  })

})
