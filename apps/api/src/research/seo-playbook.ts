import { reportCharts } from "./report-charts.js"
import { Schema } from "effect"
import { analyse, type Brands } from "./answers.js"
import { normalizeDomain, normalizeUrl } from "./inputs.js"

const N = Schema.NullOr(Schema.Number)
const S = Schema.NullOr(Schema.String)
const Keyword = Schema.Struct({ keyword: S, url: S, position: N, volume: N, estimatedVisits: Schema.optional(N) })
const Month = Schema.Struct({ year: N, month: N, organicTraffic: N, organicKeywords: N })
const Link = Schema.Struct({ sourceUrl: S, targetUrl: S, anchor: S, dofollow: Schema.NullOr(Schema.Boolean), firstSeen: S })
const Page = Schema.Struct({ url: S, estimatedVisits: N, keywords: N })
const Answer = Schema.Struct({ engine: Schema.String, model: Schema.String, prompt: Schema.String, answeredAt: Schema.String, text: Schema.String })
const Keywords = Schema.Struct({ keywords: Schema.Array(Keyword), total: Schema.optional(N) })
const Pages = Schema.Struct({ pages: Schema.Array(Page), total: Schema.optional(N) })
const Months = Schema.Struct({ months: Schema.Array(Month) })
const Links = Schema.Struct({ links: Schema.Array(Link), total: Schema.optional(N) })
const Answers = Schema.Struct({ answers: Schema.Array(Answer) })
const Anatomy = Schema.Struct({ url: Schema.String, title: S, visibleWords: Schema.Number, tables: Schema.Number, images: Schema.Number, faq: Schema.Boolean, author: S, modified: S, textWithoutJavascript: Schema.Boolean })
const Designs = Schema.Struct({ pages: Schema.Array(Schema.Struct({ anatomy: Schema.NullOr(Anatomy) })) })
const Access = Schema.Struct({ domain: Schema.String, agents: Schema.Array(Schema.Struct({ agent: Schema.String, use: Schema.String, allowed: Schema.NullOr(Schema.Boolean) })) })

export interface SeoEvidence { readonly id: string; readonly operation: string; readonly subject: string; readonly observedAt: string; readonly findings: unknown }
export const SeoMove = Schema.Struct({
  title: Schema.String.pipe(Schema.minLength(3), Schema.maxLength(160)),
  horizon: Schema.Literal("Short term", "Mid-term", "Long term"),
  channel: Schema.Literal("SEO", "AEO"),
  evidenceIds: Schema.Array(Schema.UUID).pipe(Schema.minItems(1), Schema.maxItems(10)),
  action: Schema.String.pipe(Schema.minLength(10), Schema.maxLength(1500)),
  success: Schema.String.pipe(Schema.minLength(5), Schema.maxLength(300)),
  risk: Schema.String.pipe(Schema.minLength(5), Schema.maxLength(300)),
})
export type SeoMove = typeof SeoMove.Type
export const SeoFinding = Schema.Struct({
  section: Schema.Literal("Stage", "Page design", "Changes", "AI questions", "AI access", "What did not work"),
  finding: Schema.String.pipe(Schema.minLength(5), Schema.maxLength(800)),
  evidenceIds: Schema.Array(Schema.UUID).pipe(Schema.minItems(1), Schema.maxItems(10)),
  limitation: Schema.String.pipe(Schema.minLength(5), Schema.maxLength(400)),
})
export type SeoFinding = typeof SeoFinding.Type
const readKeywords = Schema.decodeUnknownOption(Keywords)
const readPages = Schema.decodeUnknownOption(Pages)
const readMonths = Schema.decodeUnknownOption(Months)
const readLinks = Schema.decodeUnknownOption(Links)
const readAnswers = Schema.decodeUnknownOption(Answers)
const readDesigns = Schema.decodeUnknownOption(Designs)
const readAccess = Schema.decodeUnknownOption(Access)
const value = <T>(o: { readonly _tag: "None" } | { readonly _tag: "Some"; readonly value: T }): T | null => o._tag === "Some" ? o.value : null
const sum = (xs: ReadonlyArray<number>) => xs.reduce((a, b) => a + b, 0)
const positive = (n: number | null | undefined) => n !== null && n !== undefined && Number.isFinite(n) && n >= 0 ? n : null
const share = (a: number, b: number) => b > 0 ? Math.round(a / b * 1000) / 10 : null
const owned = (url: string, domain: string) => { const host = normalizeDomain(url); return host === domain || host?.endsWith(`.${domain}`) === true }
export const pageFamily = (url: string) => {
  const path = new URL(url).pathname.toLowerCase()
  return /^\/(blog|guides?|docs?|templates?|integrations?|pricing|compare|alternatives?|use-cases?|glossary|locations?)(\/|$)/.exec(path)?.[1] ?? (path === "/" ? "home" : "other")
}
export const keywordGroup = (keyword: string, brand: string, domain: string) => {
  const k = keyword.toLowerCase()
  if ([brand.toLowerCase(), domain, domain.split(".")[0] ?? domain].filter(x => x.length >= 3).some(x => k.includes(x))) return "Brand"
  if (/\b(price|pricing|cost|plans?|cheap|free)\b/.test(k)) return "Pricing"
  if (/\b(vs|versus|alternatives?|best|reviews?|compare)\b/.test(k)) return "Comparisons"
  if (/\b(how|what|why|guide|tutorial)\b/.test(k)) return "Learning"
  if (/\b(templates?|examples?|ideas)\b/.test(k)) return "Templates"
  return "Other"
}

/** Computes only from explicitly selected evidence. Missing estimates stay null. */
export const analyseSeo = (domain: string, brand: string, rows: ReadonlyArray<SeoEvidence>, ownDomain?: string) => {
  const latest = (id: string, subject = domain) => rows.filter(r => r.operation === id && r.subject === subject).sort((a, b) => b.observedAt.localeCompare(a.observedAt))[0]
  const ranked = latest("seo.ranked_keywords"), pageRow = latest("seo.top_pages"), historyRow = latest("seo.traffic_history"), linkRow = latest("seo.backlink_details")
  // Multiple pages of a pull are merged, retaining the newest record for a keyword/URL.
  const keywords = [...new Map(rows.filter(r => r.operation === "seo.ranked_keywords" && r.subject === domain).sort((a, b) => a.observedAt.localeCompare(b.observedAt))
    .flatMap(r => value(readKeywords(r.findings))?.keywords ?? []).filter(k => k.keyword && k.url && normalizeUrl(k.url) && owned(k.url, domain)).map(k => [`${k.keyword}|${k.url}`, k] as const)).values()]
  const pages = [...new Map(rows.filter(r => r.operation === "seo.top_pages" && r.subject === domain).sort((a, b) => a.observedAt.localeCompare(b.observedAt))
    .flatMap(r => value(readPages(r.findings))?.pages ?? []).filter(p => p.url && normalizeUrl(p.url) && owned(p.url, domain)).map(p => [p.url, p] as const)).values()]
    .sort((a, b) => (b.estimatedVisits ?? -1) - (a.estimatedVisits ?? -1))
  const months = (value(readMonths(historyRow?.findings))?.months ?? []).filter(m => m.year !== null && m.month !== null && m.month >= 1 && m.month <= 12)
    .sort((a, b) => a.year! - b.year! || a.month! - b.month!)
  const current = positive(months.at(-1)?.organicTraffic), first = positive(months[0]?.organicTraffic)
  const links = [...new Map(rows.filter(r => r.operation === "seo.backlink_details" && r.subject === domain).flatMap(r => value(readLinks(r.findings))?.links ?? [])
    .filter(l => l.sourceUrl && l.targetUrl && normalizeUrl(l.sourceUrl) && normalizeUrl(l.targetUrl) && owned(l.targetUrl, domain)).map(l => [`${l.sourceUrl}|${l.targetUrl}|${l.anchor}`, l] as const)).values()]
  const visits = sum(keywords.flatMap(k => positive(k.estimatedVisits) === null ? [] : [k.estimatedVisits!]))
  const groups = [...new Set(keywords.map(k => keywordGroup(k.keyword!, brand, domain)))].map(group => {
    const ks = keywords.filter(k => keywordGroup(k.keyword!, brand, domain) === group)
    return { group, keywords: ks.length, visits: sum(ks.flatMap(k => positive(k.estimatedVisits) === null ? [] : [k.estimatedVisits!])), missingVisits: ks.filter(k => positive(k.estimatedVisits) === null).length }
  })
  const brands: Brands = { target: { name: brand, aliases: [], domains: [domain], matchCase: false, ambiguity: null }, competitors: [], owned: [domain], source: "SEO investigation target" }
  const answers = [...new Map(rows.filter(r => r.operation === "ai.answers" || r.operation.startsWith("ai.google_") || r.operation === "ai.chatgpt_search" || r.operation === "ai.gemini_search").flatMap(r => value(readAnswers(r.findings))?.answers ?? [])
    .map(a => [`${a.engine}|${a.model}|${a.prompt}|${a.answeredAt}`, a] as const)).values()].map(a => analyse(a.text, brands, a))
  // Branded prompts bias visibility. Keep them available for accuracy review, outside the denominator.
  const neutralAnswers = answers.filter(a => !analyse(a.prompt, brands, a).brandMentioned)
  const engines = [...new Set(neutralAnswers.map(a => `${a.engine} / ${a.model}`))].map(engine => {
    const as = neutralAnswers.filter(a => `${a.engine} / ${a.model}` === engine)
    const prompts = [...new Set(as.map(a => a.prompt))]
    const positions = as.flatMap(a => a.brandPosition === null ? [] : [a.brandPosition])
    return { engine, runs: as.length, prompts: prompts.length, repeated: prompts.every(p => as.filter(a => a.prompt === p).length >= 2), mentioned: as.filter(a => a.brandMentioned).length,
      mentionShare: share(as.filter(a => a.brandMentioned).length, as.length), averagePosition: positions.length ? sum(positions) / positions.length : null }
  })
  const sources = [...new Set(neutralAnswers.flatMap(a => a.citations.map(c => c.url)))].map(url => ({ url, type: neutralAnswers.flatMap(a => a.citations).find(c => c.url === url)?.sourceType ?? "WEBSITE", answers: neutralAnswers.filter(a => a.citations.some(c => c.url === url)).length }))
  const ownKeywords = ownDomain ? rows.filter(r => r.operation === "seo.ranked_keywords" && r.subject === ownDomain).flatMap(r => value(readKeywords(r.findings))?.keywords ?? []) : []
  const gap = ownDomain && ownKeywords.length ? keywords.filter(k => k.position !== null && k.position <= 10 && !ownKeywords.some(o => o.keyword === k.keyword && o.position !== null && o.position <= 20)) : null
  const coverage = [
    { topic: "Ranked keywords", checked: !!ranked, rows: keywords.length, total: value(readKeywords(ranked?.findings))?.total ?? null },
    { topic: "Landing pages", checked: !!pageRow, rows: pages.length, total: value(readPages(pageRow?.findings))?.total ?? null },
    { topic: "Monthly history", checked: !!historyRow, rows: months.length, total: null },
    { topic: "Individual backlinks", checked: !!linkRow, rows: links.length, total: value(readLinks(linkRow?.findings))?.total ?? null },
    { topic: "AI answers", checked: answers.length > 0, rows: answers.length, total: null },
  ]
  const designs = rows.filter(r => r.operation === "seo.page_anatomy").flatMap(r => value(readDesigns(r.findings))?.pages.flatMap(p => p.anatomy ? [p.anatomy] : []) ?? [])
  const access = rows.filter(r => r.operation === "seo.ai_access").flatMap(r => { const a = value(readAccess(r.findings)); return a ? [a] : [] })
  return { analyses: rows.filter(r => r.operation.startsWith("research.")), domain, brand, ownDomain: ownDomain ?? null, keywords, pages, months, links, groups, engines, sources, gap, coverage, designs, access,
    sampledKeywordVisits: keywords.length && keywords.every(k => positive(k.estimatedVisits) !== null) ? visits : null,
    growthMultiple: first !== null && first > 0 && current !== null && months.length > 1 ? current / first : null,
    concentration: [1, 3, 10].map(n => ({ pages: n, estimatedVisits: pages.length && pages.slice(0, n).every(p => positive(p.estimatedVisits) !== null) ? sum(pages.slice(0, n).map(p => p.estimatedVisits!)) : null,
      // Current domain total and page sample are different pulls: do not mix their denominators.
      sampleShare: pages.length && pages.every(p => positive(p.estimatedVisits) !== null) ? share(sum(pages.slice(0, n).map(p => p.estimatedVisits!)), sum(pages.map(p => p.estimatedVisits!))) : null })),
    evidence: rows.map(({ findings: _findings, ...r }) => r) }
}
export type SeoAnalysis = ReturnType<typeof analyseSeo>

const esc = (v: unknown) => String(v ?? "Not checked").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)
const link = (url: string | null) => url && normalizeUrl(url) ? `<a href="${esc(normalizeUrl(url))}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>` : "Not checked"
const number = (n: number | null | undefined) => n === null || n === undefined ? "Not checked" : n.toLocaleString("en-US", { maximumFractionDigits: 1 })
const table = (heads: string[], rows: string[][]) => `<div class="scroll"><table><thead><tr>${heads.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.map(r => `<tr>${r.map(x => `<td>${x}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${heads.length}">Not checked</td></tr>`}</tbody></table></div>`

/** Script-free interactions survive OpenRecord's artifact sandbox and work offline. */
export const ReportBranding = Schema.Struct({ readerName: Schema.String.pipe(Schema.minLength(2),Schema.maxLength(100)),accent: Schema.String.pipe(Schema.pattern(/^#[0-9a-fA-F]{6}$/)) })

export const renderSeoPlaybook = (a: SeoAnalysis, moves: ReadonlyArray<SeoMove>, date: string, mode: string, market: string, findings: ReadonlyArray<SeoFinding> = [], branding?: typeof ReportBranding.Type) => {
  const coverage = table(["Source", "Rows", "Provider total", "Coverage"], a.coverage.map(c => [esc(c.topic), number(c.rows), number(c.total), c.checked ? "Selected evidence only" : "Not checked"]))
  const history = table(["Month", "Estimated visits", "Ranked keywords"], a.months.map(m => [esc(`${m.year}-${String(m.month).padStart(2, "0")}`), number(m.organicTraffic), number(m.organicKeywords)]))
  const max = Math.max(1, ...a.months.map(m => m.organicTraffic ?? 0))
  const trend = `<div class="trend" role="img" aria-label="Estimated monthly organic traffic">${a.months.map(m => `<div><span>${number(m.organicTraffic)}</span><i style="height:${Math.max(1, (m.organicTraffic ?? 0) / max * 150)}px"></i><small>${esc(`${m.year}-${m.month}`)}</small></div>`).join("")}</div>`
  const seo = `${trend}${history}${reportCharts(a)}<h2>Traffic groups</h2>${table(["Group", "Keywords", "Estimated visits", "Missing estimates"], a.groups.map(g => [esc(g.group), number(g.keywords), g.missingVisits ? "Incomplete" : number(g.visits), number(g.missingVisits)]))}<h2>Landing pages</h2>${table(["Page", "Section", "Estimated visits", "Keywords"], a.pages.slice(0, 150).map(p => [link(p.url), p.url ? esc(pageFamily(p.url)) : "Unknown", number(p.estimatedVisits), number(p.keywords)]))}<h2>Concentration</h2>${table(["Top pages", "Estimated visits", "Page sample %"], a.concentration.map(c => [number(c.pages), number(c.estimatedVisits), number(c.sampleShare)]))}<p>Shares describe selected pages, not the whole domain.</p><h2>Keywords → pages</h2>${table(["Keyword", "Group", "Rank", "Searches", "Estimated visits", "Page"], a.keywords.slice(0, 200).map(k => [esc(k.keyword), esc(keywordGroup(k.keyword!, a.brand, a.domain)), number(k.position), number(k.volume), number(k.estimatedVisits), link(k.url)]))}<h2>You vs them</h2>${table(["Keyword", "Target rank", "Estimated visits"], (a.gap ?? []).slice(0, 100).map(k => [esc(k.keyword), number(k.position), number(k.estimatedVisits)]))}<p>Gaps cover selected keyword samples only.</p><h2>Backlinks by page</h2>${[...new Set(a.links.map(l => l.targetUrl))].slice(0, 80).map(url => `<details><summary>${esc(url)} · ${a.links.filter(l => l.targetUrl === url).length} sampled links</summary>${table(["Source", "Anchor", "Follow", "First seen"], a.links.filter(l => l.targetUrl === url).slice(0, 100).map(l => [link(l.sourceUrl), esc(l.anchor), l.dofollow === null ? "Unknown" : l.dofollow ? "Follow" : "Nofollow", esc(l.firstSeen)]))}</details>`).join("") || "Not checked"}`
  const aeo = `<h2>AI visibility</h2>${table(["Model", "Runs", "Questions", "Repeated", "Named %", "Average position"], a.engines.map(e => [esc(e.engine), number(e.runs), number(e.prompts), e.repeated ? "Yes" : "No", number(e.mentionShare), number(e.averagePosition)]))}<p>Mentions are not recommendations. Branded questions excluded.</p><h2>Quoted sources</h2>${table(["Source", "Type", "Answers"], a.sources.slice(0, 150).map(s => [link(s.url), esc(s.type), number(s.answers)]))}<p>Connected model samples; consumer product visibility unverified.</p><p>AI referral visits require the owner's analytics.</p>`
  const playbook = ["Short term", "Mid-term", "Long term"].map(h => `<h2>${h}</h2>${table(["Move", "Channel", "Evidence", "Agent prompt", "Success", "Risk"], moves.filter(m => m.horizon === h).map(m => [esc(m.title), esc(m.channel), m.evidenceIds.map(esc).join("<br>"), esc(m.action), esc(m.success), esc(m.risk)]))}`).join("")
  const reviewed = ["Stage", "Page design", "Changes", "AI questions", "AI access", "What did not work"].map(section => `<h2>${section}</h2>${table(["Interpretation", "Evidence", "Limits"], findings.filter(f => f.section === section).map(f => [esc(f.finding), f.evidenceIds.map(esc).join("<br>"), esc(f.limitation)]))}`).join("")
  const designTable = table(["Page", "Title", "Words", "Tables", "Images", "FAQ", "Author", "Updated"], a.designs.slice(0, 100).map(p => [link(p.url), esc(p.title), number(p.visibleWords), number(p.tables), number(p.images), p.faq ? "Yes" : "No", esc(p.author), esc(p.modified)]))
  const accessTable = table(["Domain", "Robot", "Use", "Policy"], a.access.flatMap(p => p.agents.map(b => [esc(p.domain), esc(b.agent), esc(b.use), b.allowed === null ? "Unknown" : b.allowed ? "Allowed" : "Blocked"])))
  const analysis = a.analyses.map(r => `<details><summary>${esc(r.operation)} · ${esc(r.observedAt)}</summary><p>Model estimates and descriptive statistical results require review. Source observation: ${esc(r.id)}</p><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(JSON.stringify(r.findings,null,2).slice(0,5000))}</pre></details>`).join("")
  const accent = branding && /^#[0-9a-fA-F]{6}$/.test(branding.accent) ? branding.accent : "#286247"
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(a.brand)} · Search playbook</title><style>body{margin:0;background:#f7f7f3;color:#202923;font:15px system-ui}main{max-width:1200px;margin:auto;padding:32px}h1{font-size:38px;letter-spacing:-1.5px}h2{margin-top:32px}p,small{color:#58675d}nav{display:flex;gap:8px;flex-wrap:wrap;position:sticky;top:0;background:#f7f7f3;padding:12px 0}nav a,summary{padding:12px;background:white;border:1px solid #dce2da;border-radius:8px;color:inherit;cursor:pointer}section{padding-top:18px}section:target{background:#fff;padding:18px;border-radius:12px}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;background:white;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:12px;border-bottom:1px solid #e1e6df;vertical-align:top}td{max-width:420px;overflow-wrap:anywhere}th{font-size:12px;color:#657368}a{color:${accent}}.kpis{display:flex;gap:24px;flex-wrap:wrap}.kpis strong{font-size:30px;display:block}.trend{display:flex;gap:12px;align-items:flex-end;overflow:auto;margin:24px 0}.trend div{display:flex;flex-direction:column;text-align:center;min-width:56px}.trend i{background:#6e927c;display:block;border-radius:4px;margin:6px}details{margin:8px 0}summary{font-weight:600}.foot{font-size:12px}</style><main>${branding ? `<p>Prepared for ${esc(branding.readerName)}</p>` : ""}<p>${esc(a.domain)} · ${esc(date)} · ${esc(market)} · ${esc(mode)} · Visits estimated</p><h1>${esc(a.brand)}: search playbook</h1><div class="kpis"><div><strong>${number(a.growthMultiple)}×</strong>Observed-period growth</div><div><strong>${number(a.sampledKeywordVisits)}</strong>Sampled keyword visits</div><div><strong>${a.pages.length}</strong>Sampled pages</div><div><strong>${a.engines.reduce((s, e) => s + e.runs, 0)}</strong>Neutral AI answers</div></div><nav><a href="#overview">Overview</a><a href="#stage">Stage</a><a href="#seo">SEO</a><a href="#aeo">AEO</a><a href="#playbook">Playbook</a></nav><section id="overview"><h2>Coverage</h2>${coverage}<p>Missing sources remain unknown. Correlation does not establish causation.</p></section><section id="stage">${reviewed}<h2>Page traits</h2>${designTable}<h2>Robot policy</h2>${accessTable}<h2>Dated observations</h2>${table(["Operation", "Subject", "Observed", "Evidence"], a.evidence.filter(r => !r.operation.startsWith("seo.")).map(r => [esc(r.operation), esc(r.subject), esc(r.observedAt), esc(r.id)]))}<p>Dates show observations, not when SEO investment began.</p></section><section id="seo">${mode === "aeo" ? "Outside selected mode" : seo}</section><section id="aeo">${mode === "seo" ? "Outside selected mode" : aeo}</section><section id="playbook">${playbook}<h2>Evidence analysis and quality</h2>${analysis || "No classification, fact-judging or statistical analysis selected."}<h2>Do not copy</h2><p>Link schemes, unsupported growth claims, mass pages without demand.</p><h2>Measurement</h2><p>Repeat the same neutral questions twice per model weekly. Compare changed pages with unchanged pages after 4–6 weeks. Measure search clicks and AI referrals separately.</p></section><section><h2>Evidence ledger</h2>${table(["ID", "Operation", "Subject", "Date"], a.evidence.map(r => [esc(r.id), esc(r.operation), esc(r.subject), esc(r.observedAt)]))}<p class="foot">Read-only research. Proposed moves are hypotheses awaiting review. No outreach sent or changes published. Tables are bounded for display; saved observations retain source rows.</p></section></main></html>`
}
