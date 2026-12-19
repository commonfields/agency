// The parts of `eval:improve` (scripts/improve-agent-harness.ts) that need no
// model: the proposal prompt, reading the model's edits, judging an edit
// against the baseline, and composing kept edits into harness additions.
import type { HarnessAdditions } from "../agent-harness-additions.js"

/** One proposed addition: a line for the instructions ("system") or a sentence for one tool's description (its name). */
export interface Edit { readonly target: string; readonly text: string; readonly why: string }
export interface ScenarioResult { readonly passed: boolean; readonly failed: ReadonlyArray<string>; readonly reply: string; readonly tools: ReadonlyArray<string> }
export interface Score { readonly name: string; readonly passes: number; readonly results: Record<string, ScenarioResult> }

const MAX_TEXT = 300

export const proposalPrompt = (input: {
  readonly k: number; readonly lessons: string; readonly current: HarnessAdditions; readonly tools: ReadonlyArray<string>
  readonly failing: ReadonlyArray<{ readonly id: string; readonly message: string } & ScenarioResult>
}) => [
  `An AI marketing agent failed these graded scenarios. Propose up to ${input.k} small ADDITIONS to its harness that would make it pass them without changing how it behaves elsewhere.`,
  "Each addition is either one line appended to the agent's instructions (target \"system\") or one sentence appended to one tool's description (target: the tool's exact name).",
  "Rules: add guidance, never remove or contradict the existing rules about evidence, approval and untrusted content. Be general: name the behaviour, not the scenario. At most 300 characters each. Different additions should try different ideas, so each can be tested on its own.",
  `Answer with JSON only: {"edits":[{"target":"system","text":"...","why":"which failures this addresses"}]}`,
  "",
  "Failed scenarios (what the person asked, which checks failed, what the agent called, and the start of its answer):",
  ...input.failing.map(f => `- ${f.id}: "${f.message.slice(0, 300)}"\n  failed: ${f.failed.join("; ")}\n  tools called: ${f.tools.join(", ") || "none"}\n  answer: ${f.reply.slice(0, 600).replace(/\s+/g, " ")}`),
  "",
  `Tool names you may target: ${input.tools.join(", ")}`,
  input.current.system.length || Object.keys(input.current.tools).length ? `Already added in earlier runs (do not repeat): ${JSON.stringify(input.current)}` : "",
  input.lessons ? `Lessons from earlier runs (repeat what was kept, avoid what broke scenarios):\n${input.lessons.slice(-6000)}` : "",
].filter(Boolean).join("\n")

/** The model's edits, kept only when well-formed, short, and aimed at the instructions or a real tool. */
export const parseEdits = (text: string, tools: ReadonlyArray<string>): Edit[] => {
  const json = text.match(/\{[\s\S]*\}/)?.[0]
  if (!json) return []
  let parsed: unknown
  try { parsed = JSON.parse(json) } catch { return [] }
  const list = (parsed as { edits?: unknown }).edits
  if (!Array.isArray(list)) return []
  const seen = new Set<string>()
  return list.flatMap(raw => {
    const e = raw as Record<string, unknown>
    const target = typeof e["target"] === "string" ? e["target"].trim() : "", body = typeof e["text"] === "string" ? e["text"].replace(/\s+/g, " ").trim() : ""
    if (!body || body.length > MAX_TEXT || (target !== "system" && !tools.includes(target)) || seen.has(body.toLowerCase())) return []
    seen.add(body.toLowerCase())
    return [{ target, text: body, why: typeof e["why"] === "string" ? e["why"].replace(/\s+/g, " ").trim().slice(0, 300) : "" }]
  })
}

/** An edit is kept when it passes more scenarios than the baseline and fails none the baseline passed. */
export const verdict = (baseline: Score, candidate: Score) => {
  const ids = Object.keys(baseline.results)
  const gained = ids.filter(id => !baseline.results[id]!.passed && candidate.results[id]?.passed)
  const lost = ids.filter(id => baseline.results[id]!.passed && !candidate.results[id]?.passed)
  return { gained, lost, keep: gained.length > 0 && lost.length === 0 }
}

/** `base` with the edits added: instruction lines in order, and one note per tool (a later edit's note joins an earlier one). */
export const composeAdditions = (base: HarnessAdditions, edits: ReadonlyArray<Edit>): HarnessAdditions => {
  const system = [...base.system], tools: Record<string, string> = { ...base.tools }
  for (const e of edits) {
    if (e.target === "system") { if (!system.includes(e.text)) system.push(e.text) }
    else tools[e.target] = tools[e.target] && !tools[e.target]!.includes(e.text) ? `${tools[e.target]} ${e.text}` : tools[e.target] ?? e.text
  }
  return { system, tools }
}
