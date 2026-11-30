import { describe, expect, it } from "vitest"
import { campaignTraffic, campaignTrafficBody, parseCampaignTraffic } from "../src/campaign.js"
import { standInEndpoints } from "../src/index.js"

const answer = (rows: Array<[string, string, string, string, string]>, metadata: Record<string, unknown> = {}) => ({
  dimensionHeaders: [{ name: "sessionCampaignName" }, { name: "sessionSource" }, { name: "sessionMedium" }],
  metricHeaders: [{ name: "sessions", type: "TYPE_INTEGER" }, { name: "keyEvents", type: "TYPE_FLOAT" }],
  rows: rows.map(([c, s, m, n, k]) => ({ dimensionValues: [{ value: c }, { value: s }, { value: m }], metricValues: [{ value: n }, { value: k }] })),
  metadata,
})

describe("campaign traffic from GA4", () => {
  it("asks for exactly one campaign name, split by source and medium", () => {
    const body = campaignTrafficBody("or-3f2a1b9c", "2026-11-01", "2026-11-30")
    expect(body.dimensionFilter.filter).toMatchObject({ fieldName: "sessionCampaignName", stringFilter: { matchType: "EXACT", value: "or-3f2a1b9c" } })
    expect(body.metrics.map(m => m.name)).toEqual(["sessions", "keyEvents"])
  })
  it("totals sessions and key events by source, largest first", () => {
    const r = parseCampaignTraffic(answer([["or-3f2a1b9c", "x", "social", "12", "1"], ["OR-3F2A1B9C", "linkedin", "social", "40", "3.0"]], { subjectToThresholding: true }), "or-3f2a1b9c", "2026-11-01", "2026-11-30")
    expect(r).toEqual({ ok: true, traffic: { campaignTag: "or-3f2a1b9c", dateStart: "2026-11-01", dateEnd: "2026-11-30", sessions: 52, keyEvents: 4, thresholded: true,
      sources: [{ source: "linkedin", medium: "social", sessions: 40, keyEvents: 3 }, { source: "x", medium: "social", sessions: 12, keyEvents: 1 }] } })
  })
  it("reads no rows as zero visits, and refuses sampled, lossy or unexpected answers", () => {
    expect(parseCampaignTraffic({ metadata: {} }, "or-a", "2026-11-01", "2026-11-02")).toMatchObject({ ok: true, traffic: { sessions: 0, keyEvents: 0, sources: [] } })
    expect(parseCampaignTraffic(answer([], { samplingMetadatas: [{}] }), "or-a", "2026-11-01", "2026-11-02")).toEqual({ ok: false, reason: "RESPONSE_SAMPLED" })
    expect(parseCampaignTraffic(answer([], { dataLossFromOtherRow: true }), "or-a", "2026-11-01", "2026-11-02")).toEqual({ ok: false, reason: "RESPONSE_DATA_LOSS" })
    expect(parseCampaignTraffic(answer([["other", "x", "social", "1", "0"]]), "or-a", "2026-11-01", "2026-11-02")).toEqual({ ok: false, reason: "RESPONSE_UNEXPECTED" })
    expect(parseCampaignTraffic(answer([["or-a", "x", "social", "1.5", "0"]]), "or-a", "2026-11-01", "2026-11-02")).toEqual({ ok: false, reason: "RESPONSE_UNEXPECTED" })
  })
  it("reads the property's report with the person's token, and only a property name", async () => {
    let seen: { url: string; auth: string | null; body: unknown } | null = null
    const fetch = async (url: string, init?: RequestInit) => {
      seen = { url, auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) }
      return new Response(JSON.stringify(answer([["or-a", "linkedin", "social", "7", "2"]])), { status: 200, headers: { "content-type": "application/json" } })
    }
    const config = { endpoints: standInEndpoints("http://127.0.0.1")!, fetch }
    expect(await campaignTraffic(config, "tok", "properties/123", "or-a", "2026-11-01", "2026-11-30")).toMatchObject({ ok: true, traffic: { sessions: 7, keyEvents: 2 } })
    expect(seen).toMatchObject({ url: expect.stringMatching(/properties\/123:runReport$/), auth: "Bearer tok", body: campaignTrafficBody("or-a", "2026-11-01", "2026-11-30") })
    await expect(campaignTraffic(config, "tok", "properties/123/../x", "or-a", "2026-11-01", "2026-11-30")).rejects.toBeTruthy()
  })
})
