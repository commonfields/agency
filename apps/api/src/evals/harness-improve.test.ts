// eval:improve's judgement, without a model.
import { describe, expect, it } from "vitest"
import { withSystemAdditions, withToolNote } from "../agent-harness-additions.js"
import { composeAdditions, parseEdits, proposalPrompt, verdict, type Score } from "./harness-improve.js"

const score = (name: string, passed: Record<string, boolean>): Score => ({
  name, passes: Object.values(passed).filter(Boolean).length,
  results: Object.fromEntries(Object.entries(passed).map(([id, p]) => [id, { passed: p, failed: p ? [] : ["check"], reply: "", tools: [] }])),
})

describe("improving the agent harness from graded scenarios", () => {
  it("keeps only short, well-formed edits aimed at the instructions or a real tool", () => {
    const text = `Here you go: {"edits":[
      {"target":"system","text":"When a number is missing, say it is unknown.","why":"invented totals"},
      {"target":"read_results","text":"Quote the period with every figure.","why":"no dates"},
      {"target":"delete_everything","text":"x","why":""},
      {"target":"system","text":"${"long ".repeat(80)}","why":""},
      {"target":"system","text":"when a number is missing, say it is unknown.","why":"duplicate"}]}`
    expect(parseEdits(text, ["read_results"])).toEqual([
      { target: "system", text: "When a number is missing, say it is unknown.", why: "invented totals" },
      { target: "read_results", text: "Quote the period with every figure.", why: "no dates" },
    ])
    expect(parseEdits("no json", ["read_results"])).toEqual([])
  })

  it("keeps an edit only when it fixes something and breaks nothing that passed", () => {
    const base = score("baseline", { a: true, b: false, c: false })
    expect(verdict(base, score("e1", { a: true, b: true, c: false }))).toEqual({ gained: ["b"], lost: [], keep: true })
    expect(verdict(base, score("e2", { a: false, b: true, c: true }))).toMatchObject({ gained: ["b", "c"], lost: ["a"], keep: false })
    expect(verdict(base, score("e3", { a: true, b: false, c: false }))).toMatchObject({ keep: false })
  })

  it("composes kept edits without repeats, and the harness carries them", () => {
    const next = composeAdditions({ system: ["Say what is unknown."], tools: {} }, [
      { target: "system", text: "Say what is unknown.", why: "" },
      { target: "system", text: "Give the period with each figure.", why: "" },
      { target: "read_results", text: "Name the source.", why: "" },
      { target: "read_results", text: "Round to whole numbers.", why: "" },
    ])
    expect(next).toEqual({ system: ["Say what is unknown.", "Give the period with each figure."], tools: { read_results: "Name the source. Round to whole numbers." } })
    expect(withSystemAdditions("Base.", next)).toBe("Base.\n\nLearned guidance (from graded evaluations):\n- Say what is unknown.\n- Give the period with each figure.")
    expect(withSystemAdditions("Base.", { system: [], tools: {} })).toBe("Base.")
    expect(withToolNote({ name: "read_results", description: "Reads results." }, next).description).toBe("Reads results. Name the source. Round to whole numbers.")
  })

  it("shows the model what failed and what earlier runs learned", () => {
    const prompt = proposalPrompt({ k: 2, lessons: "- KEPT instruction: say unknown", current: { system: ["Say what is unknown."], tools: {} }, tools: ["read_results"],
      failing: [{ id: "totals", message: "Add up my channels", passed: false, failed: ["invented a total"], reply: "Your total is 900", tools: ["read_results"] }] })
    expect(prompt).toContain("up to 2 small ADDITIONS")
    expect(prompt).toContain("- totals: \"Add up my channels\"")
    expect(prompt).toContain("failed: invented a total")
    expect(prompt).toContain("Already added in earlier runs")
    expect(prompt).toContain("Lessons from earlier runs")
  })
})
