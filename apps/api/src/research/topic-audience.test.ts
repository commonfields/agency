import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import { AUDIENCE_ENDPOINTS } from "./endpoints/defs-audience.js"
import { ENDPOINTS } from "./endpoints/run.js"
import { mergeFeed, platformOf, renderDigest, rowsOf, TopicPulseInput, epoch } from "./topic-pulse.js"
import { AudienceInput, fileFollowers, rate, renderAudience, summarise } from "./audience-profile.js"
import type { Observation } from "./growth-analysis.js"
import { hasLazySchema } from "../agent-tool-cards.js"
import { agentDeclarations, turnPlan } from "../agent.js"

const E = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const NOW = "2026-12-05T12:00:00.000Z"
const obs = (n: number, operation: string, findings: unknown, subject = "x"): Observation => ({ id: E(n), operation, subject, observedAt: NOW, findings })
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 36e5).toISOString()

describe("topic pulse", () => {
  const rows = [
    obs(1, "social.tiktok_search", { platform: "tiktok", account: null, query: "game", next: null, posts: [
      { id: "1", url: "https://www.tiktok.com/@a/video/1?lang=en", publishedAt: hoursAgo(2), text: "The new trailer just dropped and the map is huge", views: 900000, likes: 80000, comments: 3000, shares: 4000 },
      { id: "2", url: "https://www.tiktok.com/@b/video/2", publishedAt: hoursAgo(40), text: "Old clip", views: 1e7, likes: 1e6 },
      { id: "3", url: "https://www.tiktok.com/@c/video/3", publishedAt: hoursAgo(3), text: "GIVEAWAY comment GAME for a copy", views: 50000, likes: 9000 },
    ] }),
    obs(2, "community.hackernews", { query: "game", topStories: [{ title: "Studio shares the engine behind the new trailer", url: "https://news.ycombinator.com/item?id=9", points: 300, comments: 120, date: hoursAgo(5) }] }),
    obs(3, "signals.reddit_posts", { source: "reddit", query: "game", post: null, next: null, items: [
      { kind: "post", id: "r1", url: "https://www.reddit.com/r/games/comments/r1/x/", at: hoursAgo(4), text: "The new trailer just dropped and the map is huge", person: { name: "u", headline: null, url: null }, engagement: 50 },
      { kind: "post", id: "r2", url: "https://www.reddit.com/r/games/comments/r2/y/", at: hoursAgo(6), text: "Frame rate analysis of the trailer: 30fps locked on console", person: { name: "v", headline: null, url: null }, engagement: 900 },
    ] }),
  ]
  it("reads every platform's rows, drops old, bait and duplicates, and ranks within and across platforms", () => {
    expect(platformOf("community.hackernews")).toBe("Hacker News")
    expect(rowsOf(rows[1]!.findings)).toHaveLength(1)
    expect(epoch("3 hours ago", Date.parse(NOW))).toBe(Date.parse(NOW) - 3 * 36e5)
    const m = mergeFeed(rows, 24)
    expect(m.removed).toMatchObject({ tooOld: 1, bait: 1, duplicates: 1 })
    expect(m.feed.map(x => x.platform)).toEqual(expect.arrayContaining(["TikTok", "Hacker News", "Reddit"]))
    expect(m.feed[0]!.url).toBe("https://www.tiktok.com/@a/video/1")
    expect(m.byPlatform).toMatchObject({ TikTok: 1, "Hacker News": 1, Reddit: 1 })
    const again = mergeFeed(rows, 24, new Set(["https://www.tiktok.com/@a/video/1"]))
    expect(again.removed.alreadySeen).toBe(1)
  })
  it("renders stories that cite the feed, leading with the widest story", () => {
    const m = mergeFeed(rows, 24)
    const input = Schema.decodeUnknownSync(TopicPulseInput)({ topic: "New game", observationIds: rows.map(r => r.id), stories: [
      { title: "Frame rate talk", line: "People measured it", evidence: "30fps locked on console", urls: ["https://www.reddit.com/r/games/comments/r2/y"] },
      { title: "The trailer", line: "Huge map", evidence: "80k likes in two hours", urls: ["https://www.tiktok.com/@a/video/1", "https://news.ycombinator.com/item?id=9"] }] })
    const html = renderDigest(input, m, { read: 6 })
    expect(html.indexOf("The trailer")).toBeLessThan(html.indexOf("Frame rate talk"))
    expect(html).toContain("Seen only on Reddit")
    expect(html).not.toMatch(/<script| · /)
  })
})

describe("audience profile", () => {
  it("normalises follower pages from any list key", () => {
    const x = AUDIENCE_ENDPOINTS.find(e => e.id === "audience.x_followers")!
    const parsed = x.parse({ code: 200, data: { users: [{ screen_name: "Ana", name: "Ana B", followers_count: 300, location: "Austin, TX", profile_image: "https://pbs.twimg.com/a_normal.jpg", affiliates: { label: { description: "Acme" } } }], next_cursor: "c2", more_users: true } }, { handle: "brand" }) as any
    expect(parsed.findings).toMatchObject({ platform: "x", account: "brand", next: "c2", followers: [{ handle: "ana", badge: "Acme", avatar: "https://pbs.twimg.com/a_200x200.jpg" }] })
    expect(x.parse({ code: 402, data: null }, { handle: "brand" })).toEqual({ failed: "BALANCE_EXHAUSTED" })
    const tt = AUDIENCE_ENDPOINTS.find(e => e.id === "audience.tiktok_followers")!.parse({ code: 200, data: { followers: [{ unique_id: "cy", nickname: "Cy", signature: "Founder at Gamma", follower_count: 50, region: "US" }], has_more: false } }, { handle: "brand", secUserId: "MS4wLjABAAAA" }) as any
    expect(tt.findings).toMatchObject({ next: null, followers: [{ bio: "Founder at Gamma" }] })
    for (const e of AUDIENCE_ENDPOINTS) expect(ENDPOINTS.filter(y => y.id === e.id)).toHaveLength(1)
  })
  const page = (n: number, followers: unknown[], account = "brand") => obs(n, "audience.x_followers", { platform: "x", account, followers, next: null })
  const f = (handle: string, bio: string | null, extra: Record<string, unknown> = {}) => ({ platform: "x", handle, name: handle, bio, followers: 100, location: null, avatar: null, website: null, verified: null, createdAt: null, badge: null, private: null, ...extra })
  const rubric = { decisionMaker: ["founder", "head of marketing"], user: ["marketer"], exclude: ["rivalco"], roles: [{ label: "Founder or exec", words: ["founder", "ceo"] }, { label: "Marketer", words: ["marketing", "marketer"] }], topics: [{ label: "Growth", words: ["growth", "seo"] }] }
  const rows = [page(1, [f("a", "Founder at Acme, writing about growth", { location: "Austin, TX" }), f("b", "Content marketer"), f("c", "Student of economics"), f("d", null, { followers: 2 }),
    f("e", "Head of Marketing at RivalCo"), f("g", null, { followers: 900 }), f("h", "I like cats"), f("brand", "our own account")]),
    obs(2, "audience.x_profile", { platform: "x", account: "g", followers: [f("g", "Head of Marketing, SEO nerd")], next: null })]
  it("files followers with the agreed rubric, merging profile bios, and never infers what was not written", () => {
    const filed = fileFollowers(rows, "@brand", rubric)
    const by = Object.fromEntries(filed.map(x => [x.f.handle, x]))
    expect(by["brand"]).toBeUndefined()
    expect(by["a"]).toMatchObject({ fit: 2, role: "Founder or exec", seniority: "Executive or founder", topic: "Growth", state: "judged" })
    expect(by["g"]).toMatchObject({ fit: 2, topic: "Growth" })
    expect(by["b"]).toMatchObject({ fit: 1, role: "Marketer" })
    expect(by["c"]!.state).toBe("excluded")
    expect(by["e"]!.state).toBe("excluded")
    expect(by["d"]!.state).toBe("empty")
    expect(by["h"]).toMatchObject({ fit: 0, role: "Other" })
    const s = summarise(filed, { low: 600, mid: 1200, high: 3000, basis: "Pro plan" })
    expect(s.leads.map(x => x.f.handle).sort()).toEqual(["a", "g"])
    expect(s.value).toEqual({ low: 1200, mid: 2400, high: 6000 })
    expect(s.leadRate).toBeNull()
    expect(s.places).toEqual([["Austin", 1]])
    expect(rate(30, 80)).toEqual({ pct: 37.5, small: true })
    const html = renderAudience(Schema.decodeUnknownSync(AudienceInput)({ account: "brand", observationIds: [E(1)], rubric }), s, [{ kind: "Pain", handle: "a", summary: "Growth stalls", quote: "writing about growth" }], "2026-12-05")
    expect(html).toContain("Too few to show a share")
    expect(html).toContain("writing about growth")
    expect(html).not.toMatch(/<script| · /)
  })
  it("keeps read tool schemas on the card and offers the tools when the turn is about them", () => {
    expect(turnPlan(null, "catch me up on what people are saying about the launch").tools.map(t => t.name)).toContain("topic_pulse")
    expect(turnPlan(null, "who are my followers on X?").tools.map(t => t.name)).toContain("profile_audience")
    expect(agentDeclarations.some(t => t.name === "topic_pulse")).toBe(true)
    expect(typeof hasLazySchema(agentDeclarations.find(t => t.name === "profile_audience")!)).toBe("boolean")
  })
})
