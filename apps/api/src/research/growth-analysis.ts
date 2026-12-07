// Growth analysis: how a company gets its users. investigate_growth lays out
// the collection plan and what is available; build_growth_report computes
// everything numeric from saved observations (growth curve, inflection, lift
// around dated moves, per-channel post ranking and counted traits) and saves
// a finished HTML report. The agent supplies only what needs reading or
// judgement (dated moves, plays, interpretations), each tied to evidence.
import { SqlClient } from "@effect/sql"
import { BusinessRepository } from "@openrecord/db"
import { Effect, JSONSchema, Schema } from "effect"
import { AgentNotInScope } from "../agent-tool-errors.js"
import type { ToolContext, ToolDeclaration } from "../agent-registry.js"
import type { AgentToolResult } from "../agent-tools.js"
import { ARTIFACT_MAX_CHARS, createArtifact } from "../artifacts.js"
import { CAPABILITIES, describe } from "./catalog.js"
import { MARKETS } from "./endpoints/defs-seo.js"
import { SocialPosts, type SocialPost } from "./endpoints/defs-social.js"
import { Domain, normalizeDomain } from "./inputs.js"
import { esc, Evidence, Label, lineChart, link, num, page, pct, pill, prompt, ReportBranding, spearman, table, thumb } from "./report-kit.js"

export interface Observation { readonly id: string; readonly operation: string; readonly subject: string; readonly observedAt: string; readonly findings: unknown }

export const scope = (ctx: ToolContext) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(ctx.accountId, ctx.businessId))) return yield* Effect.fail(new AgentNotInScope())
})
/** Selected observations of this business; any missing, failed or foreign ID fails closed without saying which. */
export const loadObservations = (ctx: ToolContext, ids: ReadonlyArray<string>) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const unique = [...new Set(ids)]
  const rows = yield* sql`SELECT id, operation, subject, observed_at, findings FROM research_observations
    WHERE business_id = ${ctx.businessId} AND account_id = ${ctx.accountId} AND id IN ${sql.in(unique)} AND status = 'OBSERVED' ORDER BY observed_at, id`
  if (rows.length !== unique.length) return yield* Effect.fail(new AgentNotInScope())
  return rows.map(r => ({ id: String(r["id"]), operation: String(r["operation"]), subject: String(r["subject"]), observedAt: new Date(String(r["observed_at"])).toISOString(), findings: r["findings"] })) satisfies Observation[]
})
export const availability = (ctx: ToolContext, ids: ReadonlyArray<string>) => Effect.forEach(CAPABILITIES.filter(c => ids.includes(c.id)), c => Effect.gen(function*() {
  const unavailable = c.availability ? yield* c.availability(ctx).pipe(Effect.orElseSucceed(() => "Availability could not be checked")) : null
  return { ...describe(c), unavailable }
}))
export const recentEvidence = (ctx: ToolContext, subjects: ReadonlyArray<string>) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  if (!subjects.length) return []
  return yield* sql`SELECT id, operation, subject, status, observed_at FROM research_observations
    WHERE business_id = ${ctx.businessId} AND account_id = ${ctx.accountId} AND subject IN ${sql.in([...new Set(subjects)])} ORDER BY created_at DESC LIMIT 60`
})

// ---------------------------------------------------------------- analysis

const Month = Schema.Struct({ year: Schema.NullOr(Schema.Number), month: Schema.NullOr(Schema.Number), organicTraffic: Schema.NullOr(Schema.Number) })
const readMonths = Schema.decodeUnknownOption(Schema.Struct({ months: Schema.Array(Month) }))
const readPosts = Schema.decodeUnknownOption(SocialPosts)
const POST_SOURCES = new Set(["social.instagram_posts", "social.tiktok_account", "social.tiktok_search", "social.youtube_channel_videos", "social.x_posts", "social.linkedin_company_posts"])
const mkey = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`
const monthOf = (date: string) => date.slice(0, 7)
const avg = (xs: ReadonlyArray<number>) => xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null

/** Engagement used to rank posts within one platform; never compared across platforms. */
export const engagement = (platform: string, p: SocialPost) => {
  if (["youtube", "tiktok", "x"].includes(platform)) return p.views
  if (platform === "instagram") return p.likes === null && p.comments === null ? null : (p.likes ?? 0) + (p.comments ?? 0)
  if (platform === "linkedin") return p.likes
  return p.likes ?? p.views
}
const traits: ReadonlyArray<readonly [string, (p: SocialPost) => boolean | null]> = [
  ["Has a number", p => p.text === null ? null : /\d/.test(p.text)],
  ["Asks a question", p => p.text === null ? null : /\?/.test(p.text)],
  ["First person", p => p.text === null ? null : /\b(I|I'm|I've|we|we're|my|our)\b/i.test(p.text)],
  ["Money or result in the text", p => p.text === null ? null : /[$€£]\s?\d|\b\d+\s?(k|m|x|%)\b|\b(revenue|users|customers|sales)\b/i.test(p.text)],
  ["Three or more hashtags", p => p.text === null ? null : (p.text.match(/#\w+/g) ?? []).length >= 3],
  ["Short text (under 80 characters)", p => p.text === null ? null : p.text.length < 80],
  ["Paid partnership or ad", p => p.paid],
  ["Under 30 seconds", p => p.durationS === null ? null : p.durationS < 30],
]

export const analyseGrowth = (rows: ReadonlyArray<Observation>, domain: string, moves: ReadonlyArray<GrowthMove>) => {
  const history = rows.filter(r => r.operation === "seo.traffic_history" && r.subject === domain).sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0]
  const decoded = readMonths(history?.findings)
  const months = (decoded._tag === "Some" ? decoded.value.months : [])
    .filter(m => m.year !== null && m.month !== null && m.month >= 1 && m.month <= 12).map(m => ({ key: mkey(m.year!, m.month!), traffic: m.organicTraffic !== null && m.organicTraffic >= 0 ? m.organicTraffic : null }))
    .sort((a, b) => a.key.localeCompare(b.key))
  const growth = months.map((m, i) => ({ key: m.key, growth: i === 0 || m.traffic === null || months[i - 1]!.traffic === null || months[i - 1]!.traffic === 0 ? null : (m.traffic / months[i - 1]!.traffic! - 1) * 100 }))
  // Inflection: the month where average growth over it and the next two months
  // beats the three months before by the most. A sustained step, not one noisy month.
  let inflection: string | null = null, best = 0
  for (let i = 3; i + 2 < growth.length; i++) {
    const before = avg(growth.slice(i - 3, i).flatMap(g => g.growth === null ? [] : [g.growth])), after = avg(growth.slice(i, i + 3).flatMap(g => g.growth === null ? [] : [g.growth]))
    if (before !== null && after !== null && after > 0 && after - before > best) { best = after - before; inflection = growth[i]!.key }
  }
  const at = (key: string) => growth.findIndex(g => g.key === key)
  // Moves under 31 days apart form one cluster; the cluster gets the credit, never one move inside it.
  const sorted = [...moves].sort((a, b) => a.date.localeCompare(b.date))
  const clusters: { moves: GrowthMove[]; start: string }[] = []
  for (const m of sorted) { const last = clusters.at(-1); if (last && Date.parse(m.date) - Date.parse(last.moves.at(-1)!.date) < 31 * 864e5) last.moves.push(m); else clusters.push({ moves: [m], start: m.date }) }
  const lifts = clusters.map(c => { const i = at(monthOf(c.start))
    const before = i < 2 ? null : avg(growth.slice(i - 2, i).flatMap(g => g.growth === null ? [] : [g.growth])), after = i < 0 || i + 2 >= growth.length ? null : avg(growth.slice(i, i + 3).flatMap(g => g.growth === null ? [] : [g.growth]))
    return { start: c.start, moves: c.moves, before, after, lift: before === null || after === null ? null : after - before } })
  // Per channel: monthly move counts against growth 0, 1 and 2 months later.
  const channels = [...new Set(moves.map(m => m.channel))]
  const leads = channels.map(channel => { const counts = growth.map(g => moves.filter(m => m.channel === channel && monthOf(m.date) === g.key).length)
    const total = counts.reduce((s, v) => s + v, 0)
    const lags = [0, 1, 2].map(lag => { const pairs = growth.slice(lag).map((g, i) => [counts[i]!, g.growth] as const).filter((p): p is readonly [number, number] => p[1] !== null)
      return { lag, months: pairs.length, rho: growth.length < 12 || total < 5 ? null : spearman(pairs.map(p => p[0]), pairs.map(p => p[1]), 12) } })
    return { channel, moves: total, lags } })
  // Posts: dedupe per platform, drop posts under seven days old when collected, rank within the platform.
  const byPlatform = new Map<string, { post: SocialPost; collected: string; account: string | null; evidence: string }[]>()
  for (const r of rows.filter(r => POST_SOURCES.has(r.operation))) { const p = readPosts(r.findings); if (p._tag !== "Some") continue
    const list = byPlatform.get(p.value.platform) ?? []
    for (const post of p.value.posts) if (!list.some(x => x.post.id === post.id)) list.push({ post, collected: r.observedAt, account: p.value.account, evidence: r.id })
    byPlatform.set(p.value.platform, list) }
  const platforms = [...byPlatform].map(([platform, list]) => {
    const settled = list.filter(x => !x.post.publishedAt || Date.parse(x.collected) - Date.parse(x.post.publishedAt) >= 7 * 864e5)
    const ranked = settled.flatMap(x => { const e = engagement(platform, x.post); return e === null ? [] : [{ ...x, engagement: e, perDay: x.post.publishedAt ? e / Math.max(1, (Date.parse(x.collected) - Date.parse(x.post.publishedAt)) / 864e5) : null }] }).sort((a, b) => b.engagement - a.engagement)
    const top = ranked.slice(0, Math.max(1, Math.floor(ranked.length / 4))), bottom = ranked.slice(Math.ceil(ranked.length / 2))
    const counted = traits.map(([name, test]) => { const t = top.map(x => test(x.post)).filter((v): v is boolean => v !== null), b = bottom.map(x => test(x.post)).filter((v): v is boolean => v !== null)
      return { trait: name, top: t.filter(Boolean).length, topOf: t.length, bottom: b.filter(Boolean).length, bottomOf: b.length } }).filter(c => c.topOf && c.bottomOf)
    const dated = ranked.filter(x => x.post.publishedAt).sort((a, b) => a.post.publishedAt!.localeCompare(b.post.publishedAt!))
    return { platform, accounts: [...new Set(list.map(x => x.account).filter(Boolean))] as string[], pulled: list.length, ranked: ranked.length, tooFew: ranked.length < 20, top, bottom, counted,
      firstDate: dated[0]?.post.publishedAt ?? null, lastDate: dated.at(-1)?.post.publishedAt ?? null,
      fastest: [...ranked].filter(x => x.perDay !== null).sort((a, b) => b.perDay! - a.perDay!).slice(0, 5) }
  })
  const first = months.find(m => m.traffic !== null)?.traffic ?? null, last = [...months].reverse().find(m => m.traffic !== null)?.traffic ?? null
  return { months, growth, inflection, lifts, leads, platforms, multiple: first && last && months.length > 1 ? last / first : null,
    evidence: rows.map(({ findings: _f, ...r }) => r) }
}
export type GrowthAnalysis = ReturnType<typeof analyseGrowth>

// ---------------------------------------------------------------- inputs

const Channel = Schema.Literal("Search", "AI answers", "Ads", "X", "YouTube", "TikTok", "Instagram", "LinkedIn", "Reddit", "Press", "Partners", "Product loop", "Community", "Email", "Other")
const Day = Schema.String.pipe(Schema.pattern(/^\d{4}-\d{2}-\d{2}$/))
export const GrowthMove = Schema.Struct({ date: Day, channel: Channel, title: Schema.String.pipe(Schema.minLength(3), Schema.maxLength(200)), reach: Schema.optional(Schema.String.pipe(Schema.maxLength(80))), label: Label, evidenceIds: Evidence })
export type GrowthMove = typeof GrowthMove.Type
const Play = Schema.Struct({ title: Schema.String.pipe(Schema.minLength(3), Schema.maxLength(160)), channel: Channel, effort: Schema.Literal("A day", "A week", "A quarter"), label: Label, evidenceIds: Evidence,
  firstResult: Schema.String.pipe(Schema.minLength(3), Schema.maxLength(200)), cost: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(120)), prompt: Schema.String.pipe(Schema.minLength(20), Schema.maxLength(2000)) })
const SECTIONS = ["The path", "Channel pattern", "House style", "Formulas", "Product loop", "What comes next", "Things to skip", "Two-week plan"] as const
const Finding = Schema.Struct({ section: Schema.Literal(...SECTIONS), channel: Schema.optional(Channel), finding: Schema.String.pipe(Schema.minLength(5), Schema.maxLength(1200)), label: Label, evidenceIds: Evidence, limitation: Schema.optional(Schema.String.pipe(Schema.maxLength(300))) })
const common = { domain: Domain, brand: Schema.String.pipe(Schema.minLength(2), Schema.maxLength(100)), mode: Schema.optional(Schema.Literal("full", "content")), market: Schema.optional(Schema.String.pipe(Schema.filter(m => Object.hasOwn(MARKETS, m)))) }
export const GrowthInvestigationInput = Schema.Struct(common)
export const GrowthReportInput = Schema.Struct({ ...common, observationIds: Schema.Array(Schema.UUID).pipe(Schema.minItems(1), Schema.maxItems(80)), moves: Schema.Array(GrowthMove).pipe(Schema.maxItems(80)),
  plays: Schema.Array(Play).pipe(Schema.maxItems(12)), findings: Schema.optional(Schema.Array(Finding).pipe(Schema.maxItems(60))), branding: Schema.optional(ReportBranding) })

// ---------------------------------------------------------------- tools

const FULL = ["site.profile", "site.content", "site.pricing", "site.partners", "site.technologies", "site.growth_signals", "site.history", "company.jobs", "seo.traffic_history", "seo.ranked_keywords", "seo.top_pages", "seo.backlinks", "seo.anchors",
  "ai.answers", "ai.chatgpt_search", "ads.meta_pages", "ads.meta_page_ads", "ads.google_transparency", "social.x_posts", "social.youtube_channel_videos", "social.youtube.search", "social.tiktok_account", "social.instagram_posts", "social.linkedin_company_posts", "community.reddit.search", "community.hackernews"]
const CONTENT = ["site.profile", "social.x_posts", "social.youtube_channel_videos", "social.tiktok_account", "social.instagram_posts", "social.linkedin_company_posts", "community.reddit.search"]

export const startGrowthInvestigation = (ctx: ToolContext, i: typeof GrowthInvestigationInput.Type) => Effect.gen(function*() {
  yield* scope(ctx)
  const domain = normalizeDomain(i.domain)!, mode = i.mode ?? "full"
  return { summary: `Growth analysis of ${i.brand} (${domain}), ${mode} mode: collect evidence, then build the report`, citations: [], data: {
    target: { domain, brand: i.brand, mode, market: i.market ?? "US" },
    saved: yield* recentEvidence(ctx, [domain, i.brand.toLowerCase()]), capabilities: yield* availability(ctx, mode === "content" ? CONTENT : FULL),
    workflow: [
      "Reuse recent saved evidence for the same target. Quote prices and get approval for paid pulls before running them; this tool spends nothing. Every finding is Seen (a result shows it, linked) or Inferred (reasoned from what was seen, say from what). Nothing seen means not seen.",
      "The site: read home, about, pricing, sign-up and onboarding pages, the partner or affiliate page and the changelog (read_web_pages or crawl_website). Record how people sign up, what is free, trial length and how it ends, plans and prices, the first thing a new user is told to do, and every place a non-user meets the product (shared outputs, public pages, embeds, badges, invites). Collect the official social handles linked from the site and the founders' X handles.",
      "Stack and news: site.technologies (analytics, ad pixels, referral, lifecycle email), site.partners, site.growth_signals, dated launches and funding. A pixel is Seen; what runs on it is Inferred.",
      "When it grew (full mode): seo.traffic_history for 24 months. The report marks the inflection from the data; line up launches, funding and first-seen pixels against it.",
      "Search and AI answers: seo.ranked_keywords (order by visits), seo.top_pages; brand vs non-brand share; three buyer questions through ai.answers or ai.chatgpt_search, noting which brands are named and which pages are cited. For a deep search investigation use investigate_seo.",
      "Ads: ads.meta_pages then ads.meta_page_ads (status ACTIVE for what runs now), ads.google_transparency by domain. Per network: active count, oldest still running (60+ days usually means it works), hook, offer and landing page. No ads is a Seen finding.",
      "Who talks about it: founder posts (social.x_posts on founder handles), creator videos (social.youtube.search, social.tiktok_search), community.reddit.search and community.hackernews. Label each as founder or team, creator (sponsored when marked), user or press, dated.",
      "Its own content, every handle: social.youtube_channel_videos (latest, then once popular), social.tiktok_account, social.instagram_posts, social.x_posts, social.linkedin_company_posts. Pull the latest 60 posts or six months, page by page within the approved spend. The report ranks posts within each channel, compares the top quarter with the bottom half on counted traits, and refuses a pattern under 20 posts.",
      "Look at the top posts' images (open the image links with read_web_pages where possible). Record per channel the pattern (3-5 traits the top quarter shares and the bottom lacks, counted), the house style (colours with hex, fonts, templates, logo placement, series) and 2-3 fill-in formulas with a real example. What an image shows is Seen; why it works is Inferred. An image not opened is not described.",
      "Links and loops: seo.anchors; one anchor on thousands of domains (\"Made with\", \"Powered by\") is a product loop, its first-seen date dates it. Drop link-seller anchors. Read three pages carrying it.",
      "What comes next: company.jobs; growth, SEO, paid, lifecycle, community, partnerships, content, design, video and country roles show which channel it scales.",
      "Moves: list every dated move (launch, raise, founder post, creator video, ad start, loop first seen, new format, hire) with channel, date, reach and evidence. The report computes the lift around each cluster of moves (growth in the two months before vs the month of and two after) and per-channel lagged correlations; under 12 months or 5 moves it shows rows without a correlation.",
      "The path (findings): get noticed, sign up, first win, pay, share; each stage Seen or Inferred with evidence.",
      "Plays: ten, ordered by evidence, timing (started before the inflection), lift and fit for the business's stage. Each with effort, time to first result and metric, cost to try, and a paste-ready prompt that starts it for this business (pages to build, rules to draft, events to add, lists to find, posts to make). One play per channel that showed a pattern, its prompt carrying that channel's formula and house style. Add 2-3 things to skip and why, and a two-week plan per channel to use.",
      "Build with build_growth_report using explicit observationIds. It saves a REPORT artifact; nothing is published or sent.",
    ],
    modes: { full: "Site, stack, growth curve, search, ads, word of mouth, own content, loops, hiring, moves vs growth, path, plays", content: "Handles, own content per channel, patterns, house style, formulas and ready titles" },
    boundaries: "Public evidence only. No accounts, forms or contact. Moves lining up with growth is not proof they caused it.",
  } } satisfies AgentToolResult
})

export const renderGrowthReport = (a: GrowthAnalysis, i: typeof GrowthReportInput.Type, date: string) => {
  const findings = i.findings ?? [], mode = i.mode ?? "full"
  const cites = (ids: ReadonlyArray<string>) => `<span class="muted">${ids.map(id => esc(id.slice(0, 8))).join(", ")}</span>`
  const section = (name: typeof SECTIONS[number], channel?: string) => findings.filter(f => f.section === name && (channel === undefined || f.channel === channel))
  const findingRows = (fs: ReadonlyArray<typeof Finding.Type>) => table(["Finding", "", "Evidence", "Limits"], fs.map(f => [esc(f.finding), pill(f.label), cites(f.evidenceIds), esc(f.limitation, "")]), "Not recorded")
  const curve = a.months.length ? lineChart({ label: "Estimated monthly organic visits with dated moves", yLabel: "Estimated monthly visits", points: a.months.map(m => ({ x: m.key, y: m.traffic })),
    pins: a.lifts.map(l => ({ x: monthOf(l.start), text: `${l.start}: ${l.moves.map(m => m.title).join("; ")}. Lift ${pct(l.lift)}` })) }) : "<p>No traffic history selected, so growth timing is not checked.</p>"
  const growth = `<section id="growth"><h2>When it grew</h2>${curve}<p>${a.inflection ? `The steepest sustained rise starts in ${esc(a.inflection)}.` : "No inflection could be marked from the selected months."} Visits are the provider's estimate, not measured traffic.</p>
<h3>Moves against growth</h3>${table(["Starts", "Moves", "Growth before (2 months)", "Growth after (3 months)", "Lift"], a.lifts.map(l => [esc(l.start), l.moves.map(m => `${esc(m.channel)}: ${esc(m.title)} ${pill(m.label)}${m.reach ? ` <span class="muted">${esc(m.reach)}</span>` : ""}`).join("<br>"), pct(l.before), pct(l.after), `<strong>${pct(l.lift)}</strong>`]), "No dated moves recorded")}
<p>Lift is average monthly growth from the move's month through two months after, minus the two months before. Moves under a month apart share one lift. A lift is Seen as numbers; that the move caused it is Inferred.</p>
<h3>Which channel leads growth</h3>${table(["Channel", "Moves", "Same month", "One month later", "Two months later"], a.leads.map(l => [esc(l.channel), num(l.moves, 0), ...l.lags.map(g => g.rho === null ? "Too little data" : `${num(g.rho, 2)} <span class="muted">over ${g.months} months</span>`)]), "No moves recorded")}<p>Spearman correlation of monthly move counts with monthly growth. Needs 12 months and 5 moves on a channel.</p></section>`
  const channels = a.platforms.map(p => { const name = p.platform[0]!.toUpperCase() + p.platform.slice(1), channel = p.platform === "x" ? "X" : p.platform === "youtube" ? "YouTube" : p.platform === "tiktok" ? "TikTok" : p.platform === "linkedin" ? "LinkedIn" : name
    const card = (x: typeof p.top[number]) => `<div class="card">${thumb(x.post.image, x.post.url, x.post.text ?? "")}<p>${link(x.post.url, (x.post.text ?? "Post").slice(0, 90))}</p><p class="muted">${esc(x.post.publishedAt?.slice(0, 10), "Undated")}, ${esc(num(x.engagement, 0))}</p></div>`
    return `<h3>${esc(channel)}</h3><p class="muted">${esc(p.accounts.join(", ") || "Search results")}: ${p.pulled} posts pulled, ${p.ranked} ranked${p.firstDate ? `, ${esc(p.firstDate.slice(0, 10))} to ${esc(p.lastDate!.slice(0, 10))}` : ""}. Posts under seven days old are left out.</p>
${p.tooFew ? "<p><strong>Too few posts to call a pattern.</strong></p>" : ""}<div class="two"><div><h4>Top quarter</h4><div class="grid">${p.top.slice(0, 8).map(card).join("")}</div></div><div><h4>Bottom half</h4><div class="grid">${p.bottom.slice(-6).map(card).join("")}</div></div></div>
<h4>Counted traits</h4>${table(["Trait", "Top quarter", "Bottom half"], p.counted.map(c => [esc(c.trait), `${c.top} of ${c.topOf}`, `${c.bottom} of ${c.bottomOf}`]))}
<h4>Fastest spreading</h4>${table(["Post", "Published", "Engagement per day"], p.fastest.map(x => [link(x.post.url, (x.post.text ?? "Post").slice(0, 80)), esc(x.post.publishedAt?.slice(0, 10)), num(x.perDay, 0)]))}
${["Channel pattern", "House style", "Formulas"].map(s => `<h4>${esc(s)}</h4>${findingRows(section(s as typeof SECTIONS[number], channel))}`).join("")}` }).join("")
  const plays = i.plays.map((p, n) => `<div class="card" style="margin:12px 0"><h3>${n + 1}. ${esc(p.title)} ${pill(p.label)}</h3><p class="muted">${esc(p.channel)}, ${esc(p.effort)}, first result: ${esc(p.firstResult)}, cost to try: ${esc(p.cost)}</p><p>Evidence: ${cites(p.evidenceIds)}</p>${prompt(p.prompt)}</div>`).join("") || "<p>No plays recorded.</p>"
  const body = `${mode === "full" ? growth : ""}<section id="channels"><h2>Content, channel by channel</h2>${channels || "<p>No post samples selected.</p>"}<p>Engagement is views on YouTube, TikTok and X, likes plus comments on Instagram, reactions on LinkedIn. Channels are never compared with each other.</p></section>
${mode === "full" ? `<section id="path"><h2>The path a customer takes</h2>${findingRows(section("The path"))}<h2>Product loop</h2>${findingRows(section("Product loop"))}<h2>What comes next</h2>${findingRows(section("What comes next"))}</section>` : ""}
<section id="plays"><h2>Plays for your business</h2>${plays}<h2>Things to skip</h2>${findingRows(section("Things to skip"))}<h2>Two-week plan</h2>${findingRows(section("Two-week plan"))}</section>
<section id="method"><h2>Method and evidence</h2><p>Seen means a collected result shows it; Inferred means reasoned from what was seen. Counts are as pulled, never scaled. Public evidence only; no affiliation with ${esc(i.brand)}.</p>${table(["Evidence", "Source", "Subject", "Collected"], a.evidence.map(r => [esc(r.id.slice(0, 8)), esc(r.operation), esc(r.subject), esc(r.observedAt.slice(0, 10))]))}<p class="foot">Read-only research saved ${esc(date)}. Nothing was published or sent.</p></section>`
  return page({ title: `${i.brand} growth analysis`, eyebrow: `${normalizeDomain(i.domain)} in ${i.market ?? "US"}, ${mode === "full" ? "full analysis" : "content analysis"}, ${date}`, heading: `How ${i.brand} gets its users`,
    kpis: [[a.multiple === null ? "Not checked" : `${num(a.multiple, 1)}x`, "Growth over the selected months"], [a.inflection ?? "Not checked", "Inflection month"], [String(i.moves.length), "Dated moves"], [String(a.platforms.reduce((s, p) => s + p.pulled, 0)), "Posts read"]],
    nav: [...(mode === "full" ? [["growth", "Growth"] as const] : []), ["channels", "Channels"], ...(mode === "full" ? [["path", "Path"] as const] : []), ["plays", "Plays"], ["method", "Method"]], body, branding: i.branding })
}

export const buildGrowthReport = (ctx: ToolContext, i: typeof GrowthReportInput.Type) => Effect.gen(function*() {
  yield* scope(ctx)
  const ids = new Set(i.observationIds)
  if ([...i.moves, ...i.plays, ...(i.findings ?? [])].some(x => x.evidenceIds.some(id => !ids.has(id)))) return { summary: "Every move, play and finding must cite selected evidence", citations: [], data: { status: "INVALID_EVIDENCE" } } satisfies AgentToolResult
  const rows = yield* loadObservations(ctx, i.observationIds)
  const domain = normalizeDomain(i.domain)!
  const analysis = analyseGrowth(rows, domain, i.moves)
  const date = rows.map(r => r.observedAt).sort().at(-1)!.slice(0, 10)
  const content = renderGrowthReport(analysis, i, date)
  if (content.length > ARTIFACT_MAX_CHARS) return { summary: "Report exceeds the artifact size limit; select fewer observations", citations: [], data: { status: "TOO_LARGE", maxChars: ARTIFACT_MAX_CHARS } } satisfies AgentToolResult
  const saved = yield* createArtifact(ctx, { kind: "REPORT", format: "HTML", title: `${i.brand}: growth analysis`, content }, "ASSISTANT")
  return { summary: `Saved ${i.brand}'s growth analysis from ${rows.length} observations`, citations: [], artifacts: [saved.artifact], data: { artifact: saved.artifact, saved: saved.saved,
    inflection: analysis.inflection, growthMultiple: analysis.multiple, lifts: analysis.lifts.map(l => ({ start: l.start, moves: l.moves.length, lift: l.lift })),
    channels: analysis.platforms.map(p => ({ platform: p.platform, pulled: p.pulled, ranked: p.ranked, tooFew: p.tooFew })),
    limitations: "Traffic is the provider's estimate. Lifts and correlations line moves up with growth; they do not prove cause. Post patterns hold for the sampled posts only." } } satisfies AgentToolResult
})

export const growthDeclarations: ReadonlyArray<ToolDeclaration> = [
  { name: "investigate_growth", description: "Start a growth analysis of a company: how it gets its users, when it grew, which moves lined up with growth on each channel, how its content is made and what wins, and plays for this business. Modes full (default) and content (titles, thumbnails, covers, captions per channel only). Returns the collection plan, available sources and saved evidence. Read-only; spends nothing. Finish with build_growth_report.", parametersJsonSchema: JSONSchema.make(GrowthInvestigationInput) },
  { name: "build_growth_report", description: "Compute a company's growth evidence and save a finished HTML REPORT artifact: growth curve with the inflection and every dated move pinned, lift around each move cluster, per-channel lagged correlations, per-channel top vs bottom posts with counted traits and fastest spreaders, the customer path, and plays with ready prompts. Requires explicit saved observation IDs; every move, play and finding must cite them. No provider calls, publication or outreach.", parametersJsonSchema: JSONSchema.make(GrowthReportInput) },
]
