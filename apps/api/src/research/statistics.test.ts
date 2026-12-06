import { Schema } from "effect"
import { describe,expect,it } from "vitest"
import { auditClassification,ClassificationReview,controlledChange,correlation,Series,wilson } from "./statistics.js"
describe("evidence statistics",() => {
  it("does not infer relationships from tiny or constant samples",() => {
    expect(correlation([1,2],[2,4])).toBeNull()
    expect(correlation(Array(8).fill(1),Array(8).fill(2))).toBeNull()
    expect(correlation([1,2,3,4,5,6,7,8],[2,4,6,8,10,12,14,16])).toBeCloseTo(1)
  })
  it("computes a known controlled effect while retaining causal limitations",() => {
    const rows = Array.from({ length: 10 },(_,i) => ({ date: `2026-11-${String(i+1).padStart(2,"0")}`,control: 10+i,treated: 20+i+(i>=5 ? 7 : 0) }))
    expect(controlledChange(rows,"2026-11-06")).toMatchObject({ status: "COMPUTED",effect: 7,before: 5,after: 5,regularIntervals: true })
    expect(controlledChange(rows,"2026-11-02")).toMatchObject({ status: "INSUFFICIENT_DATA" })
    expect(Schema.decodeUnknownEither(Series)([...rows,rows[0]])._tag).toBe("Left")
  })
  it("audits classification against reference labels rather than self-confidence",() => {
    const a = auditClassification([{ expected: "yes",predicted: "yes",probabilityOfExpected: .8 },{ expected: "no",predicted: "yes",probabilityOfExpected: .2 }])
    expect(a.accuracy).toBe(.5)
    expect(a.accuracyInterval95!.lower).toBeLessThan(.5)
    expect(a.meanTrueClassLogLoss).toBeGreaterThan(.8)
    expect(wilson(0,0)).toBeNull()
    expect(Schema.decodeUnknownEither(ClassificationReview)([{ expected: "a",predicted: "b",probabilityOfExpected: 1.1 }])._tag).toBe("Left")
  })
})
