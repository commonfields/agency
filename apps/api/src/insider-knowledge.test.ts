import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import { formatMemory, type BusinessMemory } from "./business-memory.js"
import { leaveBlank } from "./agent-blanks.js"
import { formatOpenQuestions, parseAnswer, passagesOf, searchTerms } from "./insider-knowledge.js"

const note = (kind: BusinessMemory["kind"], text: string, extra: Partial<BusinessMemory> = {}): BusinessMemory =>
  ({ id: `id-${text.length}`, kind, text, source: "ASSISTANT", createdAt: "2026-11-30T00:00:00.000Z", createdByUserId: "u", origin: null, horizon: "LASTING", expiresAt: null, replaces: null, extends: null, replacedAt: null, ...extra })

describe("insider knowledge", () => {
  it("reads the answer to a left question as the apps send it", () => {
    expect(parseAnswer("For «Who decides on the budget?»: The co-founder, monthly")).toEqual({ question: "Who decides on the budget?", answer: "The co-founder, monthly" })
    expect(parseAnswer("For «Margin?»: 40%. You had assumed «30%»: update what depended on it.")).toEqual({ question: "Margin?", answer: "40%" })
    expect(parseAnswer("For «Margin?»:   ")).toBeNull()
    expect(parseAnswer("What margin? 40%")).toBeNull()
  })

  it("cuts long material into passages at paragraph and sentence ends", () => {
    expect(passagesOf("One.\n\nTwo.")).toEqual(["One.\n\nTwo."])
    const transcript = Array.from({ length: 80 }, (_, i) => `Sentence ${i} says something about the sales cycle.`).join(" ")
    const passages = passagesOf(transcript)
    expect(passages.length).toBeGreaterThan(1)
    for (const p of passages) expect(p.length).toBeLessThanOrEqual(1500)
    expect(passages.every(p => p.endsWith("."))).toBe(true)
    expect(passages.join(" ").replace(/\s+/g, " ")).toBe(transcript)
    expect(passagesOf("  \n\n ")).toEqual([])
  })

  it("searches by the words of a question, in any language, without operators", () => {
    expect(searchTerms("Why do couples skip the tasting?!")).toEqual(["why", "do", "couples", "skip", "the", "tasting"])
    expect(searchTerms("harga kue pernikahan & ongkir | DROP")).toEqual(["harga", "kue", "pernikahan", "ongkir", "drop"])
    expect(searchTerms("!!! ")).toEqual([])
  })

  it("gives insider notes their own part of the brief, after the ordinary notes", () => {
    const brief = formatMemory([note("PREFERENCE", "Write in Indonesian"), note("INSIDER", "Planners decide; couples follow.", { source: "OPERATOR", origin: "INSIDER_ANSWER" }),
      note("LESSON", "After the FAQ: enquiries rose.", { origin: "OUTCOME_NOTE" })])
    expect(brief.indexOf("Business memory")).toBeLessThan(brief.indexOf("Insider knowledge (what the team told you"))
    expect(brief).toContain("[INSIDER, 2026-11-30, from the team] Planners decide; couples follow.")
    expect(brief).toContain("[LESSON, 2026-11-30, from a recorded outcome] After the FAQ: enquiries rose.")
    expect(brief.slice(0, brief.indexOf("Insider knowledge"))).not.toContain("Planners decide")
    expect(formatMemory([])).toContain("Insider knowledge: nothing from the team yet")
    expect(formatOpenQuestions([])).toBe("")
  })

  it("marks an insider question so the server keeps it, and asks a choice as before", async () => {
    const insider = await Effect.runPromise(leaveBlank({ question: "What does a wedding cake earn?", assumed: "About 30%", about: "INSIDER" }))
    expect(insider.data).toMatchObject({ about: "INSIDER", blank: { question: "What does a wedding cake earn?", assumed: "About 30%", options: [] } })
    expect((insider.data as { blank: object }).blank).not.toHaveProperty("about")
    const choice = await Effect.runPromise(leaveBlank({ question: "Which tone?", assumed: "Warm" }))
    expect(choice.data).toMatchObject({ about: "CHOICE" })
    await expect(Effect.runPromise(leaveBlank({ question: "Which tone?", assumed: "Warm", about: "SECRET" }))).rejects.toBeDefined()
  })
})
