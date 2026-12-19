// Crawl a whole public website: start at one address, add the pages its
// sitemaps list, follow its own links level by level, and read every page into
// clean text, many pages at a time. Optionally pull structured facts out of
// each page (prices, contacts, FAQs, products, social profiles) without a
// model call. OpenRecord's own crawler; no outside service is called.
//
// The same rules as every other read: robots.txt first (private and internal
// addresses never get a request), only the site's own origin, nothing
// submitted or run. A page limit, a depth limit and a deadline bound the work.
import { readablePage } from "@openrecord/site-operator"
import { jsonLd, links, money, typesOf, type Money } from "./research/html.js"
import { normal, readSitemaps } from "./site-audit.js"
import { readRobots, type WebAccessService } from "./web-access.js"

export const CRAWL_FINDS = ["prices", "contacts", "faqs", "products", "social"] as const
export type CrawlFind = typeof CRAWL_FINDS[number]

export interface CrawlOptions {
  readonly url: string
  /** Pages to read; default 25, at most 200. */
  readonly maxPages?: number
  /** Link hops from the start page; default 3, at most 6. Sitemap pages count as one hop. */
  readonly maxDepth?: number
  /** Only paths starting with one of these ("/blog"). The start page is always read. */
  readonly includePaths?: ReadonlyArray<string>
  /** Never paths starting with one of these. */
  readonly excludePaths?: ReadonlyArray<string>
  readonly find?: ReadonlyArray<CrawlFind>
  /** Pages in flight at once; default 6, at most 10. */
  readonly concurrency?: number
  readonly deadlineMs?: number
  /** Characters of main text kept per page; default 4,000. */
  readonly textChars?: number
}

export interface PageFinds {
  readonly prices?: ReadonlyArray<Money>
  readonly contacts?: { readonly emails: ReadonlyArray<string>; readonly phones: ReadonlyArray<string> }
  readonly faqs?: ReadonlyArray<{ readonly question: string; readonly answer: string | null }>
  readonly products?: ReadonlyArray<{ readonly name: string; readonly price: string | null; readonly currency: string | null }>
  readonly social?: ReadonlyArray<string>
}
export interface CrawledPage {
  readonly url: string
  readonly depth: number
  readonly status: number | null
  readonly title: string | null
  readonly description: string | null
  readonly headings: ReadonlyArray<string>
  readonly wordCount: number
  readonly text: string
  readonly truncated: boolean
  readonly finds?: PageFinds
}
export interface SiteCrawl {
  readonly site: string
  readonly sitemap: boolean
  readonly pages: ReadonlyArray<CrawledPage>
  /** Same-site addresses seen, read or not. */
  readonly discovered: number
  readonly skipped: { readonly robots: number; readonly filtered: number; readonly failed: number; readonly notHtml: number; readonly offsite: number }
  readonly stoppedBy: "DONE" | "PAGE_LIMIT" | "DEPTH_LIMIT" | "DEADLINE"
  readonly elapsedMs: number
}
export type CrawlRefusal = { readonly refused: "NOT_PUBLIC" | "INVALID_URL" | "ROBOTS_UNAVAILABLE" | "BLOCKED_BY_ROBOTS" }

const NOT_A_PAGE = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|zip|gz|mp4|mov|webm|mp3|wav|css|js|mjs|json|xml|rss|txt|woff2?|ttf|eot|docx?|xlsx?|pptx?|tgz|tar|bz2|xz|7z|rar|exe|msi|dmg|pkg|deb|rpm|apk|whl|asc|sig|iso|csv)$/i
const SOCIAL = /^(?:www\.)?(facebook\.com|instagram\.com|linkedin\.com|x\.com|twitter\.com|tiktok\.com|youtube\.com|pinterest\.com|threads\.net|wa\.me|t\.me)$/i
const clamp = (n: number | undefined, fallback: number, lo: number, hi: number) => Math.min(Math.max(Math.round(n ?? fallback), lo), hi)
const pathOf = (url: string) => new URL(url).pathname
const matches = (path: string, prefixes: ReadonlyArray<string>) => prefixes.some(p => path.startsWith(p.startsWith("/") ? p : `/${p}`))
const uniq = <T>(xs: ReadonlyArray<T>, max: number) => [...new Set(xs)].slice(0, max)
const str = (v: unknown) => typeof v === "string" ? v.replace(/\s+/g, " ").trim() : typeof v === "number" ? String(v) : null

/** Structured facts on one page, from its markup and text. */
export const findOnPage = (html: string, url: string, text: string, find: ReadonlyArray<CrawlFind>): PageFinds => {
  const out: { -readonly [K in keyof PageFinds]: PageFinds[K] } = {}
  const ld = find.includes("faqs") || find.includes("products") ? jsonLd(html).flatMap(o => Array.isArray(o["@graph"]) ? o["@graph"] as Array<Record<string, unknown>> : [o]) : []
  if (find.includes("prices")) out.prices = money(text).slice(0, 10)
  if (find.includes("contacts")) {
    const hrefs = [...html.matchAll(/href\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]!)
    out.contacts = {
      emails: uniq(hrefs.filter(h => /^mailto:/i.test(h)).map(h => decodeURIComponent(h.slice(7).split("?")[0]!).toLowerCase()).filter(e => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(e)), 5),
      phones: uniq(hrefs.filter(h => /^tel:/i.test(h)).map(h => decodeURIComponent(h.slice(4)).replace(/[^\d+]/g, "")).filter(p => p.replace(/\D/g, "").length >= 6), 5),
    }
  }
  if (find.includes("faqs")) {
    const fromLd = ld.filter(o => typesOf(o).includes("FAQPage")).flatMap(o => Array.isArray(o["mainEntity"]) ? o["mainEntity"] as Array<Record<string, unknown>> : [])
      .flatMap(q => { const question = str(q["name"]); const a = q["acceptedAnswer"] as Record<string, unknown> | undefined; return question ? [{ question, answer: str(a?.["text"])?.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 400) || null }] : [] })
    const fromHeadings = fromLd.length ? [] : readablePage(html, url).headings.filter(h => h.text.trim().endsWith("?")).map(h => ({ question: h.text.trim(), answer: null }))
    out.faqs = [...fromLd, ...fromHeadings].slice(0, 20)
  }
  if (find.includes("products")) {
    out.products = ld.filter(o => typesOf(o).some(t => t === "Product" || t === "Service" || t === "Offer")).flatMap(o => {
      const name = str(o["name"])
      const offers = Array.isArray(o["offers"]) ? o["offers"][0] as Record<string, unknown> | undefined : o["offers"] as Record<string, unknown> | undefined
      const offer = offers ?? (typesOf(o).includes("Offer") ? o : undefined)
      return name ? [{ name, price: str(offer?.["price"] ?? offer?.["lowPrice"]), currency: str(offer?.["priceCurrency"]) }] : []
    }).slice(0, 20)
  }
  if (find.includes("social")) {
    out.social = uniq(links(html, url).map(l => l.href).filter(h => { try { const u = new URL(h); return SOCIAL.test(u.hostname) && u.pathname.length > 1 } catch { return false } }), 12)
  }
  return out
}

/** Runs `work` over `items`, at most `limit` at a time, starting nothing after the deadline or once `stop()` is true. */
const pool = async <T>(items: ReadonlyArray<T>, limit: number, deadline: number, stop: () => boolean, work: (t: T) => Promise<void>) => {
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && Date.now() < deadline && !stop()) await work(items[next++]!)
  }))
}

export const crawlSite = async (web: WebAccessService, input: CrawlOptions): Promise<SiteCrawl | CrawlRefusal> => {
  const started = Date.now()
  const start = normal(input.url)
  if (!start) return { refused: "INVALID_URL" }
  const maxPages = clamp(input.maxPages, 25, 1, 200), maxDepth = clamp(input.maxDepth, 3, 0, 6)
  const concurrency = clamp(input.concurrency, 6, 1, 10), textChars = clamp(input.textChars, 4000, 200, 20_000)
  const deadline = started + clamp(input.deadlineMs, 60_000, 1000, 180_000)
  const include = input.includePaths ?? [], exclude = input.excludePaths ?? [], find = input.find ?? []

  let robots = await readRobots(web, new URL(start).origin)
  if (robots.state === "NOT_PUBLIC") return { refused: "NOT_PUBLIC" }
  if (robots.state === "DENIED" || robots.state === "UNAVAILABLE") return { refused: "ROBOTS_UNAVAILABLE" }
  if (!robots.allows(start)) return { refused: "BLOCKED_BY_ROBOTS" }

  // The start page decides the site's origin (www and https redirects included).
  const first = await web.fetch(start, "page")
  if (first.failure === "SECURITY_REJECTED") return { refused: "NOT_PUBLIC" }
  const origin = new URL(first.finalUrl || start).origin
  if (origin !== new URL(start).origin) {
    robots = await readRobots(web, origin)
    if (robots.state === "NOT_PUBLIC") return { refused: "NOT_PUBLIC" }
    if (robots.state === "DENIED" || robots.state === "UNAVAILABLE") return { refused: "ROBOTS_UNAVAILABLE" }
  }

  const pages: CrawledPage[] = []
  const skipped = { robots: 0, filtered: 0, failed: 0, notHtml: 0, offsite: 0 }
  const seen = new Set<string>()
  let depthCut = false

  /** Queues a same-site address for the next level when it passes the rules; counts why not. */
  const admit = (raw: string, next: string[]) => {
    const url = normal(raw)
    if (!url || seen.has(url)) return
    seen.add(url)
    if (!url.startsWith(`${origin}/`) && url !== origin) { seen.delete(url); return }
    const path = pathOf(url)
    if (NOT_A_PAGE.test(path)) { skipped.notHtml++; return }
    if ((include.length && !matches(path, include)) || matches(path, exclude)) { skipped.filtered++; return }
    if (!robots.allows(url)) { skipped.robots++; return }
    next.push(url)
  }

  /** Reads one fetched page into the result and returns its own links. */
  const take = (url: string, depth: number, doc: Awaited<ReturnType<WebAccessService["fetch"]>>): string[] => {
    if (doc.body === null) { skipped.failed++; return [] }
    if (new URL(doc.finalUrl).origin !== origin) { skipped.offsite++; return [] }
    if (doc.contentType !== "text/html" && doc.contentType !== "application/xhtml+xml") { skipped.notHtml++; return [] }
    if (pages.length >= maxPages) return []
    const read = readablePage(doc.body, doc.finalUrl, { maxChars: textChars })
    const finds = find.length ? findOnPage(doc.body, doc.finalUrl, read.text, find) : undefined
    pages.push({ url: doc.finalUrl, depth, status: doc.status, title: read.title, description: read.description,
      headings: read.headings.slice(0, 12).map(h => h.text), wordCount: read.wordCount, text: read.text, truncated: read.truncated, ...(finds ? { finds } : {}) })
    seen.add(normal(doc.finalUrl) ?? doc.finalUrl)
    return read.internalLinks as string[]
  }

  seen.add(start)
  let level: string[] = []
  for (const link of take(start, 0, first)) admit(link, level)
  // Pages the site lists in its sitemaps join the first level.
  const { listed, found: sitemap } = await readSitemaps(web, origin, robots.sitemaps, Math.min(deadline, Date.now() + 15_000), Math.min(maxPages * 10, 2000))
  for (const u of listed) admit(u, level)

  for (let depth = 1; level.length && pages.length < maxPages && Date.now() < deadline; depth++) {
    if (depth > maxDepth) { depthCut = true; break }
    const next: string[] = []
    await pool(level, concurrency, deadline, () => pages.length >= maxPages, async url => {
      const doc = await web.fetch(url, "page").catch(() => null)
      if (!doc) { skipped.failed++; return }
      if (doc.finalUrl !== url && !robots.allows(doc.finalUrl) && new URL(doc.finalUrl).origin === origin) { skipped.robots++; return }
      for (const link of take(url, depth, doc)) admit(link, next)
    })
    level = next
  }

  const stoppedBy = pages.length >= maxPages ? "PAGE_LIMIT" : Date.now() >= deadline ? "DEADLINE" : depthCut ? "DEPTH_LIMIT" : "DONE"
  return { site: origin, sitemap, pages, discovered: seen.size, skipped, stoppedBy, elapsedMs: Date.now() - started }
}
