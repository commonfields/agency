import { randomUUID } from "node:crypto"
import { describe,expect,it } from "vitest"
import { validateClassification } from "./analysis.js"
describe("probabilistic classification boundary",() => {
  it("requires complete normalized probabilities and a quote from the selected observation",() => {
    const id = randomUUID(),evidence = new Map([[id,"A specific source quote about comparison pages."]])
    const result = { results: [{ observationId: id,probabilities: [{ category: "comparison",probability: .8 },{ category: "other",probability: .2 }],quote: "comparison pages",rationale: "The source names comparison pages",recommendationScore: .2 }] }
    expect(validateClassification(result,evidence,["comparison","other"])).not.toBeNull()
    expect(validateClassification({ results: [{ ...result.results[0],quote: "invented fact" }] },evidence,["comparison","other"])).toBeNull()
    expect(validateClassification({ results: [...result.results,...result.results] },evidence,["comparison","other"])).toBeNull()
    expect(validateClassification(result,evidence,["unrelated","other"])).toBeNull()
    expect(validateClassification({ results: [{ ...result.results[0],probabilities: [{ category: "comparison",probability: .8 },{ category: "other",probability: .8 }] }] },evidence,["comparison","other"])).toBeNull()
  })
})
