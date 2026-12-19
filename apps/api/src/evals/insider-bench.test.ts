import { describe, expect, it } from "vitest"
import { coveredPoints, graderPrompt, insiderPassages, meanCoverage, queryBlocked, urlBlocked, type BenchQuestion } from "./insider-bench.js"

const q = (id: string, question: string, answer: string, speaker = "Ana Rivera"): BenchQuestion => ({
  id, speaker, industry: "Food", channel: "Kitchen Talk Show", video_id: `vid${id}`, question, reference_answer: answer,
  rubric_points: [{ rubric_point: "Point one", grader_note: "Accept: one." }, { rubric_point: "Point two", grader_note: "Accept: two." }],
})
const ALL = [
  q("1", "Why do restaurants lose money on brunch?", "Brunch eats labour: eggs to order need two extra line cooks."),
  q("2", "How do suppliers set produce prices for restaurants?", "Produce suppliers price by the volume you commit to, not by the market; a restaurant that pays late pays more next season."),
  q("3", "Why do line cooks quit?", "Line cooks quit over the schedule, not pay: split shifts kill them.", "Ben Okafor"),
]

describe("InsiderBench helpers", () => {
  it("refuses searches that name the guest or a source video, as the post did", () => {
    expect(queryBlocked("Ana Rivera brunch labour", ALL[0]!)).toBe(true)
    expect(queryBlocked("rivera restaurant economics", ALL[0]!)).toBe(true)
    expect(queryBlocked("vid1 transcript", ALL[0]!)).toBe(true)
    expect(queryBlocked("why restaurants lose money on brunch", ALL[0]!)).toBe(false)
  })

  it("drops results from audio and video hosts, the podcast's own site and any source video", () => {
    expect(urlBlocked("https://www.youtube.com/watch?v=abc", ALL[0]!, ALL)).toBe(true)
    expect(urlBlocked("https://open.spotify.com/episode/x", ALL[0]!, ALL)).toBe(true)
    expect(urlBlocked("https://kitchentalkshow.com/episodes/12", ALL[0]!, ALL)).toBe(true)
    expect(urlBlocked("https://example.com/notes?ref=vid3", ALL[0]!, ALL)).toBe(true)
    expect(urlBlocked("https://www.restaurantbusinessonline.com/brunch", ALL[0]!, ALL)).toBe(false)
    expect(urlBlocked("not a url", ALL[0]!, ALL)).toBe(true)
  })

  it("offers the practitioner's other answers, never the one being asked, and nobody else's", () => {
    const found = insiderPassages(ALL[0]!, ALL, "restaurant brunch prices suppliers")
    expect(found.map(p => p.excerpt)).toEqual([ALL[1]!.reference_answer])
    expect(insiderPassages(ALL[0]!, ALL, "line cooks schedule")).toEqual([])
    expect(insiderPassages(ALL[0]!, ALL, "!!!")).toEqual([])
  })

  it("fills the post's grader prompt and asks for JSON", () => {
    const prompt = graderPrompt("Q: {question}\nRef: {guest_answer}\n{n_rub} items:\n{rubrics}\nAnswer: {model_response}", ALL[0]!, "My answer")
    expect(prompt).toContain("Q: Why do restaurants lose money on brunch?")
    expect(prompt).toContain("2 items:\n1. Point one\n   Accept: one.\n2. Point two")
    expect(prompt).toContain("Answer: My answer")
    expect(prompt).toMatch(/Return only JSON/)
  })

  it("counts a point only when the grader passed it with quotes that are really in the answer", () => {
    const answer = "Brunch needs two extra cooks for eggs to order. Suppliers reward commitment."
    const reply = `Here: {"results":[{"rubric_idx":1,"pass":true,"supporting_quotes":["two extra  cooks for eggs to order"]},
      {"rubric_idx":2,"pass":true,"supporting_quotes":["suppliers punish late payers"]},{"rubric_idx":7,"pass":true,"supporting_quotes":["Brunch"]}]}`
    expect(coveredPoints(reply, ALL[0]!, answer)).toEqual({ covered: [true, false], rejectedQuotes: 1 })
    expect(coveredPoints(`{"results":[{"rubric_idx":1,"pass":true,"supporting_quotes":[]}]}`, ALL[0]!, answer).covered).toEqual([false, false])
    expect(coveredPoints("no json", ALL[0]!, answer).covered).toEqual([false, false])
    expect(meanCoverage([{ covered: [true, false] }, { covered: [true, true, true, false] }])).toBeCloseTo(0.625)
    expect(meanCoverage([])).toBe(0)
  })
})
