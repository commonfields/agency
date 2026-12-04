// The learned half of the decision engine: what earlier turns of this account
// actually needed, used to decide a new turn before any model is asked.
//
// Each finished run is an example: the person's words, the tools the model
// called, and the ones it called on its first step. A new request is compared
// with them by its words (TF-IDF cosine), and its closest examples vote: a
// tool's chance of being needed is the similarity-weighted share of
// neighbours that used it. The turn then declares the tools likely enough to
// be needed (and a small core), and reads before the first model step the
// input-free reads most neighbours opened with. No model call, a few
// milliseconds, and it improves as the account works.
//
// When the closest examples are not close, or there are too few of them, the
// decision falls back to the hand-written rules (agent-decision.ts). It only
// ever narrows the tools a turn may use; every other tool stays reachable
// through tool_details, and dispatch checks every call as before.
import { tokens } from "./research/catalog.js"

export interface Example { readonly text: string; readonly tools: ReadonlyArray<string>; readonly first: ReadonlyArray<string> }
export interface LearnedModel {
  readonly size: number
  readonly idf: ReadonlyMap<string, number>
  readonly vectors: ReadonlyArray<{ readonly v: ReadonlyMap<string, number>; readonly tools: ReadonlySet<string>; readonly first: ReadonlySet<string> }>
}
export interface LearnedDecision {
  /** Each tool's estimated chance of being called this turn, highest first. */
  readonly need: ReadonlyArray<{ readonly tool: string; readonly p: number }>
  /** The same for the model's first step: what to read before it. */
  readonly opening: ReadonlyArray<{ readonly tool: string; readonly p: number }>
  /** How close the nearest example is (0 to 1): below MIN_SIMILARITY the rules decide. */
  readonly confidence: number
}

const K = 12
export const MIN_EXAMPLES = 30
export const MIN_SIMILARITY = 0.18

const vectorOf = (text: string, idf: ReadonlyMap<string, number>) => {
  const tf = new Map<string, number>()
  for (const t of tokens(text)) tf.set(t, (tf.get(t) ?? 0) + 1)
  const v = new Map<string, number>()
  let norm = 0
  for (const [t, n] of tf) { const w = (1 + Math.log(n)) * (idf.get(t) ?? 0); if (w > 0) { v.set(t, w); norm += w * w } }
  norm = Math.sqrt(norm) || 1
  for (const [t, w] of v) v.set(t, w / norm)
  return v
}
const cosine = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) => {
  let s = 0
  const [small, large] = a.size < b.size ? [a, b] : [b, a]
  for (const [t, w] of small) s += w * (large.get(t) ?? 0)
  return s
}

export const train = (examples: ReadonlyArray<Example>): LearnedModel => {
  const df = new Map<string, number>()
  for (const e of examples) for (const t of new Set(tokens(e.text))) df.set(t, (df.get(t) ?? 0) + 1)
  const idf = new Map([...df].map(([t, n]) => [t, Math.log((examples.length + 1) / (n + 1)) + 1]))
  return { size: examples.length, idf, vectors: examples.map(e => ({ v: vectorOf(e.text, idf), tools: new Set(e.tools), first: new Set(e.first) })) }
}

export const predict = (model: LearnedModel, text: string): LearnedDecision => {
  const q = vectorOf(text, model.idf)
  const near = model.vectors.map(x => ({ x, s: cosine(q, x.v) })).filter(n => n.s > 0).sort((a, b) => b.s - a.s).slice(0, K)
  const total = near.reduce((n, x) => n + x.s, 0) || 1
  const share = (pick: (x: LearnedModel["vectors"][number]) => ReadonlySet<string>) => {
    const p = new Map<string, number>()
    for (const { x, s } of near) for (const t of pick(x)) p.set(t, (p.get(t) ?? 0) + s / total)
    return [...p].map(([tool, v]) => ({ tool, p: Math.round(v * 1000) / 1000 })).sort((a, b) => b.p - a.p || a.tool.localeCompare(b.tool))
  }
  return { need: share(x => x.tools), opening: share(x => x.first), confidence: Math.round((near[0]?.s ?? 0) * 1000) / 1000 }
}

/** Learned choices for a turn: the tools to declare and the reads to run first, or null to let the rules decide. */
export const learnedChoice = (model: LearnedModel | null, text: string, opts: { readonly light: ReadonlySet<string>; readonly available: ReadonlySet<string>; readonly maxTools?: number; readonly maxPrefetch?: number; readonly minNeed?: number }) => {
  if (!model || model.size < MIN_EXAMPLES) return null
  const d = predict(model, text)
  if (d.confidence < MIN_SIMILARITY) return null
  const tools = d.need.filter(n => n.p >= (opts.minNeed ?? 0.12) && opts.available.has(n.tool)).slice(0, opts.maxTools ?? 28).map(n => n.tool)
  const prefetch = d.opening.filter(n => n.p >= 0.5 && opts.light.has(n.tool) && opts.available.has(n.tool)).slice(0, opts.maxPrefetch ?? 4).map(n => n.tool)
  return { tools, prefetch, confidence: d.confidence }
}
