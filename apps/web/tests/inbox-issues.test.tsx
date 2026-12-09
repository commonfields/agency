import { describe, expect, it } from "vitest"
import { approveCall, blocked, declineCall, parseDecision, parseDecisions } from "@/lib/decisions"

const business = { id: "business", name: "Example" }
const decision = (type: string, field: string, payload: Record<string, unknown>) => {
  const result = parseDecision({ type, business, [field]: payload })
  if (!result) throw new Error(`Missing decision: ${type}`)
  return result
}

describe("desktop Inbox decisions", () => {
  it("renders campaign reviews without assuming a proposal payload", () => {
    const d = decision("CAMPAIGN_REVIEW", "review", { id: "review", campaignTitle: "Launch", verdict: "CHANGE", summary: "Revise the offer" })
    expect(d.title).toBe("Launch")
    expect(d.label).toBe("Campaign review")
    expect(d.sections.some(s => s.text === "Revise the offer")).toBe(true)
    expect(approveCall(d, null)).toEqual(["/api/businesses/business/campaign-reviews/review/approve", {}])
    expect(declineCall(d, null)).toEqual(["/api/businesses/business/campaign-reviews/review/reject", {}])
  })

  it("ignores unknown and incomplete items without breaking known decisions", () => {
    expect(parseDecisions([{ type: "FUTURE_KIND", business }, { type: "CAMPAIGN_REVIEW", business }])).toEqual([])
  })

  it("binds repository approval to the reviewed patch and revision", () => {
    const d = decision("GITHUB_CHANGE", "change", { id: "change", state: "PREPARED", patchSha256: "reviewed-digest", revision: 7 })
    expect(approveCall(d, null)).toEqual(["/api/growth/clients/business/connected-executions/change/approve", {
      reviewedPatchSha256: "reviewed-digest", expectedRevision: 7, reason: "Approved in the Inbox", idempotencyKey: expect.any(String),
    }])
  })

  it("blocks publication until the revision is current and tracking was tested", () => {
    const d = decision("CAMPAIGN_PUBLICATION", "publication", { id: "publication", artifactVersion: 3, contentDigest: "digest", destination: "page", stale: false })
    expect(blocked(d, null)).toContain("submit a test inquiry")
    const ready = decision("CAMPAIGN_PUBLICATION", "publication", { id: "publication", artifactVersion: 3, contentDigest: "digest", destination: "page", stale: false, trackingTested: true })
    expect(blocked(ready, null)).toBeNull()
    expect(approveCall(ready, null)[1]).toEqual({ artifactVersion: 3, contentDigest: "digest", destination: "page" })
  })

  it("blocks paid measurement without a configured bound and model selection", () => {
    const acquisition = decision("AGENT_PROPOSAL", "proposal", { id: "proposal", status: "PROPOSED", kind: "REQUEST_ACQUISITION_BATCH" })
    expect(blocked(acquisition, null)).toContain("cost bound")
    const check = decision("AGENT_PROPOSAL", "proposal", { id: "check", status: "PROPOSED", kind: "REQUEST_CHECK" })
    expect(blocked(check, null)).toContain("Choose the measurement model")
  })
})
