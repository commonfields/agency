// InsiderBench (Tony Chen, "LLM's Outsider Blindness", November 2026; data
// CC-BY-4.0 at huggingface.co/datasets/tonychenxyz/outsider-blindness): 500
// questions about how work really goes in 20 industries, each graded on the
// three or four points the practitioner made. Frontier models cover under
// half of them, and web search barely helps: the knowledge was never written
// down where search finds it.
//
// We run it through OpenRecord's own agent to measure two things:
//   outsider  the question alone, as the post ran it;
//   insider   the same, with the practitioner's answers to their *other*
//             questions available through search_insider_knowledge, as the
//             team's shared material would be. The question's own answer is
//             never included.
// The lift between the two is what the insider tools are worth.
//
// These helpers are pure so they can be tested; scripts/run-insider-bench.ts
// runs the model. The dataset is downloaded at run time, never committed.
import { searchTerms } from "../insider-knowledge.js"

export interface RubricPoint { readonly rubric_point: string; readonly grader_note: string }
export interface BenchQuestion {
  readonly id: string; readonly speaker: string; readonly industry: string; readonly channel: string; readonly video_id: string
  readonly question: string; readonly reference_answer: string; readonly rubric_points: ReadonlyArray<RubricPoint>
}

export const parseQuestions = (jsonl: string): BenchQuestion[] =>
  jsonl.split("\n").filter(l => l.trim()).map(l => JSON.parse(l) as BenchQuestion)

// ---------------------------------------------------------------- search blocking
// The post blocked 122 domains (video and audio hosts, transcript sites, each
// podcast's own site), the 100 source videos and any search naming the guest.
// The list was not published; this approximates it, plus the benchmark itself.
export const BLOCKED_DOMAINS = [
  "youtube.com", "youtu.be", "youtube-nocookie.com", "spotify.com", "podcasts.apple.com", "music.apple.com", "podcasts.google.com", "overcast.fm",
  "pocketcasts.com", "castbox.fm", "podbean.com", "buzzsprout.com", "simplecast.com", "transistor.fm", "libsyn.com", "megaphone.fm", "acast.com",
  "iheart.com", "podchaser.com", "listennotes.com", "player.fm", "podscripts.co", "podcasts.musixmatch.com", "rss.com", "audible.com",
  "snipd.com", "glasp.co", "recall.it", "readwise.io", "substack.com", "tonychen.xyz", "huggingface.co",
]
const host = (url: string) => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, "") } catch { return "" } }
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "")
const nameTokens = (name: string) => name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 3)

/** A search that names the guest or a source video is refused, as in the post. */
export const queryBlocked = (query: string, q: BenchQuestion): boolean => {
  const words = new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u))
  const surname = nameTokens(q.speaker).at(-1)
  return (surname !== undefined && words.has(surname)) || squash(query).includes(squash(q.speaker)) || query.includes(q.video_id)
}

/** A result from a blocked host, the podcast's own site, or naming any source video, is dropped. */
export const urlBlocked = (url: string, q: BenchQuestion, all: ReadonlyArray<BenchQuestion>): boolean => {
  const h = host(url)
  if (!h || BLOCKED_DOMAINS.some(d => h === d || h.endsWith(`.${d}`))) return true
  const channel = squash(q.channel)
  if (channel.length >= 5 && squash(h).includes(channel)) return true
  if (nameTokens(q.channel).some(t => t.length >= 5 && h.includes(t))) return true
  return all.some(x => url.includes(x.video_id))
}

// ---------------------------------------------------------------- insider material

export interface BenchPassage { readonly title: string; readonly excerpt: string; readonly score: number }

/**
 * The practitioner's answers to their other questions, ranked by the words
 * they share with the query: what the team's shared material would hold.
 * The question being asked is never among them.
 */
export const insiderPassages = (q: BenchQuestion, all: ReadonlyArray<BenchQuestion>, query: string, limit = 3): BenchPassage[] => {
  const terms = searchTerms(query)
  if (!terms.length) return []
  return all
    .filter(x => x.speaker === q.speaker && x.id !== q.id)
    .map(x => {
      const words = searchTerms(x.reference_answer)
      const score = terms.reduce((n, t) => n + words.filter(w => w === t).length, 0)
      return { title: `Interview notes: ${x.question}`, excerpt: x.reference_answer, score }
    })
    .filter(p => p.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
}

// ---------------------------------------------------------------- grading

const OUTPUT = `

Return only JSON, no prose: {"results":[{"rubric_idx":1,"pass":true,"supporting_quotes":["exact quote"],"reason":"one sentence"}]}`

/** The post's grader prompt for one answer, with the output format it was run with. */
export const graderPrompt = (template: string, q: BenchQuestion, answer: string) => template
  .replaceAll("{question}", q.question)
  .replaceAll("{guest_answer}", q.reference_answer)
  .replaceAll("{n_rub}", String(q.rubric_points.length))
  .replaceAll("{rubrics}", q.rubric_points.map((r, i) => `${i + 1}. ${r.rubric_point}\n   ${r.grader_note}`).join("\n"))
  .replaceAll("{model_response}", answer) + OUTPUT

const flat = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, "\"").replace(/\s+/g, " ").trim().toLowerCase()

/**
 * The points an answer covers. A point counts only when the grader passed it
 * and every quote it gave is really in the answer, as the post checked.
 */
export const coveredPoints = (graderReply: string, q: BenchQuestion, answer: string): { covered: boolean[]; rejectedQuotes: number } => {
  const n = q.rubric_points.length
  const covered = Array.from({ length: n }, () => false)
  const json = /\{[\s\S]*\}/.exec(graderReply)?.[0]
  if (!json) return { covered, rejectedQuotes: 0 }
  let parsed: { results?: Array<{ rubric_idx?: unknown; pass?: unknown; supporting_quotes?: unknown }> }
  try { parsed = JSON.parse(json) } catch { return { covered, rejectedQuotes: 0 } }
  const text = flat(answer)
  let rejectedQuotes = 0
  for (const r of parsed.results ?? []) {
    const i = Number(r.rubric_idx) - 1
    if (!Number.isInteger(i) || i < 0 || i >= n || r.pass !== true) continue
    const quotes = Array.isArray(r.supporting_quotes) ? r.supporting_quotes.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : []
    const real = quotes.length > 0 && quotes.every(x => text.includes(flat(x)))
    if (!real) rejectedQuotes++
    covered[i] = real
  }
  return { covered, rejectedQuotes }
}

/** The post's score: the mean over questions of the share of points covered. */
export const meanCoverage = (rows: ReadonlyArray<{ readonly covered: ReadonlyArray<boolean> }>) =>
  rows.length ? rows.reduce((sum, r) => sum + (r.covered.length ? r.covered.filter(Boolean).length / r.covered.length : 0), 0) / rows.length : 0
