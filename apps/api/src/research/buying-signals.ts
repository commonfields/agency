// Buying signals: public facts that make a conversation timely. plan_buying_signals
// lays out what to collect for the business's buyer; build_signal_list reads the
// collected observations, keeps people and companies that fit, drops the noise,
// rolls people up by company, scores each account on fit, freshness and the
// number of independent signals, and remembers what it has shown so a later run
// reports only what is new. Nothing here contacts anyone.
import { SqlClient } from "@effect/sql"
import { Effect, JSONSchema, Schema } from "effect"
import type { ToolContext, ToolDeclaration } from "../agent-registry.js"
import type { AgentToolResult } from "../agent-tools.js"
import { ARTIFACT_MAX_CHARS, createArtifact } from "../artifacts.js"
import { obj, arr, num, txt } from "./endpoints/defs-public.js"
import { SignalItems, type SignalItem } from "./endpoints/defs-signals.js"
import { availability, loadObservations, recentEvidence, scope, type Observation } from "./growth-analysis.js"
import { Domain, normalizeDomain } from "./inputs.js"
import { esc, link, num as fmt, page, ReportBranding, table } from "./report-kit.js"

const DAY = 864e5
const Words = (max: number) => Schema.Array(Schema.String.pipe(Schema.minLength(2), Schema.maxLength(80))).pipe(Schema.maxItems(max))
export const SignalPlanInput = Schema.Struct({ offer: Schema.String.pipe(Schema.minLength(5), Schema.maxLength(300)), buyer: Schema.String.pipe(Schema.minLength(3), Schema.maxLength(200)), competitors: Schema.optional(Words(5)) })
export const SignalListInput = Schema.Struct({
  listName: Schema.String.pipe(Schema.minLength(2), Schema.maxLength(80)),
  observationIds: Schema.Array(Schema.UUID).pipe(Schema.minItems(1), Schema.maxItems(150)),
  buyerTitles: Words(15).pipe(Schema.minItems(1)),
  excludeTitles: Schema.optional(Words(15)),
  competitors: Schema.optional(Words(10)),
  painWords: Schema.optional(Words(15)),
  hiringRoles: Schema.optional(Words(15)),
  accounts: Schema.optional(Schema.Array(Domain).pipe(Schema.maxItems(500))),
  windows: Schema.optional(Schema.Struct({ postsDays: Schema.optional(Schema.Int.pipe(Schema.between(1, 60))), hiringDays: Schema.optional(Schema.Int.pipe(Schema.between(7, 120))), fundingDays: Schema.optional(Schema.Int.pipe(Schema.between(14, 365))) })),
  branding: Schema.optional(ReportBranding),
})
export type SignalListInput = typeof SignalListInput.Type

export type SignalType = "Asked or complained" | "Commented" | "Reacted" | "Hiring" | "Funding" | "Uses a tool you watch" | "Team growing"
export interface Signal { readonly type: SignalType; readonly at: string | null; readonly collected: string; readonly person: { name: string | null; headline: string | null; url: string | null } | null
  readonly company: string | null; readonly domain: string | null; readonly text: string | null; readonly url: string | null; readonly evidence: string; readonly fit: 1 | 0.5; readonly key: string }
export interface Dropped { readonly reason: string; readonly count: number }

const VENDOR = /\b(we help|dm me|book a (call|demo)|link in (bio|comments?)|we('| a)re hiring|check out our|sign up (now|today)|free trial|use code|our (agency|platform|tool) (helps|can))\b/i
const GENERIC = /^\W*(great|nice|love|thanks|thank you|congrat\w*|agreed|well said|so true|this|100%|amazing|insightful|spot on)\b[^?]{0,60}$/i
const PAIN = /\b(struggl\w*|frustrat\w*|hate|tired of|annoy\w*|any (tools?|recommendations?|suggestions?)|looking for|recommend\w*|alternatives? (to|for)|switch\w* (from|to|away)|replac\w*|anyone (use|using|know|tried)|how do (you|i|we)|need help|pain\w*|broken|too expensive|can'?t find|moving off|fed up)\b/i
const DEFAULT_EXCLUDE = /\b(recruit\w*|talent acquisition|headhunt\w*|student|intern|open to work|seeking (new )?opportunit\w*)\b/i
const STAFFING = /\b(staffing|recruit\w*|talent|employment agency|headhunt\w*)\b/i
const companyFromHeadline = (h: string | null) => { if (!h) return null
  const m = /(?:\bat\b|@)\s+([A-Z0-9][\w&.'’-]*(?:\s+[A-Z0-9][\w&.'’-]*){0,4})/.exec(h)
  return m ? m[1]!.replace(/[.,]+$/, "").trim() : null }
const has = (text: string | null, words: ReadonlyArray<string>) => !!text && words.some(w => text.toLowerCase().includes(w.toLowerCase()))
const age = (s: Signal) => s.at ? Math.max(0, (Date.parse(s.collected) - Date.parse(s.at)) / DAY) : null
const readItems = Schema.decodeUnknownOption(SignalItems)

/** Every signal in the selected evidence that passes qualification, and what was dropped and why. */
export const extractSignals = (rows: ReadonlyArray<Observation>, i: SignalListInput) => {
  const w = { posts: i.windows?.postsDays ?? 7, hiring: i.windows?.hiringDays ?? 30, funding: i.windows?.fundingDays ?? 90 }
  const competitors = i.competitors ?? [], pains = i.painWords ?? [], excluded = i.excludeTitles ?? []
  const accounts = i.accounts ? new Set(i.accounts.map(d => normalizeDomain(d)!)) : null
  const out: Signal[] = [], dropped = new Map<string, number>()
  const drop = (reason: string) => dropped.set(reason, (dropped.get(reason) ?? 0) + 1)
  const seenPeople = new Set<string>()
  // People: posts, comments and reactions.
  for (const r of rows) { const p = readItems(r.findings); if (p._tag !== "Some") continue
    for (const item of p.value.items as ReadonlyArray<SignalItem>) {
      const who = item.person, headline = who.headline
      const type: SignalType = item.kind === "post" ? "Asked or complained" : item.kind === "comment" ? "Commented" : "Reacted"
      if (item.text && VENDOR.test(item.text)) { drop("Selling to the same buyers"); continue }
      if (item.kind === "comment" && item.text && GENERIC.test(item.text)) { drop("Generic comment"); continue }
      if (item.kind === "post" && !(PAIN.test(item.text ?? "") || has(item.text, pains) || has(item.text, competitors))) { drop("Post is not about the problem or a competitor"); continue }
      if (headline && (DEFAULT_EXCLUDE.test(headline) || has(headline, excluded))) { drop("Excluded title"); continue }
      const fits = has(headline, i.buyerTitles)
      if (headline && !fits) { drop("Title does not fit the buyer"); continue }
      if (!headline && item.kind === "reaction") { drop("Reaction with no title to qualify"); continue }
      const signal: Signal = { type, at: item.at, collected: r.observedAt, person: who, company: companyFromHeadline(headline), domain: null, text: item.text, url: item.url ?? p.value.post, evidence: r.id, fit: fits ? 1 : 0.5,
        key: `${type}|${who.url ?? who.name ?? item.id}|${item.url ?? p.value.post ?? item.id}` }
      const a = age(signal)
      if (a !== null && a > w.posts) { drop(`Older than ${w.posts} days`); continue }
      const personKey = `${type}|${who.url ?? who.name}`
      if (seenPeople.has(personKey)) continue
      seenPeople.add(personKey); out.push(signal)
    } }
  // Companies: map provider organization IDs to domains, then hiring, funding, tools and headcount.
  const orgDomain = new Map<string, { domain: string; name: string | null }>()
  const orgs = rows.flatMap(r => r.operation === "gtm.company" ? [{ r, o: obj(obj(r.findings)["organization"]) }] : r.operation === "gtm.accounts" ? arr(obj(r.findings)["items"]).map(x => ({ r, o: obj(x) })) : [])
  for (const { o } of orgs) { const id = txt(o["id"], 40), domain = normalizeDomain(txt(o["primary_domain"], 253) ?? "") ; if (id && domain) orgDomain.set(id, { domain, name: txt(o["name"], 120) }) }
  const fitAccount = (domain: string | null) => !accounts || (domain !== null && accounts.has(domain))
  const account = (type: SignalType, domain: string, name: string | null, at: string | null, text: string, url: string | null, r: Observation, id: string) => {
    if (!fitAccount(domain)) { drop("Company not on the account list"); return }
    if (name && STAFFING.test(name)) { drop("Staffing firm"); return }
    out.push({ type, at, collected: r.observedAt, person: null, company: name, domain, text, url, evidence: r.id, fit: 1, key: `${type}|${domain}|${id}` })
  }
  const recent = (at: string | null, collected: string, days: number) => at !== null && (Date.parse(collected) - Date.parse(at)) / DAY <= days
  for (const r of rows) {
    if (r.operation === "company.jobs") { const roles = arr(obj(r.findings)["roles"]).map(obj)
      const hits = roles.filter(x => (!i.hiringRoles?.length || has(txt(x["title"], 200), i.hiringRoles)) && recent(txt(x["posted"], 30), r.observedAt, w.hiring))
      if (hits.length) account("Hiring", r.subject, null, hits.map(x => txt(x["posted"], 30)!).sort().at(-1)!, `${hits.length} matching role${hits.length > 1 ? "s" : ""}: ${hits.slice(0, 3).map(x => txt(x["title"], 120)).join(", ")}`, txt(hits[0]!["url"], 2000), r, hits.map(x => txt(x["title"], 80)).join("+"))
      else if (roles.length) drop("No matching role in the hiring window") }
    if (r.operation === "gtm.hiring") { const org = orgDomain.get(r.subject); const posts = arr(obj(r.findings)["items"]).map(obj)
      const hits = posts.filter(x => (!i.hiringRoles?.length || has(txt(x["title"], 200), i.hiringRoles)) && recent(txt(x["posted_at"], 40) ?? txt(x["last_seen_at"], 40), r.observedAt, w.hiring))
      if (!org) { if (posts.length) drop("Hiring for a company with no known domain"); continue }
      if (hits.length) account("Hiring", org.domain, org.name, hits.map(x => txt(x["posted_at"], 40) ?? txt(x["last_seen_at"], 40)!).sort().at(-1)!, `${hits.length} matching role${hits.length > 1 ? "s" : ""}: ${hits.slice(0, 3).map(x => txt(x["title"], 120)).join(", ")}`, null, r, hits.map(x => txt(x["id"], 40) ?? txt(x["title"], 80)).join("+"))
      else if (posts.length) drop("No matching role in the hiring window") }
  }
  for (const { r, o } of orgs) { const domain = normalizeDomain(txt(o["primary_domain"], 253) ?? ""); if (!domain) continue
    const name = txt(o["name"], 120)
    const rounds = arr(o["funding_events"]).map(obj).filter(f => recent(txt(f["date"], 40), r.observedAt, w.funding))
    const latest = rounds.sort((a, b) => String(b["date"]).localeCompare(String(a["date"])))[0]
    if (latest) account("Funding", domain, name, txt(latest["date"], 40), `Raised ${txt(latest["type"], 60) ?? "a round"}${num(latest["amount"]) ? ` of ${fmt(num(latest["amount"]), 0)} ${txt(latest["currency"], 8) ?? ""}`.trimEnd() : ""}`, txt(latest["news_url"], 2000), r, txt(latest["date"], 40)!)
    const tools = arr(o["current_technologies"]).map(t => txt(obj(t)["name"], 80) ?? txt(t, 80)).filter((t): t is string => !!t && competitors.some(c => t.toLowerCase().includes(c.toLowerCase())))
    if (tools.length) account("Uses a tool you watch", domain, name, null, `Uses ${tools.slice(0, 3).join(", ")}`, null, r, tools.join("+"))
    const growth = num(o["organization_headcount_six_month_growth"])
    if (growth !== null && growth >= 0.1) account("Team growing", domain, name, null, `Headcount up ${fmt(growth * 100, 0)}% in six months`, null, r, `${Math.round(growth * 100)}`)
  }
  return { signals: out, dropped: [...dropped].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count) satisfies Dropped[], windows: w }
}

export interface Account { readonly key: string; readonly name: string; readonly domain: string | null; readonly signals: Signal[]; readonly score: number; readonly why: string; readonly types: number
  readonly contacts: { name: string; title: string | null }[]; readonly emails: { email: string; status: string | null }[]; readonly isNew: boolean }
const windowOf = (t: SignalType, w: { posts: number; hiring: number; funding: number }) => t === "Hiring" ? w.hiring : t === "Funding" ? w.funding : w.posts

/** Rolls signals up by company (people without one stay on their own), adds contacts found, and scores. */
export const rankAccounts = (rows: ReadonlyArray<Observation>, signals: ReadonlyArray<Signal>, w: { posts: number; hiring: number; funding: number }, fresh: ReadonlySet<string>) => {
  const groups = new Map<string, Signal[]>()
  const nameToDomain = new Map(signals.filter(s => s.domain && s.company).map(s => [s.company!.toLowerCase(), s.domain!]))
  for (const s of signals) { const k = s.domain ?? (s.company ? nameToDomain.get(s.company.toLowerCase()) ?? `name:${s.company.toLowerCase()}` : `person:${s.person?.url ?? s.person?.name ?? s.key}`); groups.set(k, [...(groups.get(k) ?? []), s]) }
  const people = new Map<string, { name: string; title: string | null }[]>(), emails = new Map<string, { email: string; status: string | null }[]>()
  const statuses = new Map(rows.filter(r => r.operation === "gtm.verify_email").map(r => [txt(obj(r.findings)["email"], 254)?.toLowerCase() ?? "", txt(obj(r.findings)["assessment"], 40)]))
  for (const r of rows) {
    if (r.operation === "gtm.decision_makers") people.set(r.subject, [...(people.get(r.subject) ?? []), ...arr(obj(r.findings)["items"]).map(obj).flatMap(p => { const n = [txt(p["first_name"], 60), txt(p["last_name"], 60) ?? txt(p["last_name_obfuscated"], 60)].filter(Boolean).join(" ") || txt(p["name"], 120)
      return n ? [{ name: n, title: txt(p["title"], 160) }] : [] })])
    if (r.operation === "gtm.work_email") { const e = txt(obj(r.findings)["email"], 254); if (e) emails.set(r.subject, [...(emails.get(r.subject) ?? []), { email: e, status: statuses.get(e.toLowerCase()) ?? null }]) }
  }
  return [...groups].map(([key, list]): Account => {
    const domain = key.startsWith("name:") || key.startsWith("person:") ? null : key
    const types = new Set(list.map(s => s.type)).size
    const timing = Math.max(...list.map(s => { const a = age(s); return a === null ? 0.5 : Math.max(0, 1 - a / windowOf(s.type, w)) }))
    const fit = Math.max(...list.map(s => s.fit))
    const freshest = [...list].sort((a, b) => (age(a) ?? 999) - (age(b) ?? 999))[0]!
    const a = age(freshest)
    const who = freshest.person?.name ? `${freshest.person.name}${freshest.person.headline ? ` (${freshest.person.headline.slice(0, 80)})` : ""}: ` : ""
    return { key, name: list.find(s => s.company)?.company ?? domain ?? freshest.person?.name ?? "Unknown", domain, signals: list, types,
      score: Math.round(100 * (0.35 * fit + 0.35 * timing + 0.3 * Math.min(types, 3) / 3)),
      why: `${who}${freshest.type.toLowerCase()}${a === null ? "" : a < 1 ? " today" : ` ${Math.round(a)} day${Math.round(a) === 1 ? "" : "s"} ago`}${freshest.text ? `, "${freshest.text.replace(/\s+/g, " ").slice(0, 140)}"` : ""}`,
      contacts: domain ? (people.get(domain) ?? []).slice(0, 5) : [], emails: domain ? (emails.get(domain) ?? []).slice(0, 5) : [], isNew: list.some(s => fresh.has(s.key)) }
  }).sort((a, b) => b.score - a.score || b.types - a.types)
}

/** Records every key; returns the ones never shown before, and whether this is the list's first run. */
const remember = (ctx: ToolContext, listName: string, keys: ReadonlyArray<string>) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const before = Number((yield* sql`SELECT count(*)::int AS n FROM buying_signal_keys WHERE business_id = ${ctx.businessId} AND list_name = ${listName}`)[0]?.["n"] ?? 0)
  const fresh = new Set<string>()
  for (let k = 0; k < keys.length; k += 200) {
    const chunk = [...new Set(keys.slice(k, k + 200))]
    const inserted = yield* sql`INSERT INTO buying_signal_keys ${sql.insert(chunk.map(key => ({ account_id: ctx.accountId, business_id: ctx.businessId, list_name: listName, key })))}
      ON CONFLICT (business_id, list_name, key) DO UPDATE SET last_seen_at = now() RETURNING key, (xmax = 0) AS inserted`
    for (const r of inserted) if (r["inserted"] === true) fresh.add(String(r["key"]))
  }
  return { fresh, baseline: before === 0 }
})

export const renderSignalList = (i: SignalListInput, accounts: ReadonlyArray<Account>, extracted: ReturnType<typeof extractSignals>, baseline: boolean, engaged: number, date: string) => {
  const emails = accounts.reduce((s, a) => s + a.emails.length, 0), fresh = accounts.filter(a => a.isNew).length
  const rows = accounts.slice(0, 200).map((a, n) => [String(n + 1), `${a.domain ? link(`https://${a.domain}`, a.name) : esc(a.name)}${a.isNew && !baseline ? ' <span class="pill seen">New</span>' : ""}`, `<strong>${a.score}</strong>`, esc(a.why),
    a.signals.slice(0, 6).map(s => `${esc(s.type)}${s.url ? ` ${link(s.url, "source")}` : ""}${s.person?.url ? ` ${link(s.person.url, "profile")}` : ""}`).join("<br>"),
    [...a.contacts.map(c => `${esc(c.name)}${c.title ? ` <span class="muted">${esc(c.title)}</span>` : ""}`), ...a.emails.map(e => `${esc(e.email)}${e.status ? ` <span class="muted">${esc(e.status)}</span>` : ""}`)].join("<br>") || '<span class="muted">Not looked up</span>'])
  const body = `<section id="list"><h2>Ranked accounts</h2><p>${baseline ? "First run for this list: everything below is the baseline. Later runs mark what is new." : `${fresh} of ${accounts.length} accounts have a signal not shown before.`}</p>
${table(["#", "Account", "Score", "Why now", "Signals", "Contacts found"], rows, "No account passed qualification")}
<p>Score: fit with the buyer (35), freshness against the signal's window (35), and independent signal types, up to three (30). A signal list is not a lead list until a person reviews it.</p></section>
<section id="dropped"><h2>What was left out</h2>${table(["Reason", "Signals"], extracted.dropped.map(d => [esc(d.reason), fmt(d.count, 0)]), "Nothing dropped")}</section>
<section id="method"><h2>Method</h2><p>Windows: posts and engagement ${extracted.windows.posts} days, hiring ${extracted.windows.hiring} days, funding ${extracted.windows.funding} days. Buyer titles: ${esc(i.buyerTitles.join(", "))}. People are shown as the platform shows them; titles and employers are not verified.</p>
<p>Outreach to people in the EU and UK needs a lawful basis, and suppression and unsubscribe lists come first. Nothing here was sent; contacting anyone still goes through approval.</p><p class="foot">Saved ${esc(date)}.</p></section>`
  return page({ title: `${i.listName} signals`, eyebrow: `Buying signals, ${date}`, heading: i.listName,
    kpis: [[String(accounts.length), "Accounts ranked"], [baseline ? "Baseline" : String(fresh), baseline ? "First run" : "New since last run"], [`${extracted.signals.length} of ${engaged}`, "Signals kept of those read"], [String(emails), "Work emails found"]],
    nav: [["list", "Accounts"], ["dropped", "Left out"], ["method", "Method"]], body, branding: i.branding })
}

const NEEDED = ["signals.linkedin_posts", "signals.linkedin_comments", "signals.linkedin_reactions", "signals.reddit_posts", "signals.reddit_comments", "social.tiktok_search", "company.jobs", "gtm.accounts", "gtm.company", "gtm.hiring", "gtm.decision_makers", "gtm.work_email", "gtm.verify_email", "ads.meta_pages", "search.results"]

export const planBuyingSignals = (ctx: ToolContext, i: typeof SignalPlanInput.Type) => Effect.gen(function*() {
  yield* scope(ctx)
  const sql = yield* SqlClient.SqlClient
  const lists = yield* sql`SELECT list_name, count(*)::int AS signals, max(first_seen_at) AS last_new FROM buying_signal_keys WHERE business_id = ${ctx.businessId} GROUP BY list_name ORDER BY max(last_seen_at) DESC LIMIT 20`
  return { summary: `Buying-signal plan for "${i.offer.slice(0, 60)}" sold to ${i.buyer.slice(0, 60)}`, citations: [], data: { offer: i.offer, buyer: i.buyer, competitors: i.competitors ?? [], savedLists: lists,
    saved: yield* recentEvidence(ctx, (i.competitors ?? []).map(c => c.toLowerCase())), capabilities: yield* availability(ctx, NEEDED),
    workflow: [
      "A signal is a public fact that makes a conversation timely: someone described the problem the business solves, engaged with a post about it, is hiring for it, raised money, or uses a competitor. Quote prices and get approval for paid pulls; this tool spends nothing.",
      "Agree the buyer first: 3-15 title keywords that fit (buyerTitles), titles to leave out, competitors and integrations to watch, the pain in the buyer's words, and roles whose hiring implies a need. Ask at most one question; infer the rest from the business's facts.",
      "Detect, default run: signals.linkedin_posts and signals.reddit_posts for the pain phrases and each competitor name (week window, date order). Pick the 3-5 posts with the most engagement and read who engaged: signals.linkedin_comments (stronger) and signals.linkedin_reactions; signals.reddit_comments for recommendation threads. social.tiktok_search for consumer products.",
      "Companies: gtm.accounts to build a list that fits, gtm.company for funding, tech stack and headcount growth, gtm.hiring or company.jobs for roles posted in the last 30 days. A domain list from the user can be passed as accounts to keep only those companies.",
      "Qualify with build_signal_list using a listName (the same name each run). It drops vendors and recruiters selling to the same crowd, generic comments, posts not about the problem, titles that do not fit and anything outside the windows (posts 7 days, hiring 30, funding 90). Most runs drop more than half; say so.",
      "Contact only accounts that survived, top first: gtm.decision_makers for the buyer titles at the account's domain, then gtm.work_email and gtm.verify_email. Then build the list again with those observations so contacts appear beside the signals. State coverage plainly: people engaged, kept, accounts, emails found.",
      "Hand back the ranked list: account, the signal, why now in one line, source link, contacts found. Before the first list, say once that outreach to EU and UK people needs a lawful basis and suppression lists come first. Drafting outreach still goes through prepare_outreach_email and approval.",
      "Keep watching: running build_signal_list again with the same listName marks only new signals; the first run is the baseline. Report each run's provider cost from the quotes.",
    ],
    boundaries: "Public evidence only. No contact, connection requests or messages. A signal list is not consent and not a qualified lead until a person reviews it.",
  } } satisfies AgentToolResult
})

export const buildSignalList = (ctx: ToolContext, i: SignalListInput) => Effect.gen(function*() {
  yield* scope(ctx)
  const rows = yield* loadObservations(ctx, i.observationIds)
  const extracted = extractSignals(rows, i)
  const engaged = rows.reduce((s, r) => { const p = readItems(r.findings); return s + (p._tag === "Some" ? p.value.items.length : 0) }, 0)
  const { fresh, baseline } = yield* remember(ctx, i.listName, extracted.signals.map(s => s.key))
  const accounts = rankAccounts(rows, extracted.signals, extracted.windows, fresh)
  const date = rows.map(r => r.observedAt).sort().at(-1)!.slice(0, 10)
  const content = renderSignalList(i, accounts, extracted, baseline, engaged, date)
  if (content.length > ARTIFACT_MAX_CHARS) return { summary: "List exceeds the artifact size limit; select fewer observations", citations: [], data: { status: "TOO_LARGE", maxChars: ARTIFACT_MAX_CHARS } } satisfies AgentToolResult
  const saved = yield* createArtifact(ctx, { kind: "REPORT", format: "HTML", title: `${i.listName}: buying signals ${date}`, content }, "ASSISTANT")
  return { summary: `${accounts.length} accounts ranked from ${extracted.signals.length} signals${baseline ? " (baseline run)" : `, ${accounts.filter(a => a.isNew).length} with new signals`}`, citations: [], artifacts: [saved.artifact],
    data: { artifact: saved.artifact, saved: saved.saved, baseline, coverage: { read: engaged, kept: extracted.signals.length, accounts: accounts.length, emailsFound: accounts.reduce((s, a) => s + a.emails.length, 0) }, dropped: extracted.dropped,
      accounts: accounts.slice(0, 40).map(a => ({ name: a.name, domain: a.domain, score: a.score, why: a.why, isNew: a.isNew, signals: a.signals.map(s => ({ type: s.type, at: s.at, url: s.url, person: s.person?.name ?? null, evidence: s.evidence })), contacts: a.contacts, emails: a.emails })),
      limitations: "People and titles are as the platforms show them. A signal makes a conversation timely; it is not consent or proof of intent to buy." } } satisfies AgentToolResult
})

export const signalDeclarations: ReadonlyArray<ToolDeclaration> = [
  { name: "plan_buying_signals", description: "Plan a buying-signal search for this business: who is describing the problem it solves, engaging with posts about it, hiring for it, raising money or using a competitor. Returns the collection plan, connected sources and saved signal lists. Read-only; spends nothing. Finish with build_signal_list.", parametersJsonSchema: JSONSchema.make(SignalPlanInput) },
  { name: "build_signal_list", description: "Qualify and rank buying signals from saved observations into a named list and save it as an HTML REPORT: drops vendors, recruiters, generic comments, off-topic posts, titles that do not fit and stale signals; rolls people up by company; scores fit, freshness and independent signals; attaches decision makers and work emails already found; and marks signals not shown on earlier runs of the same list. Contacts nobody.", parametersJsonSchema: JSONSchema.make(SignalListInput) },
]
