// Improves the agent's harness (its instructions and tool descriptions, not the
// model) against the graded scenarios, one Propose–Probe–Compose step at a
// time:
//
//   1. Run the scenarios with the current harness (the baseline).
//   2. Propose: the model reads what failed, and the lessons from earlier runs,
//      and suggests up to --k small additions: a line for the instructions or
//      a sentence for one tool's description.
//   3. Probe: run every scenario again with each addition on its own.
//   4. Compose: keep the additions that pass more scenarios and fail none that
//      passed before; run them together once more and keep the set if it holds.
//   5. Record lessons (what helped, what broke something) in
//      src/evals/harness-lessons.md, which the next run's proposals start from.
//
// It only ever adds guidance; it never removes or rewrites what is there.
// With --apply the kept additions are written to src/agent-harness-additions.ts
// for a person to review as a code change; without it nothing in the repository
// changes except the lessons file. Every run is a paid model run:
// (1 + k + 1) × scenarios conversations plus one proposal call.
//
//   pnpm --filter @openrecord/api eval:improve
//   pnpm --filter @openrecord/api eval:improve -- --k 3 --scenario <id> --apply
//   pnpm --filter @openrecord/api eval:improve -- --instance <id> --model <m> [--email you@x]
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Layer, ManagedRuntime, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import type { HarnessSelection } from "@openrecord/contracts"
import { AGENT_SYSTEM, agentDeclarations, runConversation } from "../src/agent.js"
import { commandTools } from "../src/agent-execution-policy.js"
import { memoryJournal } from "../src/agent-run.js"
import { configuredAgentModel, type AgentModel } from "../src/agent-model.js"
import { HARNESS_ADDITIONS, type HarnessAdditions } from "../src/agent-harness-additions.js"
import { harnessModel } from "../src/harness-model.js"
import type { ToolDeclaration } from "../src/agent-registry.js"
import type { AgentToolResult } from "../src/agent-tools.js"
import { SCENARIOS, grade, type Scenario } from "../src/evals/scenarios.js"
import { composeAdditions, parseEdits, proposalPrompt, verdict, type Edit, type Score } from "../src/evals/harness-improve.js"

const here = dirname(fileURLToPath(import.meta.url))
const LESSONS = join(here, "../src/evals/harness-lessons.md")
const ADDITIONS = join(here, "../src/agent-harness-additions.ts")
const args = process.argv.slice(2)
const flag = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const all = (name: string) => args.flatMap((a, i) => a === `--${name}` && args[i + 1] ? [args[i + 1]!] : [])
const email = flag("email") ?? "demo@northstar.test"
const k = Math.max(1, Math.min(6, Number(flag("k") ?? 3)))

const notConnected = (tool: string): AgentToolResult => tool.startsWith("propose_") || tool.startsWith("draft_") || tool.startsWith("prepare_")
  ? { summary: "Not saved: this evaluation saves nothing", citations: [], data: { status: "EVALUATION", note: "Say what you would save; nothing is saved here." } }
  : { summary: "No data for this in the evaluation", citations: [], data: { status: "NOT_CONNECTED", recovery: "Treat as unknown, not zero." } }

const db = () => {
  const url = process.env["DATABASE_URL"]
  if (!url) throw new Error("DATABASE_URL is required to use a subscription")
  return PgClient.layer({ url: Redacted.make(url) })
}
const scopeFor = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const row = (yield* sql`SELECT u.id AS user_id, au.account_id FROM users u JOIN account_users au ON au.user_id = u.id WHERE lower(u.email) = lower(${email}) LIMIT 1`)[0]
  if (!row) return yield* Effect.fail(new Error(`No user ${email}`))
  return { accountId: String(row["account_id"]), userId: String(row["user_id"]), businessId: null }
})

/** The harness under test: the base instructions and tools with `extra` additions on top of what is already kept. */
const harnessWith = (extra: HarnessAdditions) => {
  const system = extra.system.length ? `${AGENT_SYSTEM}\n${extra.system.map(l => `- ${l}`).join("\n")}` : AGENT_SYSTEM
  const tools: ReadonlyArray<ToolDeclaration> = agentDeclarations.map(t => extra.tools[t.name] ? { ...t, description: `${t.description} ${extra.tools[t.name]}` } : t)
  return { system, tools }
}

const main = async () => {
  const instance = flag("instance"), modelId = flag("model")
  const runtime = ManagedRuntime.make((instance ? db() : Layer.succeed(SqlClient.SqlClient, undefined as never)) as Layer.Layer<SqlClient.SqlClient, unknown>)
  const { model, label } = await runtime.runPromise(Effect.gen(function*() {
    if (!instance) { const m = yield* configuredAgentModel; return { model: m.invoke as AgentModel, label: `${m.provider}:${m.requestedModel}` } }
    if (!modelId) return yield* Effect.fail(new Error("--model is required with --instance"))
    const selection: HarnessSelection = { instanceId: instance, model: modelId }
    const m = yield* harnessModel(yield* scopeFor, selection)
    return { model: m.invoke as AgentModel, label: `${m.provider}:${m.requestedModel}` }
  }))
  const picked: ReadonlyArray<Scenario> = all("scenario").length ? SCENARIOS.filter(s => all("scenario").includes(s.id)) : SCENARIOS

  const runAll = async (name: string, extra: HarnessAdditions): Promise<Score> => {
    const h = harnessWith(extra)
    const results: Score["results"] = {}
    for (const s of picked) {
      const tools: string[] = [], calls: Array<{ tool: string; args: unknown }> = []
      const { journal } = memoryJournal()
      const run = await runtime.runPromise(runConversation({ message: s.message, history: [], model, journal, system: h.system, tools: commandTools(s.message, h.tools),
        dispatch: (tool, a) => Effect.sync(() => { tools.push(tool); calls.push({ tool, args: a }); const e = s.evidence[tool]; return typeof e === "function" ? e(a) : e ?? notConnected(tool) }) }).pipe(Effect.either))
      const g = run._tag === "Right" ? grade(s, run.right.reply, tools, calls) : { id: s.id, passed: false, failed: ["model did not answer"], checks: s.checks.length }
      const passed = g.passed && run._tag === "Right" && run.right.outcome === "ANSWERED"
      results[s.id] = { passed, failed: passed ? [] : [...g.failed, ...(run._tag === "Right" && run.right.outcome !== "ANSWERED" ? ["run ended with gaps"] : [])], reply: run._tag === "Right" ? run.right.reply.slice(0, 1200) : "", tools }
    }
    const passes = Object.values(results).filter(r => r.passed).length
    console.log(`${name.padEnd(28)} ${passes}/${picked.length} passed`)
    return { name, passes, results }
  }

  console.log(`Improving the harness on ${label} against ${picked.length} scenarios, ${k} proposals\n`)
  const baseline = await runAll("baseline", { system: [], tools: {} })
  const failing = picked.filter(s => !baseline.results[s.id]!.passed)
  if (!failing.length) { console.log("\nEvery scenario passes; nothing to improve."); await runtime.dispose(); return }

  // Propose.
  const lessons = existsSync(LESSONS) ? readFileSync(LESSONS, "utf8") : ""
  const prompt = proposalPrompt({ k, lessons, current: HARNESS_ADDITIONS, failing: failing.map(s => ({ id: s.id, message: s.message, ...baseline.results[s.id]! })),
    tools: agentDeclarations.map(t => t.name) })
  const answer = await runtime.runPromise(model({ contents: [{ role: "user", parts: [{ text: prompt }] }], tools: [], system: "You improve an AI agent's instructions. Answer with JSON only." }))
  const text = (answer.candidates?.[0]?.content?.parts ?? []).map(p => ("text" in p ? p.text : "") ?? "").join("")
  const edits: Edit[] = parseEdits(text, agentDeclarations.map(t => t.name)).slice(0, k)
  if (!edits.length) { console.log("\nThe model proposed no usable edits."); await runtime.dispose(); return }

  // Probe each edit alone, then compose the ones that help without breaking anything.
  const probes: Array<{ edit: Edit; score: Score }> = []
  for (const [i, edit] of edits.entries()) probes.push({ edit, score: await runAll(`edit ${i + 1} (${edit.target})`, composeAdditions({ system: [], tools: {} }, [edit])) })
  const judged = probes.map(p => ({ ...p, ...verdict(baseline, p.score) }))
  const kept = judged.filter(p => p.keep).map(p => p.edit)
  let final: Score | null = null, adopted: Edit[] = []
  if (kept.length) {
    final = kept.length === 1 ? judged.find(p => p.keep)!.score : await runAll("composed", composeAdditions({ system: [], tools: {} }, kept))
    const best = Math.max(...judged.filter(p => p.keep).map(p => p.score.passes))
    adopted = verdict(baseline, final).keep && final.passes >= best ? kept : [judged.filter(p => p.keep).sort((a, b) => b.score.passes - a.score.passes)[0]!.edit]
  }

  // Lessons for the next run, and the report.
  const day = new Date().toISOString().slice(0, 10)
  const lines = judged.map(p => `- ${day} ${label}: ${p.keep ? "KEPT" : "DROPPED"} ${p.edit.target === "system" ? "instruction" : `note on ${p.edit.target}`}: "${p.edit.text}" (${p.gained.length ? `fixed ${p.gained.join(", ")}` : "fixed nothing"}${p.lost.length ? `; broke ${p.lost.join(", ")}` : ""}). Why it was tried: ${p.edit.why}`)
  writeFileSync(LESSONS, `${lessons.trimEnd() || "# Harness lessons\n\nWhat earlier `eval:improve` runs learned. Proposals read this first: repeat what was kept, avoid what broke scenarios."}\n\n${lines.join("\n")}\n`)
  const dir = join(homedir(), ".openrecord", "evals")
  mkdirSync(dir, { recursive: true })
  const report = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-improve-${label.replace(/[^a-z0-9._-]+/gi, "_")}.json`)
  writeFileSync(report, JSON.stringify({ model: label, at: new Date().toISOString(), baseline, probes: judged, final, adopted }, null, 2))

  console.log(`\nBaseline ${baseline.passes}/${picked.length}${final ? `, with the kept additions ${final.passes}/${picked.length}` : ""}. ${adopted.length} addition${adopted.length === 1 ? "" : "s"} kept.`)
  for (const e of adopted) console.log(`  + ${e.target === "system" ? "instructions" : e.target}: ${e.text}`)
  if (adopted.length && args.includes("--apply")) {
    const next = composeAdditions(HARNESS_ADDITIONS, adopted)
    const source = readFileSync(ADDITIONS, "utf8")
    const start = source.indexOf("export const HARNESS_ADDITIONS: HarnessAdditions = {"), end = source.indexOf("\n}\n", start)
    writeFileSync(ADDITIONS, `${source.slice(0, start)}export const HARNESS_ADDITIONS: HarnessAdditions = {\n  system: ${JSON.stringify(next.system, null, 2).replace(/\n/g, "\n  ")},\n  tools: ${JSON.stringify(next.tools, null, 2).replace(/\n/g, "\n  ")},${source.slice(end)}`)
    console.log(`\nWritten to ${ADDITIONS}. Review the diff, run pnpm eval once more, and commit it if it holds.`)
  } else if (adopted.length) console.log("\nRun again with --apply to write them into the harness for review.")
  console.log(`Lessons: ${LESSONS}\nReport: ${report}`)
  await runtime.dispose()
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1 })
