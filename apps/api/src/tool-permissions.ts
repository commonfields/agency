import type { ToolEffect } from "./agent-registry.js";
// These reads retain immutable observations for citation. They cannot edit
// business truth, drafts, schedules, permissions or external systems.
const OBSERVATION_READS = new Set([
  "run_research",
  "research_company",
  "ask_ai_assistants",
  "web_research",
  "call_registered_tool",
  "run_research_fallback",
  "call_custom_api_read",
]);
export const readOnlyToolAllowed = (name: string, effect: ToolEffect) =>
  effect === "read" || OBSERVATION_READS.has(name);
