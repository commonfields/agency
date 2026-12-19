import { describe, expect, it } from "vitest"
import { learnedChoice, MIN_EXAMPLES, predict, train } from "./agent-decision-learned.js"

const examples = Array.from({ length: MIN_EXAMPLES }, () => ({
  text: "website traffic analytics report",
  tools: ["read_analytics", "removed_tool", "edit_report"],
  first: ["read_analytics", "edit_report"],
}))
const options = {
  available: new Set(["read_analytics", "edit_report"]),
  light: new Set(["read_analytics"]),
}

describe("offline learned tool choices", () => {
  it("falls back for insufficient examples and unfamiliar requests", () => {
    expect(learnedChoice(null, "traffic", options)).toBeNull()
    expect(learnedChoice(train(examples.slice(1)), "traffic", options)).toBeNull()
    expect(learnedChoice(train(examples), "catering weddings", options)).toBeNull()
    expect(predict(train([]), "traffic")).toEqual({ confidence: 0, need: [], opening: [] })
  })

  it("keeps available tools and prefetches only allowed input-free reads", () => {
    expect(learnedChoice(train(examples), examples[0]!.text, options)).toMatchObject({
      tools: ["edit_report", "read_analytics"],
      prefetch: ["read_analytics"],
      confidence: 1,
    })
    expect(learnedChoice(train(examples), "traffic analytics", { ...options, maxTools: 1, maxPrefetch: 0 }))
      .toMatchObject({ tools: ["edit_report"], prefetch: [] })
  })

  it("uses similar examples rather than unrelated tool histories", () => {
    const model = train([...examples, ...Array.from({ length: MIN_EXAMPLES }, () => ({
      text: "email outreach prospects campaign", tools: ["read_prospects"], first: ["read_prospects"],
    }))])
    const decision = predict(model, "email outreach prospects campaign")
    expect(decision.need).toEqual([{ tool: "read_prospects", p: 1 }])
    expect(decision.opening).toEqual([{ tool: "read_prospects", p: 1 }])
  })
})
