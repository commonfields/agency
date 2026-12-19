import { Effect } from "effect"
import { describe,expect,it } from "vitest"
import { researchFallback } from "./fallback.js"
const input = { question: "Measure the same query through explicit providers",attempts: [{ capability: "ai.google_ai_mode",input: {} },{ capability: "ai.google_ai_mode_serpapi",input: {} }] }
describe("explicit research fallbacks",() => {
  it("keeps failures and selects the next successful dated observation",async () => {
    let calls = 0
    const r = await Effect.runPromise(researchFallback(input,() => Effect.succeed({ summary: "result",citations: [],data: { status: ++calls === 1 ? "NOT_AVAILABLE" : "OBSERVED",observationId: `observation-${calls}` } })))
    expect(r.data).toMatchObject({ status: "OBSERVED",selectedCapability: "ai.google_ai_mode_serpapi",attempts: [{ status: "NOT_AVAILABLE" },{ status: "OBSERVED" }] })
    expect(calls).toBe(2)
  })
  it.each(["IN_FLIGHT","PENDING","BUDGET_EXCEEDED","BUDGET_REACHED","QUOTA_REACHED","INSUFFICIENT_BALANCE","CANCELLED","NO_DATA"])("stops on %s without another charge",async status => {
    let calls = 0
    await Effect.runPromise(researchFallback(input,() => { calls++; return Effect.succeed({ summary: "stop",citations: [],data: { status } }) }))
    expect(calls).toBe(1)
  })
})
