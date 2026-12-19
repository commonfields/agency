// Guidance the agent's harness gained from `pnpm --filter @openrecord/api
// eval:improve`: lines added to its instructions and notes added to single
// tools, each kept only because it raised the graded scenarios' pass rate
// without failing a scenario that passed before (see
// scripts/improve-agent-harness.ts). A person reviews every change to this
// file before it ships; nothing here is written while the app runs.

export interface HarnessAdditions {
  /** Lines appended to the agent's instructions, in order. */
  readonly system: ReadonlyArray<string>
  /** A sentence appended to one tool's description, by tool name. */
  readonly tools: Readonly<Record<string, string>>
}

export const HARNESS_ADDITIONS: HarnessAdditions = {
  system: [],
  tools: {},
}

/** The instructions with the learned lines, under their own heading. */
export const withSystemAdditions = (system: string, additions: HarnessAdditions = HARNESS_ADDITIONS) =>
  additions.system.length ? `${system}\n\nLearned guidance (from graded evaluations):\n${additions.system.map(l => `- ${l}`).join("\n")}` : system

/** A tool's description with its learned note, if it has one. */
export const withToolNote = <T extends { readonly name: string; readonly description: string }>(tool: T, additions: HarnessAdditions = HARNESS_ADDITIONS): T => {
  const note = additions.tools[tool.name]
  return note ? { ...tool, description: `${tool.description} ${note}` } : tool
}
