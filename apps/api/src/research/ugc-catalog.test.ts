import { describe, expect, it, vi } from "vitest"
import { readUgcCatalog } from "./ugc-catalog.js"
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
})
