import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import { SIGNAL_ENDPOINTS } from "./endpoints/defs-signals.js"
import { ENDPOINTS } from "./endpoints/run.js"
import { extractSignals, rankAccounts, renderSignalList, SignalListInput, SignalPlanInput } from "./buying-signals.js"
import type { Observation } from "./growth-analysis.js"
import { hasLazySchema } from "../agent-tool-cards.js"
import { findToolSpec } from "../agent-registry.js"
import { agentDeclarations, turnPlan } from "../agent.js"

const ep = (id: string) => SIGNAL_ENDPOINTS.find(e => e.id === id)!
const E = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const obs = (n: number, operation: string, subject: string, findings: unknown, observedAt = "2026-12-04T00:00:00Z"): Observation => ({ id: E(n), operation, subject, observedAt, findings })
const person = (name: string, headline: string | null, slug = name.toLowerCase().replace(/ /g, "")) => ({ name, headline, url: `https://www.linkedin.com/in/${slug}` })
const item = (kind: "post" | "comment" | "reaction", id: string, text: string | null, who: ReturnType<typeof person>, at: string | null = "2026-12-02T00:00:00Z") => ({ kind, id, url: `https://www.linkedin.com/feed/update/${id}`, at, text, person: who, engagement: null })

describe("people-signal collectors", () => {
  it("registers once each on the provider's own hosts", () => {
    for (const e of SIGNAL_ENDPOINTS) expect(ENDPOINTS.filter(x => x.id === e.id)).toHaveLength(1)
    expect(new URL(ep("signals.linkedin_posts").request({ query: "crm migration" }, new Date()).url).hostname).toBe("api.harvestapi.io")
    expect(new URL(ep("signals.reddit_posts").request({ query: "crm migration" }, new Date()).url).hostname).toBe("api.scrapecreators.com")
  })
  it("reads LinkedIn posts, comments and reactions into one shape", () => {
    const posts = ep("signals.linkedin_posts").parse({ elements: [{ id: "p1", linkedinUrl: "https://www.linkedin.com/posts/a_p1", content: "Tired of our CRM", postedAt: { date: "2026-12-01T10:00:00Z" }, author: { name: "Ana", linkedinUrl: "https://www.linkedin.com/in/ana", position: "Head of Sales at Acme" }, engagement: { likes: 40, comments: 12 } }], pagination: { hasNextPage: true, paginationToken: "tok" } }, { query: "crm" }) as any
    expect(posts.findings).toMatchObject({ source: "linkedin", query: "crm", next: "tok", items: [{ kind: "post", at: "2026-12-01T10:00:00.000Z", engagement: 52, person: { name: "Ana", headline: "Head of Sales at Acme" } }] })
    const comments = ep("signals.linkedin_comments").parse({ elements: [{ id: "c1", commentary: "We moved off it last month", createdAt: "2026-12-02T00:00:00Z", actor: { name: "Bo", position: "VP Sales at Beta", linkedinUrl: "https://www.linkedin.com/in/bo" } }] }, { post: "https://www.linkedin.com/posts/a_p1" }) as any
    expect(comments.findings.items[0]).toMatchObject({ kind: "comment", text: "We moved off it last month", person: { headline: "VP Sales at Beta" } })
    const reactions = ep("signals.linkedin_reactions").parse({ elements: [{ reactionType: "LIKE", actor: { name: "Cy", position: "Founder at Gamma", linkedinUrl: "https://www.linkedin.com/in/ACoAA1" } }] }, { post: "https://www.linkedin.com/posts/a_p1" }) as any
    expect(reactions.findings.items[0]).toMatchObject({ kind: "reaction", id: "https://www.linkedin.com/in/ACoAA1", text: "LIKE" })
    const reddit = ep("signals.reddit_posts").parse({ posts: [{ id: "r1", title: "Any CRM recommendations?", selftext: "Ours is too expensive", author: "dan", subreddit: "sales", permalink: "/r/sales/comments/r1/x/", created_utc: 1764633600, score: 10, num_comments: 5 }], after: "t3_r1" }, { query: "crm" }) as any
    expect(reddit.findings).toMatchObject({ source: "reddit", next: "t3_r1", items: [{ url: "https://www.reddit.com/r/sales/comments/r1/x/", person: { name: "dan", headline: "r/sales" }, engagement: 15 }] })
    const rc = ep("signals.reddit_comments").parse({ comments: [{ id: "k1", author: "[deleted]", body: "x" }, { id: "k2", author: "eve", body: "We use Beta", created_utc: 1764633600, score: 3 }], more: { has_more: false } }, { post: "https://www.reddit.com/r/sales/comments/r1/x/" }) as any
    expect(rc.findings.items.map((x: { id: string }) => x.id)).toEqual(["k2"])
    expect(ep("signals.linkedin_posts").parse({ status: "error", error: "quota" }, { query: "crm" })).toEqual({ failed: "PROVIDER_FAILED" })
  })
})

describe("qualifying and ranking signals", () => {
  const input = Schema.decodeUnknownSync(SignalListInput)({ listName: "CRM switchers", observationIds: [E(1)], buyerTitles: ["head of sales", "vp sales", "founder"], competitors: ["OldCRM"], hiringRoles: ["sales"] })
  const rows = [
    obs(1, "signals.linkedin_posts", "crm", { source: "linkedin", query: "crm", post: null, next: null, items: [
      item("post", "p1", "Looking for an alternative to OldCRM, ours is too expensive", person("Ana", "Head of Sales at Acme")),
      item("post", "p2", "We help sales teams close more. DM me", person("Vic", "Founder at SellCo")),
      item("post", "p3", "Quarterly results are in", person("Zed", "Head of Sales at Zeta")),
      item("post", "p4", "Anyone tried replacing OldCRM?", person("Ray", "Talent acquisition at Acme")),
      item("post", "p5", "Any recommendations for a CRM?", person("Old", "VP Sales at Past"), "2026-11-01T00:00:00Z"),
    ] }),
    obs(2, "signals.linkedin_comments", "https://www.linkedin.com/posts/a_p1", { source: "linkedin", query: null, post: "https://www.linkedin.com/posts/a_p1", next: null, items: [
      item("comment", "c1", "Great post!", person("Gus", "VP Sales at Beta")),
      item("comment", "c2", "Same here, we are moving off OldCRM in January", person("Bo", "VP Sales at Beta")),
      item("comment", "c3", "Interesting take on pipeline", person("Eng", "Software engineer at Beta")),
    ] }),
    obs(3, "signals.linkedin_reactions", "https://www.linkedin.com/posts/a_p1", { source: "linkedin", query: null, post: "https://www.linkedin.com/posts/a_p1", next: null, items: [item("reaction", "x", "LIKE", person("Cy", "Founder at Gamma"), null)] }),
    obs(4, "gtm.company", "beta.com", { organization: { id: "aaaaaaaaaaaaaaaaaaaaaaaa", name: "Beta", primary_domain: "beta.com", funding_events: [{ date: "2026-10-15", type: "Series A", amount: 12000000, currency: "USD" }], current_technologies: [{ name: "OldCRM" }], organization_headcount_six_month_growth: 0.25 } }),
    obs(5, "gtm.hiring", "aaaaaaaaaaaaaaaaaaaaaaaa", { items: [{ id: "j1", title: "Sales Operations Manager", posted_at: "2026-11-20" }, { id: "j2", title: "Backend engineer", posted_at: "2026-11-20" }] }),
    obs(6, "company.jobs", "staffco.com", { roles: [{ title: "Sales recruiter", posted: "2026-11-30" }] }),
    obs(7, "gtm.decision_makers", "beta.com", { items: [{ first_name: "Bo", last_name_obfuscated: "S***", title: "VP Sales" }] }),
    obs(8, "gtm.work_email", "beta.com", { email: "bo@beta.com" }),
    obs(9, "gtm.verify_email", "bo@beta.com", { email: "bo@beta.com", assessment: "valid" }),
  ]
  const extracted = extractSignals(rows, input)
  it("keeps fitting people with a real signal and drops the noise with reasons", () => {
    const kept = extracted.signals.map(s => `${s.type}:${s.person?.name ?? s.domain}`)
    expect(kept).toEqual(expect.arrayContaining(["Asked or complained:Ana", "Commented:Bo", "Reacted:Cy", "Hiring:beta.com", "Funding:beta.com", "Uses a tool you watch:beta.com", "Team growing:beta.com"]))
    expect(kept.some(k => /Vic|Zed|Ray|Old|Gus|Eng/.test(k))).toBe(false)
    const reasons = Object.fromEntries(extracted.dropped.map(d => [d.reason, d.count]))
    expect(reasons).toMatchObject({ "Selling to the same buyers": 1, "Post is not about the problem or a competitor": 1, "Excluded title": 1, "Older than 7 days": 1, "Generic comment": 1, "Title does not fit the buyer": 1 })
    expect(extracted.signals.find(s => s.type === "Hiring")!.text).toContain("Sales Operations Manager")
    expect(extracted.signals.some(s => s.text?.includes("Backend"))).toBe(false)
  })
  it("rolls people up by company, attaches contacts and ranks the strongest account first", () => {
    const accounts = rankAccounts(rows, extracted.signals, extracted.windows, new Set(extracted.signals.map(s => s.key)))
    const beta = accounts[0]!
    expect(beta).toMatchObject({ domain: "beta.com", name: "Beta", isNew: true })
    expect(beta.signals.map(s => s.type)).toContain("Commented")
    expect(beta.types).toBeGreaterThanOrEqual(4)
    expect(beta.contacts).toEqual([{ name: "Bo S***", title: "VP Sales" }])
    expect(beta.emails).toEqual([{ email: "bo@beta.com", status: "valid" }])
    expect(beta.why).toMatch(/^Bo \(VP Sales at Beta\): commented 2 days ago/)
    expect(accounts.find(a => a.name === "Acme")!.score).toBeLessThan(beta.score)
    const html = renderSignalList(input, accounts, extracted, false, 9, "2026-12-04")
    expect(html).toContain("Ranked accounts")
    expect(html).toContain("lawful basis")
    expect(html).not.toMatch(/<script|onload=| · /)
  })
  it("only applies an account list to company signals, and keeps small schemas on read tools", () => {
    const only = extractSignals(rows, { ...input, accounts: ["acme.com"] })
    expect(only.signals.some(s => s.domain === "beta.com")).toBe(false)
    expect(only.dropped.find(d => d.reason === "Company not on the account list")!.count).toBeGreaterThan(0)
    expect(Schema.decodeUnknownEither(SignalPlanInput)({ offer: "CRM for small sales teams", buyer: "sales leaders" })._tag).toBe("Right")
    expect(hasLazySchema(agentDeclarations.find(t => t.name === "plan_buying_signals")!)).toBe(false)
    expect(findToolSpec("plan_buying_signals")).toMatchObject({ effect: "read" })
    expect(findToolSpec("build_signal_list")).toMatchObject({ effect: "record" })
    expect(turnPlan(null, "Who is complaining about our competitor? Find warm leads").tools.map(t => t.name)).toContain("plan_buying_signals")
  })
})
