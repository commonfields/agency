import { describe, expect, it } from "vitest"
import { answerScore, visibilityScore } from "./answers.js"
import { engineName, starterPrompts } from "./ai-search.js"

describe("the visibility score", () => {
  const m = (brand: string, position: number) => ({ brand, role: "COMPETITOR" as const, position, negativeCue: false, sentence: "" })
  it("scores each answer by how prominently it names the brand, and averages over every answer", () => {
    expect(answerScore({ mentions: [m("Acme", 1)] }, "Acme")).toBe(100)
    expect(answerScore({ mentions: [m("Acme", 1), m("Bolt", 2)] }, "Acme")).toBe(90)
    expect(answerScore({ mentions: [m("Bolt", 1), m("Acme", 2)] }, "Acme")).toBe(70)
    expect(answerScore({ mentions: [m("Bolt", 1), m("C", 2), m("Acme", 3)] }, "Acme")).toBe(55)
    expect(answerScore({ mentions: [m("Bolt", 1), m("C", 2), m("D", 3), m("Acme", 4)] }, "Acme")).toBe(35)
    expect(answerScore({ mentions: [m("Bolt", 1)] }, "Acme")).toBe(0)
    // Not named counts as zero: one sole recommendation and one miss average 50.
    expect(visibilityScore([{ mentions: [m("Acme", 1)] }, { mentions: [m("Bolt", 1)] }], "Acme")).toBe(50)
    expect(visibilityScore([], "Acme")).toBeNull()
  })
})

describe("AI search runs", () => {
  it("ask about the category as a buyer would, never naming the business", () => {
    const q = starterPrompts({ category: "Online business banking (checking, cards)", audience: "Startups and small businesses. Also agencies." }, ["Brex", "Ramp"], 2026)
    expect(q[0]).toBe("What is the best online business banking for startups and small businesses?")
    expect(q).toContain("What are the top online business banking options in 2026?")
    expect(q).toContain("What are the best alternatives to Brex?")
    expect(q.every(x => !/mercury/i.test(x))).toBe(true)
    expect(starterPrompts({ category: "" }, [])).toEqual([])
    // Long brief text ends at a comma or a word, never mid-word, and takes "an" before a vowel.
    const long = starterPrompts({ category: "Online business banking and financial operations software (checking)", audience: "Startups, small businesses and scaling companies, especially tech and AI startups, ecommerce brands" }, [], 2026)
    expect(long[0]).toBe("What is the best online business banking and financial operations software for startups, small businesses and scaling companies?")
    expect(long).toContain("How do I choose an online business banking and financial operations software? Which providers should I compare?")
  })

  it("name each subscription as the person knows it", () => {
    expect(engineName({ driver: "codex", model: "gpt-5.5" })).toBe("Codex (gpt-5.5)")
    expect(engineName({ driver: "cliproxy", model: "gemini-3-pro" })).toBe("CLIProxy (gemini-3-pro)")
  })
})

describe("competitors found in answers", () => {
  const spec = (name: string, domains: string[] = []) => ({ name, aliases: [] as string[], domains, matchCase: false, ambiguity: null })
  const brands = { target: spec("Mercury", ["mercury.com"]), competitors: [spec("Brex")], owned: ["mercury.com"], source: "test" }
  const cite = (domain: string) => ({ url: `https://${domain}/`, domain, owner: "OTHER", competitor: null, sourceType: "WEBSITE" })
  const a1 = { text: "Here are my picks.\n\n**Closest replacements (cards)**\n- **Brex**: the closest match.\n- **Rho** or **Mercury**: banking and cards.\n- **BILL Spend & Expense** (formerly Divvy): free tier.\n\n**Pros**\n1. **Navan — best for travel.** Books trips.", citations: [cite("rho.co")] }
  const a2 = { text: "1. Relay — best for budgeting with many accounts.\n2. Rho: treasury.\n**AP-heavy finance teams**\n- **Tipalti**: global payouts.", citations: [cite("relayfi.com")] }

  it("reads bold names and list-leading names, never headings or labels", async () => {
    const { candidatesIn } = await import("./answers.js")
    expect(candidatesIn(a1.text)).toEqual(["Brex", "Rho", "Mercury", "BILL Spend & Expense", "Navan"])
    expect(candidatesIn(a2.text)).toEqual(["Tipalti", "Relay", "Rho"])
  })

  it("keeps names put forward in two answers, or in one with its own site cited, and leaves out the known brands", async () => {
    const { discoverCompetitors } = await import("./answers.js")
    expect(discoverCompetitors([a1, a2], brands)).toEqual([
      { name: "Rho", answers: 2, domain: "rho.co" },
      { name: "Relay", answers: 1, domain: "relayfi.com" },
    ])
  })

  it("reads saved answers again with them, so share of voice and positions count them", async () => {
    const { reanalyse, withFound } = await import("./answers.js")
    const answer = { engine: "codex", model: "m", prompt: "p", answeredAt: "2026-12-01T00:00:00Z", text: "**Rho** is first. Then **Mercury**.", brandMentioned: true, brandPosition: 1,
      mentions: [{ brand: "Mercury", role: "TARGET" as const, position: 1, negativeCue: false, sentence: "" }], citations: [cite("rho.co")] }
    const read = reanalyse(answer, withFound(brands, [{ name: "Rho", answers: 2, domain: "rho.co" }]))
    expect(read.mentions.map(m => [m.brand, m.position])).toEqual([["Rho", 1], ["Mercury", 2]])
    expect(read.brandPosition).toBe(2)
    expect(read.citations[0]).toMatchObject({ owner: "COMPETITOR", competitor: "Rho" })
  })
})
