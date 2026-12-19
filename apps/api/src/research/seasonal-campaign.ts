// Seasonal campaign analysis: what one or more brands ran around a holiday,
// week by week and channel by channel, at what estimated cost, and whether it
// worked in sales. Dates and windows are computed here, never assumed by the
// model. Counts come from saved observations as pulled; only money is
// estimated, always as a low, mid and high range with the rate shown.
import { Effect, JSONSchema, Schema } from "effect"
import type { ToolContext, ToolDeclaration } from "../agent-registry.js"
import type { AgentToolResult } from "../agent-tools.js"
import { ARTIFACT_MAX_CHARS, createArtifact } from "../artifacts.js"
import { MARKETS } from "./endpoints/defs-seo.js"
import { LibraryAds, ShopProducts, SocialPosts, TrendWeeks, type LibraryAd, type ShopProduct, type SocialPost } from "./endpoints/defs-social.js"
import { availability, loadObservations, recentEvidence, scope, type Observation } from "./growth-analysis.js"
import { Domain, normalizeDomain } from "./inputs.js"
import { esc, Evidence, Label, lineChart, link, money, num, page, pill, prompt, ReportBranding, stackedColumns, table, thumb } from "./report-kit.js"

// ---------------------------------------------------------------- dates

const DAY = 864e5
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d))
const iso = (d: Date) => d.toISOString().slice(0, 10)
const add = (d: Date, days: number) => new Date(d.getTime() + days * DAY)
const nthWeekday = (y: number, m: number, weekday: number, n: number) => { const first = utc(y, m, 1); return add(first, ((weekday - first.getUTCDay() + 7) % 7) + (n - 1) * 7) }
export const HOLIDAYS = {
  black_friday: { name: "Black Friday", dates: (y: number) => { const bf = add(nthWeekday(y, 11, 4, 4), 1); return { day0: bf, peakEnd: add(bf, 3) } }, terms: ["black friday", "cyber monday", "bfcm"] },
  christmas: { name: "Christmas", dates: (y: number) => ({ day0: utc(y, 12, 1), peakEnd: utc(y, 12, 24) }), terms: ["christmas gift", "christmas sale", "holiday gift"] },
  singles_day: { name: "Singles' Day", dates: (y: number) => ({ day0: utc(y, 11, 11), peakEnd: utc(y, 11, 11) }), terms: ["singles day", "11.11", "double 11"] },
  valentines: { name: "Valentine's Day", dates: (y: number) => ({ day0: utc(y, 2, 1), peakEnd: utc(y, 2, 14) }), terms: ["valentines gift", "valentine's day", "valentines sale"] },
  mothers_day_us: { name: "Mother's Day", dates: (y: number) => { const day = nthWeekday(y, 5, 0, 2); return { day0: add(day, -14), peakEnd: day } }, terms: ["mothers day gift", "mother's day", "gifts for mom"] },
  halloween: { name: "Halloween", dates: (y: number) => ({ day0: utc(y, 10, 1), peakEnd: utc(y, 10, 31) }), terms: ["halloween", "halloween costume", "halloween sale"] },
} as const
type HolidayId = keyof typeof HOLIDAYS
const Day = Schema.String.pipe(Schema.pattern(/^\d{4}-\d{2}-\d{2}$/), Schema.filter(s => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s))
const Iso = Schema.String.pipe(Schema.length(10), Schema.filter(s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s))
/** A known holiday, or a custom season's name with its day 0 and peak end. */
const Short = (min: number, max: number) => Schema.String.pipe(Schema.filter(s => s.length >= min && s.length <= max || `Use ${min} to ${max} characters`))
const HolidayFields = { holiday: Short(3, 60), day0: Schema.optional(Iso), peakEnd: Schema.optional(Iso) }
const validHoliday = (i: { holiday: string; day0?: string | undefined; peakEnd?: string | undefined }) => Object.hasOwn(HOLIDAYS, i.holiday)
  || (!!i.day0 && !!i.peakEnd && i.day0 <= i.peakEnd && Date.parse(i.peakEnd) - Date.parse(i.day0) <= 60 * DAY) || "Use a known holiday id, or a custom name with day0 and peakEnd at most 60 days apart"
type HolidaySpec = HolidayId | { readonly name: string; readonly day0: string; readonly peakEnd: string; readonly terms: ReadonlyArray<string> }
export const holidayOf = (i: { holiday: string; day0?: string | undefined; peakEnd?: string | undefined }): HolidaySpec =>
  Object.hasOwn(HOLIDAYS, i.holiday) ? i.holiday as HolidayId : { name: i.holiday, day0: i.day0!, peakEnd: i.peakEnd!, terms: [i.holiday.toLowerCase()] }

export interface Season { readonly label: string; readonly year: number; readonly day0: string; readonly peakEnd: string; readonly baseline: readonly [string, string]; readonly ramp: readonly [string, string]; readonly peak: readonly [string, string]; readonly after: readonly [string, string]; readonly chart: readonly [string, string] }
/** The holiday's two seasons to compare: last year and this year so far when it is ahead or running, otherwise the season just over and the one before. */
export const seasons = (holiday: HolidaySpec, today: Date) => {
  const name = typeof holiday === "string" ? HOLIDAYS[holiday].name : holiday.name
  const terms = typeof holiday === "string" ? [...HOLIDAYS[holiday].terms] : [...holiday.terms]
  const datesFor = (y: number) => { if (typeof holiday === "string") return HOLIDAYS[holiday].dates(y)
    const shift = y - Number(holiday.day0.slice(0, 4)); const d0 = new Date(holiday.day0), pe = new Date(holiday.peakEnd); return { day0: utc(d0.getUTCFullYear() + shift, d0.getUTCMonth() + 1, d0.getUTCDate()), peakEnd: utc(pe.getUTCFullYear() + shift, pe.getUTCMonth() + 1, pe.getUTCDate()) } }
  const y = today.getUTCFullYear()
  // The occurrence that is coming or running now: this year's, unless it ended more than two weeks ago.
  const current = add(datesFor(y).peakEnd, 14) < today ? y + 1 : y
  const live = add(datesFor(current).day0, -84) <= today
  const years = live ? [current - 1, current] : [current - 2, current - 1]
  const season = (year: number, latest: boolean): Season => { const { day0, peakEnd } = datesFor(year)
    return { label: latest && live ? `This year so far (${year})` : latest ? `This season (${year})` : `Last year (${year})`, year, day0: iso(day0), peakEnd: iso(peakEnd),
      baseline: [iso(add(day0, -70)), iso(add(day0, -42))], ramp: [iso(add(day0, -28)), iso(add(day0, -1))], peak: [iso(day0), iso(peakEnd)], after: [iso(add(peakEnd, 1)), iso(add(peakEnd, 14))], chart: [iso(add(day0, -84)), iso(add(day0, 20))] } }
  const [prior, latest] = [season(years[0]!, false), season(years[1]!, true)]
  const final = add(new Date(latest.peakEnd), 14)
  return { name, terms, mode: live ? "live" as const : "retro" as const, prior, latest, dDay: Math.round((today.getTime() - new Date(latest.day0).getTime()) / DAY), finalOn: iso(final), tooEarly: today < final }
}

// ---------------------------------------------------------------- rates (estimates, always with a range)

const RATES = {
  adDay: { low: 50, mid: 150, high: 400, basis: "$150 per live Meta ad per day ($50 to $400)" },
  ownedPost: { low: 150, mid: 1000, high: 3000, basis: "$1,000 to make an owned post ($150 to $3,000)" },
  pr: { low: 30_000, mid: 100_000, high: 200_000, basis: "$100,000 per PR event or brand collaboration ($30,000 to $200,000)" },
  collab: [[10_000, 50, 150, 300], [100_000, 250, 750, 1_500], [500_000, 1_500, 3_000, 5_000], [1_000_000, 5_000, 8_000, 12_000], [Infinity, 10_000, 20_000, 50_000]] as const,
  buyRate: { low: 0.0006, mid: 0.002, high: 0.0036, basis: "0.2% of collab viewers buy (0.06% to 0.36%), a ceiling checked against real sold units" },
}
type Range = { low: number; mid: number; high: number }
const zero = (): Range => ({ low: 0, mid: 0, high: 0 })
const plus = (a: Range, b: Range): Range => ({ low: a.low + b.low, mid: a.mid + b.mid, high: a.high + b.high })
const times = (r: { low: number; mid: number; high: number }, n: number): Range => ({ low: r.low * n, mid: r.mid * n, high: r.high * n })
const collabRate = (followers: number | null): Range | null => { if (followers === null) return null; const t = RATES.collab.find(([max]) => followers < max)!; return { low: t[1], mid: t[2], high: t[3] } }

// ---------------------------------------------------------------- inputs

const Channel = Schema.Literal("Paid ads", "Social media collabs", "Owned social", "Site and offers", "Retail and prices", "Search and PR")
const Brand = Schema.Struct({ name: Schema.String.pipe(Schema.minLength(2), Schema.maxLength(80)), domain: Domain,
  handles: Schema.optional(Schema.Array(Schema.String.pipe(Schema.pattern(/^@?[A-Za-z0-9._-]{1,60}$/))).pipe(Schema.maxItems(12))),
  metaPageIds: Schema.optional(Schema.Array(Schema.String.pipe(Schema.pattern(/^\d{3,30}$/))).pipe(Schema.maxItems(5))),
  searchTerm: Schema.optional(Schema.String.pipe(Schema.minLength(2), Schema.maxLength(60))),
  dupeListingIds: Schema.optional(Schema.Array(Schema.String.pipe(Schema.maxLength(40))).pipe(Schema.maxItems(200))) })
type Brand = typeof Brand.Type
const Move = Schema.Struct({ date: Day, brand: Schema.String.pipe(Schema.maxLength(80)), channel: Channel, title: Schema.String.pipe(Schema.minLength(3), Schema.maxLength(200)), label: Label, evidenceIds: Evidence })
const TEST_NAMES = ["Demand rose", "Reach was cheap", "Sales rose", "Spend paid back", "Price held", "Demand was kept"] as const
const Grade = Schema.Literal("Pass", "Mixed", "Fail", "Can't tell yet")
const Reading = Schema.Struct({ brand: Schema.String.pipe(Schema.maxLength(80)), test: Schema.Literal(...TEST_NAMES), grade: Grade, number: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(120)), comparedWith: Schema.String.pipe(Schema.minLength(2), Schema.maxLength(160)), trust: Schema.Literal("High", "Medium", "Low"), evidenceIds: Evidence })
const Play = Schema.Struct({ title: Schema.String.pipe(Schema.minLength(3), Schema.maxLength(160)), startWeeksBefore: Schema.Int.pipe(Schema.between(0, 16)), effort: Schema.Literal("A day", "A week", "A quarter"), watch: Schema.String.pipe(Schema.minLength(3), Schema.maxLength(160)), label: Label, evidenceIds: Evidence, prompt: Schema.optional(Schema.String.pipe(Schema.minLength(20), Schema.maxLength(2000))) })
const SECTIONS = ["What the content says", "How the top posts were made", "Offer and pricing", "Other moves", "What worked", "What did not", "Things to skip"] as const
const Finding = Schema.Struct({ section: Schema.Literal(...SECTIONS), brand: Schema.optional(Schema.String.pipe(Schema.maxLength(80))), finding: Schema.String.pipe(Schema.minLength(5), Schema.maxLength(1200)), label: Label, evidenceIds: Evidence })
const Country = Schema.String.pipe(Schema.filter(m => Object.hasOwn(MARKETS, m)))
export const SeasonalInvestigationInput = Schema.Struct({ brands: Schema.Array(Schema.Struct({ name: Short(2, 80), domain: Domain })).pipe(Schema.filter(b => b.length >= 1 && b.length <= 5 || "One to five brands")), ...HolidayFields, country: Schema.optional(Country) }).pipe(Schema.filter(validHoliday))
export const SeasonalReportInput = Schema.Struct({ brands: Schema.Array(Brand).pipe(Schema.minItems(1), Schema.maxItems(5)), ...HolidayFields, country: Schema.optional(Country),
  observationIds: Schema.Array(Schema.UUID).pipe(Schema.minItems(1), Schema.maxItems(120)), moves: Schema.Array(Move).pipe(Schema.maxItems(120)), readings: Schema.optional(Schema.Array(Reading).pipe(Schema.maxItems(30))),
  plays: Schema.Array(Play).pipe(Schema.maxItems(8)), findings: Schema.optional(Schema.Array(Finding).pipe(Schema.maxItems(60))), branding: Schema.optional(ReportBranding) }).pipe(Schema.filter(validHoliday))

// ---------------------------------------------------------------- analysis

const readPosts = Schema.decodeUnknownOption(SocialPosts), readAds = Schema.decodeUnknownOption(LibraryAds), readShop = Schema.decodeUnknownOption(ShopProducts), readTrend = Schema.decodeUnknownOption(TrendWeeks)
const handleOf = (h: string) => h.replace(/^@/, "").toLowerCase()
const inRange = (d: string | null, [a, b]: readonly [string, string]) => d !== null && d.slice(0, 10) >= a && d.slice(0, 10) <= b
const weeksOf = (s: Season) => Array.from({ length: 15 }, (_, i) => { const start = add(new Date(s.day0), (i - 12) * 7); return { label: i === 12 ? "D0" : `W${i - 12 > 0 ? "+" : ""}${i - 12}`, start: iso(start), end: iso(add(start, 6)) } })
const mean = (xs: ReadonlyArray<number>) => xs.length ? xs.reduce((s, v) => s + v, 0) / xs.length : null

export const analyseBrandSeason = (rows: ReadonlyArray<Observation>, brand: Brand, s: Season, moves: ReadonlyArray<typeof Move.Type>, today: Date) => {
  const name = brand.name.toLowerCase(), domain = normalizeDomain(brand.domain)!, own = new Set((brand.handles ?? []).map(handleOf)), dupes = new Set(brand.dupeListingIds ?? [])
  const weeks = weeksOf(s)
  // Ads: Meta pages the brand runs, Google ads for its domain.
  const ads: (LibraryAd & { evidence: string; collected: string })[] = []
  for (const r of rows) { const a = readAds(r.findings); if (a._tag !== "Some") continue
    if ((a.value.network === "meta" && (brand.metaPageIds ?? []).includes(a.value.advertiser)) || (a.value.network === "google" && a.value.advertiser === domain))
      for (const ad of a.value.ads) if (!ads.some(x => x.id === ad.id && x.network === ad.network)) ads.push({ ...ad, evidence: r.id, collected: r.observedAt }) }
  // Posts: own handles are owned social; other authors in searches naming the brand are collabs.
  const owned: (SocialPost & { platform: string })[] = [], collabs: (SocialPost & { platform: string; query: string })[] = []
  for (const r of rows) { const p = readPosts(r.findings); if (p._tag !== "Some") continue
    for (const post of p.value.posts) {
      const author = post.author ? handleOf(post.author) : p.value.account
      if (author && own.has(author)) { if (!owned.some(x => x.id === post.id)) owned.push({ ...post, platform: p.value.platform }) }
      else if (!p.value.account && p.value.query && p.value.query.toLowerCase().includes(name) && !collabs.some(x => x.id === post.id)) collabs.push({ ...post, platform: p.value.platform, query: p.value.query })
    } }
  const live = (ad: LibraryAd, w: { start: string; end: string }) => ad.start !== null && ad.start.slice(0, 10) <= w.end && (ad.end ?? today.toISOString()).slice(0, 10) >= w.start
  const daysLive = (ad: LibraryAd, w: { start: string; end: string }) => { if (!live(ad, w)) return 0
    const a = Math.max(Date.parse(w.start), Date.parse(ad.start!.slice(0, 10))), b = Math.min(Date.parse(w.end), Date.parse((ad.end ?? today.toISOString()).slice(0, 10))); return Math.max(0, Math.round((b - a) / DAY) + 1) }
  const future = (w: { start: string }) => w.start > iso(today)
  const units = weeks.map(w => ({ week: w.label, start: w.start, future: future(w),
    paid: ads.filter(a => live(a, w)).length,
    collabs: collabs.filter(p => inRange(p.publishedAt, [w.start, w.end])).length,
    owned: owned.filter(p => inRange(p.publishedAt, [w.start, w.end])).length,
    other: moves.filter(m => m.brand.toLowerCase() === name && ["Site and offers", "Retail and prices", "Search and PR"].includes(m.channel) && inRange(m.date, [w.start, w.end])).length,
    views: [...collabs, ...owned].filter(p => inRange(p.publishedAt, [w.start, w.end])).reduce((t, p) => t + (p.views ?? 0), 0) }))
  // Spend estimates.
  const notEstimated = new Set<string>()
  const spend = weeks.map(w => {
    const metaDays = ads.filter(a => a.network === "meta").reduce((t, a) => t + daysLive(a, w), 0)
    if (ads.some(a => a.network === "google" && live(a, w))) notEstimated.add("Google ads (the library shows no spend and no daily rate is applied)")
    let collab = zero()
    for (const p of collabs.filter(p => p.paid === true && inRange(p.publishedAt, [w.start, w.end]))) { const r = collabRate(p.authorFollowers); if (r) collab = plus(collab, r); else notEstimated.add("Paid collabs without a follower count") }
    if (collabs.some(p => p.paid !== true && inRange(p.publishedAt, [w.start, w.end]))) notEstimated.add("Gifted and affiliate posts (no public rate)")
    const ownedR = times(RATES.ownedPost, owned.filter(p => inRange(p.publishedAt, [w.start, w.end])).length)
    const pr = times(RATES.pr, moves.filter(m => m.brand.toLowerCase() === name && m.channel === "Search and PR" && /\b(event|collab|collaboration|launch party|pop-up)\b/i.test(m.title) && inRange(m.date, [w.start, w.end])).length)
    return { week: w.label, ads: times(RATES.adDay, metaDays), collabs: collab, owned: ownedR, pr }
  })
  const total = spend.reduce((t, w) => plus(plus(plus(plus(t, w.ads), w.collabs), w.owned), w.pr), zero())
  const firstUnit = units.findIndex(u => u.paid + u.collabs + u.owned + u.other > 0)
  const peakWeek = units.reduce((best, u, i) => (u.paid + u.collabs + u.owned + u.other) > (units[best]!.paid + units[best]!.collabs + units[best]!.owned + units[best]!.other) ? i : best, 0)
  // Demand: the brand's search term against its usual level in the baseline weeks.
  const term = (brand.searchTerm ?? brand.name).toLowerCase()
  const trend = rows.flatMap(r => { const t = readTrend(r.findings); if (t._tag !== "Some") return []; const k = t.value.keywords.findIndex(x => x.toLowerCase() === term); return k < 0 ? [] : t.value.weeks.map(w => ({ from: w.from, v: w.values[k] ?? null })) })
    .filter(w => w.v !== null && w.from >= s.chart[0] && w.from <= s.chart[1]).sort((a, b) => a.from.localeCompare(b.from))
  const usual = mean(trend.filter(w => inRange(w.from, s.baseline)).map(w => w.v!))
  const demand = usual && usual > 0 ? trend.map(w => ({ from: w.from, multiple: w.v! / usual })) : []
  const peakMultiple = demand.filter(w => inRange(w.from, [s.ramp[0], s.peak[1]])).reduce<number | null>((m, w) => m === null || w.multiple > m ? w.multiple : m, null)
  // Shop: a listing's units sold between two dated snapshots, own listings and dupes apart.
  const snaps = new Map<string, { product: ShopProduct; at: string }[]>()
  for (const r of rows) { const sp = readShop(r.findings); if (sp._tag !== "Some" || !sp.value.query.toLowerCase().includes(name)) continue
    for (const pr of sp.value.products) snaps.set(pr.id, [...(snaps.get(pr.id) ?? []), { product: pr, at: r.observedAt }]) }
  const listings = [...snaps].map(([id, list]) => { const sorted = list.sort((a, b) => a.at.localeCompare(b.at)), first = sorted[0]!, last = sorted.at(-1)!
    const units = sorted.length > 1 && first.product.sold !== null && last.product.sold !== null ? Math.max(0, last.product.sold - first.product.sold) : null
    return { id, dupe: dupes.has(id), product: last.product, from: first.at.slice(0, 10), to: last.at.slice(0, 10), units, revenue: units !== null && last.product.price !== null ? units * last.product.price : null } })
  const real = listings.filter(l => !l.dupe && l.units !== null), dupeUnits = listings.filter(l => l.dupe && l.units !== null).reduce((t, l) => t + l.units!, 0)
  const realUnits = real.reduce((t, l) => t + l.units!, 0), realRevenue = real.reduce((t, l) => t + (l.revenue ?? 0), 0)
  const prices = listings.filter(l => !l.dupe && l.product.price !== null).map(l => l.product.price!)
  const depth = mean(listings.filter(l => !l.dupe && l.product.price !== null && l.product.listPrice !== null && l.product.listPrice > 0).map(l => 1 - l.product.price! / l.product.listPrice!))
  const collabViews = collabs.filter(p => inRange(p.publishedAt, [s.ramp[0], s.after[1]])).reduce((t, p) => t + (p.views ?? 0), 0)
  const avgPrice = mean(prices)
  const collabSales = avgPrice === null ? null : { low: collabViews * RATES.buyRate.low * avgPrice, mid: collabViews * RATES.buyRate.mid * avgPrice, high: Math.min(collabViews * RATES.buyRate.high * avgPrice, real.length ? Math.max(realRevenue, collabViews * RATES.buyRate.low * avgPrice) : Infinity) }
  const sales: Range | null = real.length || collabSales ? plus({ low: realRevenue, mid: realRevenue, high: realRevenue }, collabSales ?? zero()) : null
  return { brand: brand.name, weeks, units, spend, total, ads, owned, collabs, notEstimated: [...notEstimated], firstUnit: firstUnit < 0 ? null : 12 - firstUnit, peakWeek: units[peakWeek]?.week ?? null,
    demand, usual, peakMultiple, listings, realUnits, realRevenue, dupeUnits, depth, collabViews, collabSales, sales, hasSnapshots: listings.some(l => l.units !== null) }
}
export type BrandSeason = ReturnType<typeof analyseBrandSeason>

type TestResult = { test: typeof TEST_NAMES[number]; grade: typeof Grade.Type; number: string; comparedWith: string; trust: string; source: "Computed" | "Reviewed" }
export const gradeTests = (now: BrandSeason, before: BrandSeason | null, readings: ReadonlyArray<typeof Reading.Type>): TestResult[] => {
  const spendMid = now.total.mid
  const computed: Partial<Record<typeof TEST_NAMES[number], Omit<TestResult, "test" | "source">>> = {}
  if (now.peakMultiple !== null) { const last = before?.peakMultiple ?? null
    computed["Demand rose"] = { grade: now.peakMultiple < 1 ? "Fail" : last === null ? (now.peakMultiple >= 1.5 ? "Pass" : "Mixed") : now.peakMultiple >= last ? "Pass" : now.peakMultiple >= last * 0.8 ? "Mixed" : "Fail",
      number: `${num(now.peakMultiple, 1)}x usual at the peak`, comparedWith: last === null ? "1x usual (last year not pulled)" : `${num(last, 1)}x last year`, trust: "Medium" } }
  if (now.collabViews > 0 && spendMid > 0) { const perDollar = now.collabViews / spendMid
    computed["Reach was cheap"] = { grade: perDollar >= 20 ? "Pass" : perDollar >= 10 ? "Mixed" : "Fail", number: `${num(perDollar, 1)} views per estimated dollar`, comparedWith: "20 views per dollar (a $50 cost per thousand views)", trust: "Low" } }
  if (now.hasSnapshots) computed["Sales rose"] = { grade: "Can't tell yet", number: `${num(now.realUnits, 0)} units between snapshots`, comparedWith: "A normal window needs its own snapshot pair", trust: "High" }
  if (now.sales && spendMid > 0) { const low = now.sales.low / Math.max(1, now.total.high), high = now.sales.high / Math.max(1, now.total.low)
    computed["Spend paid back"] = { grade: low >= 1 ? "Pass" : high < 1 ? "Fail" : "Mixed", number: `${num(low, 2)}x to ${Number.isFinite(high) ? num(high, 2) : "unbounded"}x`, comparedWith: "1x (estimated sales over estimated spend)", trust: "Low" } }
  if (now.depth !== null) computed["Price held"] = { grade: now.depth <= 0.15 ? "Pass" : now.depth <= 0.3 ? "Mixed" : "Fail", number: `${num(now.depth * 100, 0)}% average discount`, comparedWith: "List price; 15% or less holds", trust: "High" }
  if (now.realUnits + now.dupeUnits > 0) { const share = now.realUnits / (now.realUnits + now.dupeUnits)
    computed["Demand was kept"] = { grade: share >= 0.8 ? "Pass" : share >= 0.5 ? "Mixed" : "Fail", number: `${num(share * 100, 0)}% of units were the brand's own`, comparedWith: "Units sold by lookalike listings", trust: "High" } }
  return TEST_NAMES.map(test => { const r = readings.find(x => x.brand.toLowerCase() === now.brand.toLowerCase() && x.test === test)
    // A reviewed reading replaces a computed one only when the computed one cannot tell.
    const c = computed[test]
    if (c && (c.grade !== "Can't tell yet" || !r)) return { test, ...c, source: "Computed" as const }
    if (r) return { test, grade: r.grade, number: r.number, comparedWith: r.comparedWith, trust: r.trust, source: "Reviewed" as const }
    return { test, grade: "Can't tell yet" as const, number: "Not pulled", comparedWith: "", trust: "", source: "Computed" as const } })
}
export const verdict = (tests: ReadonlyArray<TestResult>, tooEarly: boolean) => {
  const g = (t: string) => tests.find(x => x.test === t)?.grade
  if (tooEarly || g("Sales rose") === "Can't tell yet") return "Too early to call"
  if (g("Sales rose") === "Fail" || g("Spend paid back") === "Fail") return "Didn't work"
  if (g("Sales rose") === "Pass" && tests.filter(t => t.test !== "Sales rose" && t.grade === "Pass").length >= 3) return "Worked"
  return "Mixed"
}

// ---------------------------------------------------------------- tools

const NEEDED = ["site.profile", "site.content", "site.pricing", "site.technologies", "ads.meta_pages", "ads.meta_page_ads", "ads.google_transparency", "social.tiktok_search", "social.tiktok_account", "social.instagram_posts", "social.x_posts", "social.youtube.search", "commerce.tiktok_shop", "seo.search_trend", "ai.chatgpt_search", "search.results"]

export const startSeasonalInvestigation = (ctx: ToolContext, i: typeof SeasonalInvestigationInput.Type) => Effect.gen(function*() {
  yield* scope(ctx)
  const s = seasons(holidayOf(i), new Date())
  const subjects = i.brands.flatMap(b => [normalizeDomain(b.domain)!, b.name.toLowerCase()])
  return { summary: `${s.name} campaign analysis for ${i.brands.map(b => b.name).join(", ")}: ${s.mode === "live" ? "the season is ahead or running" : "the season is over"}, D${s.dDay >= 0 ? "+" : ""}${s.dDay}`, citations: [], data: {
    holiday: s.name, searchTerms: s.terms, country: i.country ?? "US", mode: s.mode, seasons: [s.prior, s.latest], dDay: s.dDay, verdictFinalOn: s.finalOn,
    brands: i.brands, saved: yield* recentEvidence(ctx, subjects), capabilities: yield* availability(ctx, NEEDED),
    workflow: [
      "Use exactly the brands and holiday the user named. One brand is compared with itself (this season against last); several are compared side by side. Quote prices and get approval before paid pulls; this tool spends nothing. Counts are pulled in full (page until empty, or say pulled N of M); only money is estimated.",
      "Brand map: read home, gift or holiday pages, where-to-buy and FAQ for the holiday terms, sale, early access and price match. Record official handles (pass them as handles), retail map (own site, marketplaces, big retailers) and the product line-up.",
      "Paid ads: ads.meta_pages to find each brand's page ID (pass as metaPageIds), then ads.meta_page_ads with status ALL and the chart window dates for both seasons, paging with cursor until empty; check the row count against the library estimate. ads.google_transparency by domain for the same windows. Keep whether an ad runs from a creator's page.",
      "Social media collabs: any post by someone else the brand is behind or profits from (paid partnership, gifted, affiliate or TikTok Shop, code or link, ambassador, creator post run as an ad). social.tiktok_search over the last three months for the brand plus each holiday term, plus 'tiktok shop', 'deal', 'code', 'gifted', 'haul' and each product name; 10 or more searches per brand, second page on the main ones. Searches must include the brand name so the report can assign them. Say how many searches ran; no platform lists every collab.",
      "Owned social: social.tiktok_account, social.instagram_posts, social.x_posts for each official handle, back to the start of the chart window for both seasons where the pages reach. Owned posts give the offer calendar and products.",
      "Site, offers, retail and prices: what the holiday pages and offers say now, who discounts first, 5-10 hero products and their prices at each seller (search.results for shopping). Past prices cannot be rebuilt; in a finished season use dated ads and posts that quote prices.",
      "Demand: seo.search_trend with the brand's search term (a term that means the brand) for each season's chart window, one call per season, up to five brands per call. Pass the term as searchTerm. The report expresses each week against the brand's usual level in the baseline weeks; seasons are separate scales, so compare shape and timing.",
      "AI answers: 3-5 holiday buyer questions through ai.chatgpt_search; is the brand named.",
      "Sales: commerce.tiktok_shop for the brand, hero product full and short names, and the category; run 4-5 searches, combine and say it is a sample. Sold counts are lifetime: units in the season need two dated snapshots of the same listings. In a live season, propose a daily snapshot schedule from today to the final date and get approval before scheduling. Mark lookalike listings (the product does not carry the brand or model) as dupeListingIds; real rival brands are other brands, not dupes.",
      "Record every dated move (site, retail, PR, launches, offers) with brand, channel and evidence. For tests the evidence cannot compute (for example sales against a normal window, or a public company's holiday-quarter share), add a reviewed reading with its number, comparison, trust and evidence.",
      "Findings: what the content says (models pushed, hooks, offer in the copy, formats), how the top collab posts were made (hook, format, length, call to action, views against followers), offer and pricing, other moves, what worked and what did not (each tied to a test), and things to skip.",
      "Plays: 3-6 drawn from what passed, each with when to start (weeks before day 0), effort and the number to watch. Give a ready prompt only when its first step is pulling data.",
      "Build with build_seasonal_report using explicit observationIds. It saves a REPORT artifact; nothing is published or sent.",
    ],
    rates: [RATES.adDay.basis, RATES.ownedPost.basis, RATES.pr.basis, "Paid collab post by followers: under 10k $150 ($50 to $300), 10k-100k $750 ($250 to $1,500), 100k-500k $3,000 ($1,500 to $5,000), 500k-1M $8,000 ($5,000 to $12,000), 1M+ $20,000 ($10,000 to $50,000)", RATES.buyRate.basis],
    boundaries: "Public evidence only: no accounts, forms, sign-ups, purchases or contact. Never call success from marketing volume alone; a verdict needs a result number.",
  } } satisfies AgentToolResult
})

const COLORS = { paid: "#d9822b", collabs: "#8a5cc2", owned: "#2a9d8f", other: "#8d948e" }
export const renderSeasonalReport = (i: typeof SeasonalReportInput.Type, s: ReturnType<typeof seasons>, results: ReadonlyArray<{ brand: Brand; now: BrandSeason; before: BrandSeason; tests: TestResult[]; verdict: string }>, date: string, evidence: ReadonlyArray<Observation>) => {
  const findings = i.findings ?? []
  const cites = (ids: ReadonlyArray<string>) => `<span class="muted">${ids.map(id => esc(id.slice(0, 8))).join(", ")}</span>`
  const rows = (name: typeof SECTIONS[number], brand?: string) => table(["Finding", "", "Evidence"], findings.filter(f => f.section === name && (!brand || !f.brand || f.brand.toLowerCase() === brand.toLowerCase())).map(f => [esc(f.finding), pill(f.label), cites(f.evidenceIds)]), "Not recorded")
  const range = (r: Range) => r.mid ? `${money(r.mid)} <span class="muted">(${money(r.low)} to ${money(r.high)})</span>` : "None estimated"
  const brandSection = ({ brand, now, before, tests, verdict: v }: typeof results[number]) => {
    const season = (b: BrandSeason, s0: Season) => `<h3>${esc(s0.label)}</h3>${stackedColumns({ label: `${brand.name} campaign units per week`, yLabel: "Campaign units live per week (count)", xs: b.units.map(u => u.week),
      series: [{ name: "Paid ads", color: COLORS.paid, values: b.units.map(u => u.paid) }, { name: "Social media collabs", color: COLORS.collabs, values: b.units.map(u => u.collabs) }, { name: "Owned social", color: COLORS.owned, values: b.units.map(u => u.owned) }, { name: "Site, retail and PR", color: COLORS.other, values: b.units.map(u => u.other) }],
      marks: [{ x: "D0", text: "Day 0" }] })}${stackedColumns({ label: `${brand.name} estimated spend per week`, yLabel: "Estimated spend per week (US$, mid estimate)", xs: b.spend.map(w => w.week),
      series: [{ name: "Meta ads", color: COLORS.paid, values: b.spend.map(w => w.ads.mid) }, { name: "Paid collabs", color: COLORS.collabs, values: b.spend.map(w => w.collabs.mid) }, { name: "Owned posts", color: COLORS.owned, values: b.spend.map(w => w.owned.mid) }, { name: "PR and events", color: COLORS.other, values: b.spend.map(w => w.pr.mid) }] })}
${b.demand.length ? lineChart({ label: `${brand.name} search interest against usual`, yLabel: "Search interest against usual (1 = usual)", points: b.demand.map(d => ({ x: d.from.slice(5), y: d.multiple })), baseline: 1 }) : "<p>Search interest not pulled for this season.</p>"}
<details><summary>Show the week-by-week table</summary>${table(["Week", "Starts", "Paid ads live", "Collab posts", "Owned posts", "Other moves", "Views", "Estimated spend"], b.units.map((u, k) => [esc(u.week), esc(u.start), u.future ? "Not out yet" : num(u.paid, 0), u.future ? "Not out yet" : num(u.collabs, 0), u.future ? "Not out yet" : num(u.owned, 0), num(u.other, 0), num(u.views, 0), range(plus(plus(plus(b.spend[k]!.ads, b.spend[k]!.collabs), b.spend[k]!.owned), b.spend[k]!.pr))]))}</details>`
    const topCollabs = [...now.collabs].sort((a, b) => (b.views ?? 0) - (a.views ?? 0)).slice(0, 8)
    return `<section id="${esc(brand.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"))}"><h2>${esc(brand.name)}: what it ran, when, and what it cost <span class="pill seen">${esc(v)}</span></h2>
<div class="kpis"><div><strong>${now.firstUnit === null ? "Not seen" : `${now.firstUnit} weeks before`}</strong>Prep started</div><div><strong>${esc(now.peakWeek)}</strong>Biggest push</div><div><strong>${money(now.total.mid)}</strong>Estimated spend (${money(now.total.low)} to ${money(now.total.high)})</div><div><strong>${now.peakMultiple === null ? "Not pulled" : `${num(now.peakMultiple, 1)}x`}</strong>Peak search against usual</div></div>
${season(now, s.latest)}${season(before, s.prior)}
<h3>Each channel</h3>${table(["Channel", "Units in the chart window", "First seen", "Estimated budget"], [
  ["Paid ads", num(now.ads.length, 0), esc(now.ads.map(a => a.start).filter(Boolean).sort()[0]?.slice(0, 10), "Not seen"), range(now.spend.reduce((t, w) => plus(t, w.ads), zero()))],
  ["Social media collabs", num(now.collabs.length, 0), esc(now.collabs.map(p => p.publishedAt).filter(Boolean).sort()[0]?.slice(0, 10), "Not seen"), range(now.spend.reduce((t, w) => plus(t, w.collabs), zero()))],
  ["Owned social", num(now.owned.length, 0), esc(now.owned.map(p => p.publishedAt).filter(Boolean).sort()[0]?.slice(0, 10), "Not seen"), range(now.spend.reduce((t, w) => plus(t, w.owned), zero()))]])}
${now.notEstimated.length ? `<p>Not estimated: ${now.notEstimated.map(n => esc(n)).join("; ")}.</p>` : ""}
<h3>Top collab posts</h3><div class="grid">${topCollabs.map(p => `<div class="card">${thumb(p.image, p.url, p.text ?? "")}<p>${link(p.url, `@${p.author ?? "creator"}`)}</p><p class="muted">${esc(num(p.views, 0))} views, ${esc(num(p.authorFollowers, 0))} followers, ${p.paid ? "paid" : "not marked paid"}</p></div>`).join("") || "<p>No collab posts in the selected searches.</p>"}</div>
<h3>What the content says</h3>${rows("What the content says", brand.name)}<h3>How the top posts were made</h3>${rows("How the top posts were made", brand.name)}<h3>Offer and pricing</h3>${rows("Offer and pricing", brand.name)}
${table(["Listing", "Price", "List price", "Discount", "Sold between snapshots", "Snapshots"], now.listings.slice(0, 40).map(l => [`${l.dupe ? "<strong>Lookalike</strong> " : ""}${link(l.product.url, l.product.title ?? l.id)}`, num(l.product.price, 2), num(l.product.listPrice, 2), l.product.price !== null && l.product.listPrice ? `${num((1 - l.product.price / l.product.listPrice) * 100, 0)}%` : "List price", l.units === null ? "Needs a second snapshot" : num(l.units, 0), `${esc(l.from)} to ${esc(l.to)}`]), "No shop listings pulled")}
<h3>Other moves</h3>${table(["Date", "Channel", "Move", ""], i.moves.filter(m => m.brand.toLowerCase() === brand.name.toLowerCase()).sort((a, b) => a.date.localeCompare(b.date)).map(m => [esc(m.date), esc(m.channel), esc(m.title), pill(m.label)]), "No dated moves recorded")}
<h3>Sales: real numbers and estimates</h3>${table(["Source", "Low", "Mid", "High", "Trust"], [
  ["TikTok Shop, brand listings (units x price between snapshots)", money(now.realRevenue || null), money(now.realRevenue || null), money(now.realRevenue || null), "High"],
  ["TikTok Shop, lookalike listings (units, not the brand's revenue)", num(now.dupeUnits, 0), "", "", "High"],
  ["Collab viewers who buy (a ceiling)", money(now.collabSales?.low), money(now.collabSales?.mid), money(now.collabSales?.high), "Low"]])}
<h3>Did it work</h3>${table(["Test", "Number", "Compared with", "Grade", "Trust", "Source"], tests.map(t => [esc(t.test), esc(t.number), esc(t.comparedWith, ""), `<strong>${esc(t.grade)}</strong>`, esc(t.trust, ""), esc(t.source)]))}
<p><strong>${esc(v)}.</strong> ${v === "Too early to call" ? `The verdict is final on ${esc(s.finalOn)}, or once a second sales snapshot exists.` : ""}</p><h3>What worked</h3>${rows("What worked", brand.name)}<h3>What did not</h3>${rows("What did not", brand.name)}</section>`
  }
  const plays = i.plays.map((p, n) => `<div class="card" style="margin:12px 0"><h3>${n + 1}. ${esc(p.title)} ${pill(p.label)}</h3><p class="muted">Start ${p.startWeeksBefore} weeks before day 0, ${esc(p.effort)}, watch: ${esc(p.watch)}</p><p>Evidence: ${cites(p.evidenceIds)}</p>${p.prompt ? prompt(p.prompt) : ""}</div>`).join("") || "<p>No plays recorded.</p>"
  const body = `${results.map(brandSection).join("")}<section id="plays"><h2>Plays to use</h2>${plays}<h2>Things to skip</h2>${rows("Things to skip")}</section>
<section id="method"><h2>Method</h2><p>Seen means a collected result shows it; Inferred means reasoned from what was seen. Counts are as pulled, never scaled; a week not pulled is never shown as zero. Money is estimated at these rates: ${[RATES.adDay.basis, RATES.ownedPost.basis, RATES.pr.basis, RATES.buyRate.basis].map(r => esc(r)).join("; ")}; paid collab posts by follower tier. Seasons: ${esc(s.prior.label)} and ${esc(s.latest.label)}, day 0 on ${esc(s.prior.day0)} and ${esc(s.latest.day0)}. Search interest is compared within a season, not across.</p>
${table(["Evidence", "Source", "Subject", "Collected"], evidence.map(r => [esc(r.id.slice(0, 8)), esc(r.operation), esc(r.subject), esc(r.observedAt.slice(0, 10))]))}<p class="foot">Read-only research saved ${esc(date)}. Nothing was published or sent.</p></section>`
  return page({ title: `${s.name} campaign analysis`, eyebrow: `${s.name} ${s.latest.year}, ${i.country ?? "US"}, D${s.dDay >= 0 ? "+" : ""}${s.dDay}, ${date}`, heading: `${s.name} ${s.latest.year} marketing: ${i.brands.map(b => b.name).join(", ")}`,
    kpis: results.map(r => [r.verdict, `${r.brand.name}: ${money(r.now.total.mid)} estimated spend`] as const).slice(0, 4),
    nav: [...results.map(r => [r.brand.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), r.brand.name] as const), ["plays", "Plays"], ["method", "Method"]], body, branding: i.branding })
}

export const buildSeasonalReport = (ctx: ToolContext, i: typeof SeasonalReportInput.Type) => Effect.gen(function*() {
  yield* scope(ctx)
  const ids = new Set(i.observationIds), names = new Set(i.brands.map(b => b.name.toLowerCase()))
  if ([...i.moves, ...i.plays, ...(i.findings ?? []), ...(i.readings ?? [])].some(x => x.evidenceIds.some(id => !ids.has(id)))) return { summary: "Every move, reading, play and finding must cite selected evidence", citations: [], data: { status: "INVALID_EVIDENCE" } } satisfies AgentToolResult
  if ([...i.moves, ...(i.readings ?? [])].some(x => !names.has(x.brand.toLowerCase()))) return { summary: "Moves and readings must name one of the selected brands", citations: [], data: { status: "INVALID_INPUT" } } satisfies AgentToolResult
  const rows = yield* loadObservations(ctx, i.observationIds)
  const today = new Date(), s = seasons(holidayOf(i), today)
  const results = i.brands.map(brand => { const now = analyseBrandSeason(rows, brand, s.latest, i.moves, today), before = analyseBrandSeason(rows, brand, s.prior, i.moves, today)
    const tests = gradeTests(now, before, i.readings ?? []); return { brand, now, before, tests, verdict: verdict(tests, s.tooEarly) } })
  const date = rows.map(r => r.observedAt).sort().at(-1)!.slice(0, 10)
  const content = renderSeasonalReport(i, s, results, date, rows)
  if (content.length > ARTIFACT_MAX_CHARS) return { summary: "Report exceeds the artifact size limit; select fewer observations", citations: [], data: { status: "TOO_LARGE", maxChars: ARTIFACT_MAX_CHARS } } satisfies AgentToolResult
  const saved = yield* createArtifact(ctx, { kind: "REPORT", format: "HTML", title: `${s.name} ${s.latest.year}: ${i.brands.map(b => b.name).join(", ")}`, content }, "ASSISTANT")
  return { summary: `Saved the ${s.name} campaign analysis for ${i.brands.map(b => b.name).join(", ")}`, citations: [], artifacts: [saved.artifact], data: { artifact: saved.artifact, saved: saved.saved, mode: s.mode, verdictFinalOn: s.finalOn,
    brands: results.map(r => ({ brand: r.brand.name, verdict: r.verdict, estimatedSpend: r.now.total, tests: r.tests.map(t => ({ test: t.test, grade: t.grade, number: t.number })) })),
    limitations: "Spend and sales by channel are estimates with ranges. Counts cover what was pulled. That a move caused a result is always inferred." } } satisfies AgentToolResult
})

export const seasonalDeclarations: ReadonlyArray<ToolDeclaration> = [
  { name: "investigate_seasonal_campaign", description: "Start an analysis of one to five brands' holiday or seasonal marketing. holiday is black_friday, christmas, singles_day, valentines, mothers_day_us or halloween, or a custom season's name with day0 and peakEnd (YYYY-MM-DD): computes day 0, the comparison seasons and their windows, and returns the collection plan per channel, estimate rates, available sources and saved evidence. Use only brands and holidays the user named. Read-only; spends nothing. Finish with build_seasonal_report.", parametersJsonSchema: JSONSchema.make(SeasonalInvestigationInput) },
  { name: "build_seasonal_report", description: "Compute a seasonal campaign from saved evidence and save a finished HTML REPORT artifact per brand: campaign units and estimated spend per week by channel for both seasons, search interest against usual, top collab posts, offers and discount depth, units sold between shop snapshots, estimated sales by channel, six tests and a verdict (worked, mixed, didn't work, too early to call), plays and things to skip. Requires explicit saved observation IDs; every move, reading, play and finding must cite them. No provider calls, publication or outreach.", parametersJsonSchema: JSONSchema.make(SeasonalReportInput) },
]
