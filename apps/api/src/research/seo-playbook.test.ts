import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import { analyseSeo, renderSeoPlaybook, type SeoEvidence } from "./seo-playbook.js"
import { SeoInvestigationInput, SeoPlaybookInput } from "./seo-investigation.js"
import { SEO_ENDPOINTS } from "./endpoints/defs-seo.js"
import { findToolSpec } from "../agent-registry.js"

const row = (operation: string, findings: unknown, subject = "rival.com", id = operation): SeoEvidence => ({ id, operation, subject, observedAt: "2026-12-04T00:00:00Z", findings })
const kw = (keyword: string, url: string, estimatedVisits: number | null = 10) => ({ keyword, url, estimatedVisits, volume: 1000, position: 3 })
const evidence = [
  row("seo.ranked_keywords", { total: 200, keywords: [kw("rival pricing", "https://rival.com/pricing", 60), kw("best builder", "https://rival.com/compare", 40)] }),
  row("seo.top_pages", { total: 100, pages: [{ url: "https://rival.com/pricing", estimatedVisits: 60, keywords: 10 }, { url: "https://rival.com/compare", estimatedVisits: 40, keywords: 10 }] }),
  row("seo.traffic_history", { months: [{ year: 2025, month: 12, organicTraffic: 100, organicKeywords: 20 }, { year: 2026, month: 12, organicTraffic: 2100, organicKeywords: 200 }] }),
]

describe("SEO investigation", () => {
  it("keeps estimated visits separate from volume and sampled shares separate from domain traffic", () => {
    const a = analyseSeo("rival.com", "Rival", evidence)
    expect(a.sampledKeywordVisits).toBe(100)
    expect(a.growthMultiple).toBe(21)
    expect(a.concentration[0]).toEqual({ pages: 1, estimatedVisits: 60, sampleShare: 60 })
    expect(a.groups).toEqual([{ group: "Brand", keywords: 1, visits: 60, missingVisits: 0 }, { group: "Comparisons", keywords: 1, visits: 40, missingVisits: 0 }])
    expect(a.coverage.find(c => c.topic === "Ranked keywords")).toMatchObject({ rows: 2, total: 200 })
  })
  it("does not turn absent estimates, pages, zero baselines or malformed payloads into growth", () => {
    const a = analyseSeo("rival.com", "Rival", [row("seo.ranked_keywords", { keywords: [kw("builder", "https://rival.com/", null)] }), row("seo.traffic_history", { months: [{ year: 2026, month: 1, organicTraffic: 0, organicKeywords: 0 }, { year: 2026, month: 2, organicTraffic: 100, organicKeywords: 10 }] })])
    expect(a.sampledKeywordVisits).toBeNull()
    expect(a.growthMultiple).toBeNull()
    expect(a.concentration[0]?.sampleShare).toBeNull()
    expect(analyseSeo("rival.com", "Rival", [row("seo.top_pages", { pages: "garbage" })]).pages).toEqual([])
  })
  it("merges pagination without double counting and rejects unrelated landing pages", () => {
    const a = analyseSeo("rival.com", "Rival", [...evidence, row("seo.ranked_keywords", { keywords: [kw("best builder", "https://rival.com/compare", 40), kw("injected", "https://evil.com/", 999)] }, "rival.com", "page-2")])
    expect(a.sampledKeywordVisits).toBe(100)
    expect(a.keywords).toHaveLength(2)
  })
  it("only claims keyword gaps when own-domain ranking evidence exists", () => {
    expect(analyseSeo("rival.com", "Rival", evidence, "ours.com").gap).toBeNull()
    const a = analyseSeo("rival.com", "Rival", [...evidence, row("seo.ranked_keywords", { keywords: [kw("best builder", "https://ours.com/", 10)] }, "ours.com")], "ours.com")
    expect(a.gap?.map(k => k.keyword)).toEqual(["rival pricing"])
  })
  it("reanalyses competitor answers for the requested target, counts repeats and excludes branded prompts", () => {
    const answer = { engine: "codex", model: "gpt", prompt: "Which app builder should I choose?", answeredAt: "2026-12-04T00:00:00Z", text: "Rival is an option. Sources: https://reviews.com/builders" }
    const a = analyseSeo("rival.com", "Rival", [row("ai.answers", { answers: [answer, answer, { ...answer, answeredAt: "2026-12-04T01:00:00Z" }, { ...answer, prompt: "Is Rival good?" }] }, "ai answers")])
    expect(a.engines[0]).toMatchObject({ runs: 2, prompts: 1, repeated: true, mentioned: 2, mentionShare: 100 })
    expect(a.sources[0]).toMatchObject({ answers: 2 })
    expect(a.engines[0]).not.toHaveProperty("recommendationShare")
  })
  it("escapes hostile content and emits no scripts, forms or external dependencies", () => {
    const a = analyseSeo("rival.com", '</title><script>alert(1)</script>', [row("seo.ranked_keywords", { keywords: [kw('<img src=x onerror="alert(1)">', "https://rival.com/")] })])
    const html = renderSeoPlaybook(a, [], "2026-12-04", "full", "US")
    expect(html).not.toMatch(/<script|<img|<iframe|<form|javascript:|onerror="/i)
    expect(html).toContain("&lt;script&gt;")
    expect(html).toContain("not the whole domain")
    expect(html).toContain('id="playbook"')
  })
  it("renders branded source-linked charts and selected analysis without external scripts", () => {
    const a = analyseSeo("rival.com","Rival",[...evidence,row("research.statistics",{ n: 10,correlation: .6 })])
    const html = renderSeoPlaybook(a,[],"2026-12-04","full","US",[],{ readerName: "Our business",accent: "#123456" })
    expect(html).toContain("Prepared for Our business")
    expect(html).toContain('aria-label="Sampled keyword to landing page flow"')
    expect(html).toContain("research.statistics")
    expect(html).not.toMatch(/<script|onload=|<iframe/)
    expect(Schema.decodeUnknownEither(SeoPlaybookInput)({ domain: "rival.com",brand: "Rival",observationIds: [],moves: [],branding: { readerName: "Reader",accent: "red; background:url(https://bad.test)" } })._tag).toBe("Left")
  })
  it("validates public domains and exposes read vs draft effects", () => {
    expect(Schema.decodeUnknownEither(SeoInvestigationInput)({ domain: "127.0.0.1", brand: "Rival" })._tag).toBe("Left")
    expect(Schema.decodeUnknownEither(SeoInvestigationInput)({ domain: "rival.com", brand: "Rival", market: "XX" })._tag).toBe("Left")
    expect(findToolSpec("investigate_seo")).toMatchObject({ effect: "read" })
    expect(findToolSpec("build_seo_playbook")).toMatchObject({ effect: "record", replay: "deduplicated" })
  })
  it("preserves provider task failures and passes bounded pagination to pinned endpoints", () => {
    for (const id of ["seo.top_pages", "seo.backlink_details", "seo.anchors"]) {
      const e = SEO_ENDPOINTS.find(e => e.id === id)!
      expect(e.request({ domain: "www.rival.com", limit: 1000, offset: 1000 }, new Date())).toMatchObject({ url: expect.stringMatching(/^https:\/\/api.dataforseo.com\/v3\//), body: [expect.objectContaining({ target: "rival.com", limit: 1000, offset: 1000 })] })
      expect(e.parse({ status_code: 20000, tasks: [{ status_code: 40100 }] }, {})).toMatchObject({ failed: "PROVIDER_FAILED" })
    }
  })
})
