import { Effect } from "effect"
import { describe, expect, it } from "vitest"
import { capability } from "./catalog.js"
import { pageAnatomy } from "./seo-pages.js"
import type { ResearchNetService } from "./net.js"
import { isRefused, type Observed, type Refused } from "./types.js"

const html = `<html><head><title>Compare builders</title><meta name="author" content="A Reader"><link rel="canonical" href="/compare"><script type="application/ld+json">{"@type":"FAQPage"}</script></head><body><h1>Builder comparison</h1><h2>Pricing</h2><table><tr><td>$25 per month</td></tr></table><a href="/signup">Start free</a><img src="/proof.png"><script>secret script text</script></body></html>`
describe("SEO page evidence", () => {
  it("extracts page features without treating script contents as readable page text", () => {
    expect(pageAnatomy(html, "https://rival.com/compare")).toMatchObject({ title: "Compare builders", author: "A Reader", tables: 1, images: 1, faq: true, canonicals: ["https://rival.com/compare"], schemaTypes: ["FAQPage"], callsToAction: [{ href: "https://rival.com/signup", text: "Start free" }] })
    expect(pageAnatomy(html, "https://rival.com/compare").opening).not.toContain("secret script text")
  })
  it("distinguishes training policy from search/user policy without impersonating crawlers", async () => {
    const urls: string[] = []
    const net: ResearchNetService = {
      page: async url => { urls.push(url); return { state: "OK", url, finalUrl: url, status: 200, body: url.endsWith("robots.txt") ? "User-agent: GPTBot\nDisallow: /\nUser-agent: *\nAllow: /" : url.endsWith("llms.txt") ? "<html>soft 404</html>" : html, headers: {}, contentType: "text/plain" } },
      api: async () => ({ status: 404, body: null, failure: null }), dns: async () => ({ mx: [], txt: [], ns: [], cname: [] }),
    }
    const result = await Effect.runPromise(capability("seo.ai_access")!.run({ accountId: "a", userId: "u", businessId: "b", net, now: new Date() }, { domain: "rival.com" }) as Effect.Effect<Observed | Refused, unknown, never>)
    if (isRefused(result)) throw new Error(result.refused)
    expect(result.findings["agents"]).toContainEqual(expect.objectContaining({ agent: "GPTBot", use: "training", allowed: false }))
    expect(result.findings["agents"]).toContainEqual(expect.objectContaining({ agent: "OAI-SearchBot", use: "search", allowed: true }))
    expect(result.findings["llmsTxt"]).toBe(false)
    expect(urls).toEqual(["https://rival.com/robots.txt", "https://rival.com/llms.txt", "https://rival.com/"])
  })
})
