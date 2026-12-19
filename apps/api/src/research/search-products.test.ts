import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import { SEARCH_PRODUCT_ENDPOINTS, searchProductContent } from "./endpoints/defs-search-products.js"

const envelope = (result: unknown) => ({ status_code: 20000,tasks: [{ status_code: 20000,result: [result] }] })
const find = (id: string) => { const e = SEARCH_PRODUCT_ENDPOINTS.find(e => e.id === id); if (!e) throw new Error(id); return e }
describe("direct consumer search products",() => {
  it("uses consumer scraper routes and one dated answer without model API substitution",() => {
    for (const id of ["ai.chatgpt_search","ai.gemini_search","ai.google_ai_mode","ai.google_overview"]) {
      const e = find(id), input = { domain: "example.com",query: "Which tools are useful?",market: "US",sample: 2 }
      expect(e.request(input,new Date()).url).toMatch(/^https:\/\/api.dataforseo.com\/v3\/(ai_optimization|serp)\//)
      const item = { type: "ai_overview",markdown: "Example answer",sources: [{ url: "https://example.com/guide" }] }
      const parsed = e.parse(envelope({ datetime: "2026-12-04 08:00:00 +00:00",items: [item] }),input)
      expect(parsed).toMatchObject({ status: "OBSERVED",findings: { answers: [{ text: "Example answer",prompt: input.query }] } })
      expect(e.parse(envelope({ datetime: "2026-12-04",items: [] }),input)).toMatchObject({ status: "NO_DATA" })
      expect(e.parse({ status_code: 40200,tasks: [] },input)).toMatchObject({ failed: "BALANCE_EXHAUSTED" })
    }
  })
  it("does not report ordinary organic snippets as an AI Overview",() => {
    const e = find("ai.google_overview")
    expect(e.parse(envelope({ datetime: "2026-12-04",items: [{ type: "organic",description: "a regular search result" }] }),{})).toMatchObject({ status: "NO_DATA" })
  })
  it("keeps dated historical matches and excludes suffix lookalikes",() => {
    const e = find("seo.keyword_history"),input = { domain: "example.com",keyword: "tools",from: "2026-01-01",to: "2026-12-01" }
    const parsed = e.parse(envelope({ items: [{ datetime: "2026-06-01",items: [{ url: "https://example.com/a",rank_group: 2 },{ url: "https://evil-example.com/a",rank_group: 1 }] }] }),input)
    expect(parsed).toMatchObject({ status: "OBSERVED",findings: { snapshots: [{ date: "2026-06-01",matches: [{ position: 2 }] }] } })
    expect(Schema.decodeUnknownEither(e.input)({ ...input,from: "2026-02-30" })._tag).toBe("Left")
    expect(Schema.decodeUnknownEither(e.input)({ ...input,to: "2025-01-01" })._tag).toBe("Left")
  })
  it("bounds nested answers and drops private and unsafe source addresses",() => {
    const parsed = searchProductContent({ markdown: "x".repeat(20000),sources: [{ url: "javascript:alert(1)" },{ url: "http://127.0.0.1/" },{ url: "https://example.com/" }] })
    expect(parsed.text).toHaveLength(16000)
    expect(parsed.sources).toEqual([{ url: "https://example.com/" }])
  })
  it("checks SerpApi success and preserves the independently collected answer",() => {
    const e = find("ai.google_ai_mode_serpapi")
    expect(e.parse({ search_metadata: { status: "Success",processed_at: "2026-12-04" },text_blocks: [{ snippet: "Answer" }],references: [{ link: "https://example.com" }] },{ query: "question" })).toMatchObject({ status: "OBSERVED",findings: { answers: [{ engine: "Google AI Mode",text: "Answer" }] } })
    expect(e.parse({ error: "quota" },{})).toMatchObject({ failed: "PROVIDER_FAILED" })
  })
})
