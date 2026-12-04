import { describe, expect, it } from "vitest"
import type { CampaignBrief } from "@openrecord/contracts"
import { campaignRunReport, deliveryPhase, type CampaignDelivery } from "./campaign-engine.js"

const brief: CampaignBrief = { title: "Campaign", goal: "More demos", audience: "Trials", offer: "Onboarding", message: "Get a result", hypothesis: "Guidance helps", metric: "CRM demos", baseline: "Unknown; first test", target: "Suggested: 10", owner: "Marketing", launchDate: "2026-11-05", reviewDate: "2026-11-12", status: "DRAFT", result: "", decision: "UNDECIDED", learning: "", nextMove: "", tasks: [{ id: "11111111-1111-4111-8111-111111111111", title: "Landing page", channel: "WEBSITE", owner: "Marketing", due: "2026-11-05", status: "DONE", note: "Draft landing page copy" }] }
const receipt = (status: string, observed: boolean | null = null, adapter: CampaignDelivery["adapter"] = "wordpress"): CampaignDelivery[] => [{
  task_id: brief.tasks[0]!.id, adapter, status,
  live_observed: observed, wordpress_change_id: adapter === "wordpress" ? "change" : null, github_operation_id: adapter === "github" ? "op" : null,
}]
describe("campaign preparation state machine", () => {
  it("does not trust human task completion, approval or publication as live delivery", () => {
    // A task note is not a deliverable: only a linked artifact revision makes it ready for review.
    expect(campaignRunReport(brief, 1, 1, []).status).toBe("BLOCKED")
    expect(campaignRunReport(brief, 1, 1, [], new Set([brief.tasks[0]!.id])).status).toBe("WAITING_FOR_REVIEW")
    expect(campaignRunReport(brief, 1, 1, receipt("PROPOSED")).status).toBe("WAITING_FOR_APPROVAL")
    expect(campaignRunReport(brief, 1, 1, receipt("PUBLISHED")).status).toBe("VERIFYING")
    expect(campaignRunReport(brief, 1, 1, receipt("PUBLISHED", false)).status).toBe("VERIFYING")
    expect(campaignRunReport(brief, 1, 1, receipt("PUBLISHED", true)).status).toBe("DELIVERY_OBSERVED")
  })
  it("surfaces rejected, failed and undone changes without retrying them", () => {
    for (const status of ["REJECTED", "FAILED", "UNDONE"]) expect(campaignRunReport(brief, 1, 1, receipt(status, true)).status).toBe("BLOCKED")
    expect(campaignRunReport(brief, 2, 1, receipt("PUBLISHED", true)).status).toBe("STALE")
  })
  it("requires concrete drafts and names unsupported channels as handoffs", () => {
    expect(campaignRunReport({ ...brief, tasks: [{ ...brief.tasks[0]!, note: "" }] }, 1, 1, []).tasks[0]!.state).toBe("NEEDS_ARTIFACT")
    expect(campaignRunReport(brief, 1, 1, []).tasks[0]!.state).toBe("NEEDS_ARTIFACT")
    const report = campaignRunReport({ ...brief, tasks: [{ ...brief.tasks[0]!, channel: "EMAIL" }] }, 1, 1, [], new Set([brief.tasks[0]!.id]))
    expect(report.status).toBe("BLOCKED")
    expect(report.tasks[0]!.state).toBe("HUMAN_HANDOFF")
    expect(report.limits.externalCalls).toBe(0)
  })
  it("maps GitHub execution states onto the same preparation machine as WordPress", () => {
    expect(deliveryPhase(receipt("PREPARED", null, "github")[0]!)).toBe("PROPOSED")
    expect(campaignRunReport(brief, 1, 1, receipt("PREPARED", null, "github")).status).toBe("WAITING_FOR_APPROVAL")
    expect(campaignRunReport(brief, 1, 1, receipt("AUTHORIZED", null, "github")).status).toBe("VERIFYING")
    expect(campaignRunReport(brief, 1, 1, receipt("VERIFIED", false, "github")).status).toBe("VERIFYING")
    expect(campaignRunReport(brief, 1, 1, receipt("VERIFIED", true, "github")).status).toBe("DELIVERY_OBSERVED")
    expect(campaignRunReport(brief, 1, 1, receipt("FAILED", null, "github")).status).toBe("BLOCKED")
  })
  it("distinguishes scheduled LinkedIn distribution, observed receipt and failed delivery", () => {
    const social: CampaignBrief = { ...brief, tasks: [{ ...brief.tasks[0]!, channel: "SOCIAL" }] }
    const linked = (status: string, observed: boolean | null = null) => campaignRunReport(social, 1, 1, receipt(status, observed, "linkedin"))
    expect(linked("PROPOSED").tasks[0]!.state).toBe("WAITING_FOR_APPROVAL")
    expect(linked("SCHEDULED").status).toBe("SCHEDULED")
    expect(linked("EXECUTING").tasks[0]!.state).toBe("VERIFYING")
    expect(linked("DONE", false).tasks[0]!.state).toBe("VERIFYING")
    expect(linked("DONE", true).status).toBe("DELIVERY_OBSERVED")
    for (const status of ["FAILED", "UNDONE", "STALE"]) expect(linked(status).status).toBe("BLOCKED")
  })

})
