// The crawler against a scripted website: robots.txt first, sitemap and links
// followed level by level within the site, limits respected, and facts found
// on each page from its markup.
import { describe, expect, it } from "vitest"
import { crawlSite, findOnPage } from "./site-crawl.js"
import type { WebAccessService, WebDocument, WebKind } from "./web-access.js"

type Route = { status?: number; type?: string; body: string; location?: string }
const site = (routes: Record<string, Route>, ms = 0) => {
  const requested: string[] = []
  let inFlight = 0, peak = 0
  const web: WebAccessService = {
    provider: null, search: null, render: null,
    fetch: async (url: string, kind: WebKind): Promise<WebDocument> => {
      requested.push(url)
      inFlight++; peak = Math.max(peak, inFlight)
      if (ms) await new Promise(r => setTimeout(r, ms))
      inFlight--
      const r = routes[url] ?? { status: 404, body: "" }
      const status = r.status ?? 200, ok = status >= 200 && status < 300
      const type = r.type ?? (kind === "xml" ? "application/xml" : kind === "text" ? "text/plain" : "text/html")
      const final = r.location ?? url
      return { requestedUrl: url, finalUrl: final, status, contentType: type, headers: { "content-type": type }, body: ok ? r.body : null,
        bytes: r.body.length, failure: ok ? null : `HTTP_${status}`, redirectChain: [url], elapsedMs: 1 }
    },
  }
  return { web, requested, peak: () => peak }
}
const page = (title: string, body: string) => ({ body: `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>` })
const a = (href: string) => `<a href="${href}">${href}</a>`
const ROBOTS = { type: "text/plain", body: "User-agent: *\nDisallow: /private\nSitemap: https://bakery.test/sitemap.xml" }

describe("crawling a website", () => {
  it("reads the start page, sitemap pages and linked pages within the site, honoring robots.txt", async () => {
    const { web, requested } = site({
      "https://bakery.test/robots.txt": ROBOTS,
      "https://bakery.test/sitemap.xml": { body: `<urlset><url><loc>https://bakery.test/menu</loc></url><url><loc>https://bakery.test/private/admin</loc></url></urlset>` },
      "https://bakery.test/": page("Bakery", `${a("/about")}${a("https://other.test/x")}${a("/logo.png")}${a("/private/notes")}`),
      "https://bakery.test/about": page("About", a("/team")),
      "https://bakery.test/menu": page("Menu", "<p>Croissant $4</p>"),
      "https://bakery.test/team": page("Team", ""),
    })
    const crawl = await crawlSite(web, { url: "https://bakery.test/" })
    if ("refused" in crawl) throw new Error(crawl.refused)
    expect(crawl.pages.map(p => [p.url, p.depth])).toEqual([
      ["https://bakery.test/", 0], ["https://bakery.test/about", 1], ["https://bakery.test/menu", 1], ["https://bakery.test/team", 2],
    ])
    expect(crawl).toMatchObject({ site: "https://bakery.test", sitemap: true, stoppedBy: "DONE", skipped: { robots: 2, notHtml: 1 } })
    expect(requested.some(u => u.includes("other.test") || u.includes("/private") || u.endsWith(".png"))).toBe(false)
    expect(requested[0]).toBe("https://bakery.test/robots.txt")
  })

  it("stops at the page limit and the depth limit, and keeps only the paths asked for", async () => {
    const routes: Record<string, Route> = { "https://bakery.test/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow:" },
      "https://bakery.test/": page("Home", `${a("/blog/1")}${a("/shop/1")}`) }
    for (let i = 1; i <= 5; i++) routes[`https://bakery.test/blog/${i}`] = page(`Post ${i}`, a(`/blog/${i + 1}`))
    routes["https://bakery.test/shop/1"] = page("Shop", "")
    const limited = await crawlSite(site(routes).web, { url: "https://bakery.test/", maxPages: 3 })
    expect(limited).toMatchObject({ stoppedBy: "PAGE_LIMIT" })
    expect("pages" in limited && limited.pages).toHaveLength(3)
    const shallow = await crawlSite(site(routes).web, { url: "https://bakery.test/", maxDepth: 1 })
    expect("pages" in shallow && shallow.pages.map(p => p.url)).toEqual(["https://bakery.test/", "https://bakery.test/blog/1", "https://bakery.test/shop/1"])
    expect(shallow).toMatchObject({ stoppedBy: "DEPTH_LIMIT" })
    const blog = await crawlSite(site(routes).web, { url: "https://bakery.test/", includePaths: ["/blog"] })
    expect("pages" in blog && blog.pages.map(p => p.url).filter(u => u.includes("/shop"))).toEqual([])
    expect(blog).toMatchObject({ skipped: { filtered: 1 } })
  })

  it("reads several pages at once, within the concurrency limit", async () => {
    const routes: Record<string, Route> = { "https://bakery.test/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow:" },
      "https://bakery.test/": page("Home", Array.from({ length: 12 }, (_, i) => a(`/p/${i}`)).join("")) }
    for (let i = 0; i < 12; i++) routes[`https://bakery.test/p/${i}`] = page(`P${i}`, "")
    const s = site(routes, 20)
    const crawl = await crawlSite(s.web, { url: "https://bakery.test/", concurrency: 4 })
    expect("pages" in crawl && crawl.pages).toHaveLength(13)
    expect(s.peak()).toBe(4)
  })

  it("refuses private addresses and sites whose robots.txt does not answer, and follows the start page's redirect", async () => {
    expect(await crawlSite(site({ "https://bakery.test/robots.txt": { status: 503, body: "" } }).web, { url: "https://bakery.test/" })).toEqual({ refused: "ROBOTS_UNAVAILABLE" })
    expect(await crawlSite(site({}).web, { url: "ftp://bakery.test/" })).toEqual({ refused: "INVALID_URL" })
    expect(await crawlSite(site({ "https://bakery.test/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /" } }).web, { url: "https://bakery.test/" })).toEqual({ refused: "BLOCKED_BY_ROBOTS" })
    const moved = await crawlSite(site({
      "https://bakery.test/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow:" },
      "https://www.bakery.test/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow:" },
      "https://bakery.test/": { ...page("Home", a("/menu")), location: "https://www.bakery.test/" },
      "https://www.bakery.test/menu": page("Menu", ""),
    }).web, { url: "https://bakery.test/" })
    expect(moved).toMatchObject({ site: "https://www.bakery.test", pages: [{ url: "https://www.bakery.test/" }, { url: "https://www.bakery.test/menu" }] })
  })

  it("finds prices, contacts, FAQs, products and social profiles on a page", () => {
    const html = `<html><body>
      <p>Wedding cake from Rp 4.000.000 and cupcakes $3 per piece</p>
      <a href="mailto:Hello@Bakery.test?subject=hi">mail</a><a href="tel:+62 812-3456-7890">call</a>
      <a href="https://instagram.com/bakery">ig</a><a href="https://instagram.com/">root</a><a href="https://other.test/">other</a>
      <h2>Do you deliver?</h2>
      <script type="application/ld+json">{"@context":"https://schema.org","@graph":[
        {"@type":"Product","name":"Wedding cake","offers":{"@type":"Offer","price":"4000000","priceCurrency":"IDR"}},
        {"@type":"FAQPage","mainEntity":[{"@type":"Question","name":"Do you deliver?","acceptedAnswer":{"@type":"Answer","text":"<p>Yes, in Jakarta.</p>"}}]}]}</script>
    </body></html>`
    const text = "Wedding cake from Rp 4.000.000 and cupcakes $3 per piece"
    const f = findOnPage(html, "https://bakery.test/", text, ["prices", "contacts", "faqs", "products", "social"])
    expect(f.prices?.map(p => [p.amount, p.currency])).toEqual([[4000000, "IDR"], [3, "USD"]])
    expect(f.contacts).toEqual({ emails: ["hello@bakery.test"], phones: ["+6281234567890"] })
    expect(f.faqs).toEqual([{ question: "Do you deliver?", answer: "Yes, in Jakarta." }])
    expect(f.products).toEqual([{ name: "Wedding cake", price: "4000000", currency: "IDR" }])
    expect(f.social).toEqual(["https://instagram.com/bakery"])
    expect(findOnPage(html, "https://bakery.test/", text, [])).toEqual({})
  })
})
