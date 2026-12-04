import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { catalogUrl, readUgcBrands, readUgcCatalog, readUgcCreators, readUgcPost, resetUgcCache } from "./ugc-catalog.js"
import type { ApiResult, ResearchNetService } from "./net.js"

type Answer = Partial<ApiResult> & { body?: string }
const netOf = (answer: (url: string) => Answer | Promise<Answer>) => ({
  api: vi.fn(async (url: string) => ({ status: 200, failure: null, body: null, ...(await answer(url)) }) as ApiResult),
  page: vi.fn<ResearchNetService["page"]>(),
  dns: vi.fn<ResearchNetService["dns"]>(),
})
const fixtureNet = (body: unknown, finalUrl?: string) => netOf(() => ({ body: JSON.stringify(body), ...(finalUrl ? { finalUrl } : {}) }))
const list = (formats: unknown[], extra: Record<string, unknown> = {}) => ({ count: 64, formats, facets: {
  hookType: [{ value: "Tutorial", count: 40 }, { value: "Listicle", count: 24 }], style: [{ value: "Photo carousel", count: 10 }], creator: [{ value: "Nano (<10K)", count: 50 }], bogus: 1,
}, ...extra })

beforeEach(() => resetUgcCache())
afterEach(() => vi.useRealTimers())

describe("the creator-post library", () => {
  it("asks for one page of 24 with the filters given, and returns checked posts and filter counts", async () => {
    const net = fixtureNet(list([{
      slug: "brand-example", title: "A tutorial", openingLine: "Here is how", hookType: "Tutorial", creator: "Nano (<10K)", views: 5000,
      source: { url: "https://www.tiktok.com/@example/video/1?tracking=1", creatorHandle: "example", followers: 1000, rates: { save: 0.0123, views_per_follower: 5 } },
      media: { cover: "https://ugcformatsmedia.com/covers/example.jpg", video: "https://ugcformatsmedia.com/videos/example.mp4" },
    }]))
    const result = await readUgcCatalog(net, { q: "skin care & beauty", platform: "TikTok", type: "carousel", sort: "views" })
    expect(net.api).toHaveBeenCalledWith("https://www.ugcformats.com/api/formats?limit=24&q=skin+care+%26+beauty&platform=TikTok&type=carousel&sort=views", "json", { timeoutMs: 100_000 })
    expect(result).toMatchObject({ count: 64, limited: true, stale: false, posts: [{
      coverUrl: "https://ugcformatsmedia.com/covers/example.jpg", videoUrl: "https://ugcformatsmedia.com/videos/example.mp4", slug: "brand-example",
      url: "https://www.ugcformats.com/formats/brand-example", sourceUrl: "https://www.tiktok.com/@example/video/1", openingLine: "Here is how",
      creator: "example", creatorSize: "Nano (<10K)", saveRatePct: 1.23, viewsPerFollower: 5,
    }] })
    expect(result?.facets.hookType).toEqual([{ value: "Tutorial", count: 40 }, { value: "Listicle", count: 24 }])
    expect(result?.facets).not.toHaveProperty("bogus")
    expect(result?.posts[0]).not.toHaveProperty("media")
  })

  it("drops unsafe links and media, and rejects another origin or an unexpected shape", async () => {
    const body = list([{ slug: "safe", source: { url: "javascript:alert(1)", creatorHandle: "a b<script>" }, media: { cover: "https://evil.example/covers/test.jpg", video: "https://ugcformatsmedia.com/videos/test.mp4?secret=1" } }, { slug: "../private" }])
    expect(await readUgcCatalog(fixtureNet(body), {})).toMatchObject({ posts: [{ slug: "safe", sourceUrl: null, coverUrl: null, videoUrl: null, creator: null }] })
    resetUgcCache()
    expect(await readUgcCatalog(fixtureNet(body, "https://example.org/formats"), {})).toBeNull()
    resetUgcCache()
    expect(await readUgcCatalog(fixtureNet({ count: "unknown" }), {})).toBeNull()
  })

  it("keeps an answer: a second look is instant, identical requests share one call, and refresh asks again", async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>(r => { release = r })
    const net = netOf(async () => { await gate; return { body: JSON.stringify(list([])) } })
    const a = readUgcCatalog(net, { hookType: "Tutorial" }), b = readUgcCatalog(net, { hookType: "Tutorial" })
    release()
    await Promise.all([a, b])
    expect(net.api).toHaveBeenCalledTimes(1)
    await readUgcCatalog(net, { hookType: "Tutorial" })
    expect(net.api).toHaveBeenCalledTimes(1)
    await readUgcCatalog(net, { hookType: "Tutorial" }, true)
    expect(net.api).toHaveBeenCalledTimes(2)
  })

  it("shows the last copy, marked stale, when it is old or the library fails, and keeps it on disk across restarts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ugc-cache-"))
    try {
      resetUgcCache(dir)
      let up = true
      const net = netOf(() => up ? { body: JSON.stringify(list([{ slug: "one" }])) } : { status: 503, body: "" })
      expect(await readUgcCatalog(net, {})).toMatchObject({ stale: false, posts: [{ slug: "one" }] })
      up = false
      expect(await readUgcCatalog(net, {}, true)).toMatchObject({ stale: true, posts: [{ slug: "one" }] })
      const saved = join(dir, `${createHash("sha256").update(catalogUrl({})).digest("hex")}.json`)
      await vi.waitFor(async () => expect(JSON.parse(await readFile(saved, "utf8"))).toHaveProperty("body.formats"))
      resetUgcCache(dir)
      const down = netOf(() => ({ status: 503, body: "" }))
      vi.useFakeTimers({ now: Date.now() + 7 * 3_600_000, toFake: ["Date"] })
      expect(await readUgcCatalog(down, {})).toMatchObject({ stale: true, posts: [{ slug: "one" }] })
      expect(down.api).toHaveBeenCalledTimes(1)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it("refuses symlinked cache entries without reading or overwriting the target", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ugc-cache-links-"))
    const target = join(dir, "outside.json")
    const href = catalogUrl({})
    const original = JSON.stringify({ href, at: Date.now(), body: list([{ slug: "outside" }]) })
    try {
      await writeFile(target, original)
      await symlink(target, join(dir, `${createHash("sha256").update(href).digest("hex")}.json`))
      resetUgcCache(dir)
      expect(await readUgcCatalog(netOf(() => ({ status: 503, body: "" })), {})).toBeNull()
      expect(await readUgcCatalog(fixtureNet(list([{ slug: "live" }])), {})).toMatchObject({ posts: [{ slug: "live" }] })
      expect(await readFile(target, "utf8")).toBe(original)
    } finally { resetUgcCache(); await rm(dir, { recursive: true, force: true }) }
  })

  it("reads one post with transcript, figures and rates, and never asks for an unsafe slug", async () => {
    const post = await readUgcPost(fixtureNet({ slug: "sample", durationSec: 7, views: 541000,
      media: { video: "https://ugcformatsmedia.com/videos/sample.mp4" },
      source: { caption: "Original caption", region: "US", followers: 99, sound: "original sound",
        stats: { likes: 54, comments: 2, shares: 8, saves: 3 }, rates: { engagement: 0.1, save: 0.0015 }, transcript: [{ t: 0, text: "Opening hook" }, { t: "x", text: 1 }] },
    }), "sample")
    expect(post).toMatchObject({ durationSec: 7, caption: "Original caption", followers: 99, likes: 54, comments: 2, shares: 8, saves: 3, sound: "original sound",
      engagementRatePct: 10, saveRatePct: 0.15, viewsPerFollower: 5464.65, transcript: [{ t: 0, text: "Opening hook" }] })
    const net = fixtureNet({})
    expect(await readUgcPost(net, "../private")).toBeNull()
    expect(net.api).not.toHaveBeenCalled()
  })

  it("reads brands and creators with their figures and checked media", async () => {
    const brands = fixtureNet({ count: 1, brands: [{ slug: "bloom", name: "Bloom", logo: "https://ugcformatsmedia.com/brands/bloom.webp", totals: { posts: 14, views: 541000 }, creators: 12, medianViews: 20000, medianSaveRate: 0.0044, dataAsOf: "2026-12-01" }] })
    expect(await readUgcBrands(brands, { q: "Bloom" })).toMatchObject({ count: 1, brands: [{ name: "Bloom", posts: 14, views: 541000, medianSaveRatePct: 0.44, logoUrl: "https://ugcformatsmedia.com/brands/bloom.webp" }] })
    expect(brands.api).toHaveBeenCalledWith("https://www.ugcformats.com/api/brands?q=Bloom", "json", { timeoutMs: 100_000 })
    const creators = fixtureNet({ count: 30, creators: Array.from({ length: 24 }, (_, i) => ({ handle: `c${i}`, followers: 10, photo: "https://evil.example/x.webp", profileUrl: `https://www.tiktok.com/@c${i}`, totals: { posts: 1, views: 9 } })) })
    const page = await readUgcCreators(creators, { q: "skin" })
    expect(page).toMatchObject({ count: 30, nextOffset: 24 })
    expect(page?.creators[0]).toMatchObject({ handle: "c0", photoUrl: null, profileUrl: "https://www.tiktok.com/@c0", views: 9 })
    expect(catalogUrl({ category: "Bath & Body Works" })).toBe("https://www.ugcformats.com/api/formats?limit=24&category=Bath+%26+Body+Works")
  })
})
