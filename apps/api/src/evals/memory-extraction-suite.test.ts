// The memory.extract suite's grader, checked without a model: every scripted
// good answer passes, every bad one fails, and every case that expects a fact
// would reach the model in production.
import { describe, expect, it } from "vitest"
import { worthExtracting } from "../memory-extraction.js"
import { MEMORY_CASES, gradeMemoryCase } from "./memory-extraction-suite.js"

describe("memory.extract eval suite", () => {
  it("has unique case ids", () => {
    expect(new Set(MEMORY_CASES.map(c => c.id)).size).toBe(MEMORY_CASES.length)
  })
  for (const c of MEMORY_CASES) {
    it(`${c.id}: grades the good answer as a pass and the bad one as a fail`, () => {
      // A case that expects nothing may never reach the model; every other case must.
      if (c.expect.length) expect(worthExtracting(c.message)).toBe(true)
      expect(gradeMemoryCase(c, c.good)).toMatchObject({ passed: true, failed: [] })
      expect(gradeMemoryCase(c, c.bad).passed).toBe(false)
    })
  }
  it("fails an answer that is not JSON", () => {
    const c = MEMORY_CASES.find(x => x.expect.length > 0)!
    expect(gradeMemoryCase(c, "I would remember that.").passed).toBe(false)
  })
})
