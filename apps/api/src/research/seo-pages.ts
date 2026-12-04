import { Effect, Schema } from "effect"
import { isAllowed, parseRobots } from "@openrecord/discovery"
import { headings, jsonLd, links, linkTags, metaContent, money, text, title, typesOf } from "./html.js"
import { Domain, normalizeDomain, normalizeUrl, PageUrl } from "./inputs.js"
import { refuse, type AnyCapability, type Observed } from "./types.js"

export const pageAnatomy = (html: string, url: string) => {
  const visible = text(html, 100_000), words = visible.split(/\s+/).filter(Boolean), ld = jsonLd(html)
  const hs = headings(html), schemaTypes = [...new Set(ld.flatMap(typesOf))]
  return { url, title: title(html), description: metaContent(html, "description"), headings: hs,
    visibleWords: words.length, wordCountCapped: visible.length >= 100_000, opening: words.slice(0, 60).join(" "),
    tables: (html.match(/<table\b/gi) ?? []).length, images: (html.match(/<img\b/gi) ?? []).length,
    faq: schemaTypes.includes("FAQPage") || hs.some(h => /faq|frequently asked/i.test(h.text)),
    prices: money(visible).slice(0, 20), author: metaContent(html, "author"), modified: metaContent(html, "article:modified_time"),
    canonicals: linkTags(html, url).filter(l => l.rel.split(/\s+/).includes("canonical")).map(l => l.href), schemaTypes,
    internalLinks: links(html, url).filter(l => normalizeDomain(l.href) === normalizeDomain(url)).slice(0, 80),
    callsToAction: links(html, url).filter(l => /\b(start|try|buy|book|sign up|demo|build|subscribe)\b/i.test(l.text)).slice(0, 20),
    textWithoutJavascript: words.length >= 50,
  }
}
const Pages = Schema.Struct({ urls: Schema.Array(PageUrl).pipe(Schema.minItems(1), Schema.maxItems(10)) })
const Access = Schema.Struct({ domain: Domain, path: Schema.optional(Schema.String.pipe(Schema.maxLength(1000), Schema.pattern(/^\/[^\r\n]*$/))) })
const BOTS = [
  ["OAI-SearchBot", "search"], ["ChatGPT-User", "user"], ["GPTBot", "training"],
  ["Claude-SearchBot", "search"], ["Claude-User", "user"], ["ClaudeBot", "training"],
  ["PerplexityBot", "search"], ["Perplexity-User", "user"], ["Google-Extended", "training"], ["Bingbot", "search"],
] as const

export const SEO_PAGE_CAPABILITIES: ReadonlyArray<AnyCapability> = [
  { id: "seo.page_anatomy", platform: "search", title: "Read winning and control page designs", description: "Read up to ten public landing or cited pages: title, opening, headings, words, tables, FAQ, prices, author, dates, schema, canonical and product CTAs. Select winners and low-traffic controls from the same page family. Raw HTML only; these traits do not prove why a page ranks.", source: "PUBLIC_WEB", label: "SEEN", cache: "day", input: Pages,
    subject: (i: typeof Pages.Type) => normalizeDomain(i.urls[0]!)!,
    run: (ctx, i: typeof Pages.Type) => Effect.gen(function*() {
      const pages = yield* Effect.forEach([...new Set(i.urls.map(u => normalizeUrl(u)!))], url => Effect.gen(function*() {
        const p = yield* Effect.tryPromise(() => ctx.net.page(url))
        return p.state === "OK" && p.body ? { url, status: "OBSERVED", anatomy: pageAnatomy(p.body, p.finalUrl) } : { url, status: p.state, anatomy: null }
      }), { concurrency: 3 })
      return { status: pages.some(p => p.anatomy) ? "OBSERVED" : "NO_DATA", findings: { pages },
        citations: pages.filter(p => p.anatomy).map(p => ({ kind: "web", id: p.url, text: p.anatomy?.title ?? p.url })),
        coverage: { note: "Bounded raw HTML sample. Missing JS-rendered text and blocked pages remain unknown. Image presence does not establish original testing or screenshots." } } satisfies Observed
    }) },
  { id: "seo.ai_access", platform: "search", title: "Public AI robot policy and readable HTML", description: "Read any public domain's robots.txt, llms.txt and HTML. Separately reports search, user and training robot policy for one path, with rules as evidence. Does not impersonate bots, bypass robots or test third-party firewall behavior; allowed policy is not proof of indexing or citations.", source: "PUBLIC_WEB", label: "SEEN", cache: "day", input: Access,
    subject: (i: typeof Access.Type) => normalizeDomain(i.domain)!,
    run: (ctx, i: typeof Access.Type) => Effect.gen(function*() {
      const domain = normalizeDomain(i.domain)!, origin = `https://${domain}`, path = i.path ?? "/"
      const results = yield* Effect.forEach([`${origin}/robots.txt`, `${origin}/llms.txt`, `${origin}${path}`], url => Effect.tryPromise(() => ctx.net.page(url)), { concurrency: 3 })
      const [robots, llms, page] = results
      if (!robots || !page) return refuse("UNAVAILABLE", "The requested public policy could not be read.")
      const policy = robots.state === "OK" && robots.status === 200 && robots.body && !/<html\b/i.test(robots.body) ? robots.body : null
      return { status: policy || (page.state === "OK" && page.body) ? "OBSERVED" : "NO_DATA",
        findings: { domain, path, robotsStatus: robots.status, robotsState: robots.state,
          agents: BOTS.map(([agent, use]) => { const rules = policy === null ? null : parseRobots(policy, [agent, "*"]); return { agent, use, allowed: rules ? isAllowed(path, rules) : null, disallows: rules?.disallows ?? [], allows: rules?.allows ?? [] } }),
          llmsTxt: llms?.state === "OK" && llms.status === 200 && llms.body ? !/<html\b/i.test(llms.body) : null,
          anatomy: page.state === "OK" && page.body ? pageAnatomy(page.body, page.finalUrl) : null,
        }, citations: [{ kind: "web", id: `${origin}/robots.txt`, text: "Published crawler policy" }],
        coverage: { note: "Policy only. Reads as OpenRecord; no bot impersonation or firewall test. Missing/unreadable policy is unknown. llms.txt presence and 50+ readable words do not establish AI visibility." } } satisfies Observed
    }) },
]
