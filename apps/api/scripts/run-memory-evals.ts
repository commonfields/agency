// Runs the memory.extract eval suite on one or more models side by side, and
// can assign the winner to the process for one account member.
//
//   pnpm --filter @openrecord/api eval:memory                                       the hosted model
//   DATABASE_URL=… pnpm --filter @openrecord/api eval:memory -- --model hosted --model <instanceId>:<model> [--email you@x]
//   DATABASE_URL=… pnpm --filter @openrecord/api eval:memory -- --model <instanceId>:<model> --assign [--email you@x]
//   DATABASE_URL=… pnpm --filter @openrecord/api eval:memory -- --show | --clear [--email you@x]
//   options: --case <id> (repeatable), --repeat <n> (up to 5; a case passes only when every repeat passes), --min <0..1>
//
// Subscriptions run through the member's bridge, which must be online. Each
// case is one small model call; nothing is saved to memory. --assign takes
// exactly one model and the whole suite, and the server-side gate
// (agent-process-models.ts) refuses it below the required pass rate. A report
// is written to ~/.openrecord/evals/. Exits 1 when any model is below --min.
import { mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, ManagedRuntime, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import { configuredAgentModel, type AgentModel } from "../src/agent-model.js"
import { harnessModel } from "../src/harness-model.js"
import { EXTRACTION_SYSTEM, extractionPrompt } from "../src/memory-extraction.js"
import { MEMORY_CASES, MEMORY_SUITE, MEMORY_SUITE_VERSION, gradeMemoryCase, relatedNotes } from "../src/evals/memory-extraction-suite.js"
import { PROCESS_GATES, assignProcessModel, clearProcessModel, listProcessModels, type ProcessModel } from "../src/agent-process-models.js"

const args = process.argv.slice(2)
const flag = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const all = (name: string) => args.flatMap((a, i) => a === `--${name}` && args[i + 1] ? [args[i + 1]!] : [])
const email = flag("email") ?? "demo@northstar.test"
const PROCESS = "memory.extract"

const parseModel = (raw: string): ProcessModel => {
  if (raw === "hosted") return "hosted"
  const at = raw.indexOf(":")
  if (at <= 0) throw new Error(`--model ${raw}: use "hosted" or <instanceId>:<model>`)
  return { instanceId: raw.slice(0, at), model: raw.slice(at + 1) }
}
const usesDb = (models: ReadonlyArray<ProcessModel>) => models.some(m => m !== "hosted") || args.includes("--assign") || args.includes("--show") || args.includes("--clear")

const db = () => {
  const url = process.env["DATABASE_URL"]
  if (!url) throw new Error("DATABASE_URL is required for subscriptions, --assign, --show and --clear")
  return PgClient.layer({ url: Redacted.make(url) })
}
const memberFor = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const row = (yield* sql`SELECT u.id AS user_id, au.account_id FROM users u JOIN account_users au ON au.user_id = u.id WHERE lower(u.email) = lower(${email}) LIMIT 1`)[0]
  if (!row) return yield* Effect.fail(new Error(`No user ${email}`))
  return { accountId: String(row["account_id"]), userId: String(row["user_id"]) }
})

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : 0 }

const main = async () => {
  const models = (all("model").length ? all("model") : ["hosted"]).map(parseModel)
  const runtime = ManagedRuntime.make((usesDb(models) ? db() : Layer.succeed(SqlClient.SqlClient, undefined as never)) as Layer.Layer<SqlClient.SqlClient, unknown>)
  try {
    if (args.includes("--show") || args.includes("--clear")) {
      const member = await runtime.runPromise(memberFor)
      if (args.includes("--clear")) { await runtime.runPromise(clearProcessModel(member, PROCESS)); console.log(`${PROCESS} uses the turn's model again for ${email}`) }
      for (const r of await runtime.runPromise(listProcessModels(member)))
        console.log(`${r.process.padEnd(16)} ${r.model === "hosted" ? "hosted" : `${r.model.instanceId}:${r.model.model}`}  ${r.evidence.passed}/${r.evidence.total} on v${r.evidence.version}${r.current ? "" : "  (stale: re-run the eval)"}`)
      return
    }
    if (args.includes("--assign") && models.length !== 1) throw new Error("--assign takes exactly one --model")

    const picked = all("case").length ? MEMORY_CASES.filter(c => all("case").includes(c.id)) : MEMORY_CASES
    const repeat = Math.max(1, Math.min(5, Number(flag("repeat") ?? 1)))
    const member = usesDb(models) ? await runtime.runPromise(memberFor) : undefined
    const results: Array<{ label: string; model: ProcessModel; rows: Array<{ id: string; passed: boolean; failed: string[]; reply: string; ms: number }> }> = []

    for (const m of models) {
      const built = await runtime.runPromise(Effect.gen(function*() {
        if (m === "hosted") { const h = yield* configuredAgentModel; return { invoke: h.invoke as AgentModel, label: `${h.provider}:${h.requestedModel}` } }
        const h = yield* harnessModel({ ...member!, businessId: null }, m)
        return { invoke: h.invoke as AgentModel, label: `${h.provider}:${h.requestedModel}` }
      }))
      console.log(`Running ${picked.length} case${picked.length === 1 ? "" : "s"}${repeat > 1 ? ` × ${repeat}` : ""} on ${built.label}`)
      const rows: typeof results[number]["rows"] = []
      for (const c of picked) {
        const failed: string[] = []
        let reply = "", ms = 0
        for (let n = 0; n < repeat; n++) {
          const started = Date.now()
          const out = await runtime.runPromise(built.invoke({ contents: [{ role: "user", parts: [{ text: extractionPrompt(c.message, relatedNotes(c)) }] }], tools: [], system: EXTRACTION_SYSTEM }).pipe(Effect.either))
          ms = Date.now() - started
          reply = out._tag === "Right" ? (out.right.candidates[0]?.content.parts ?? []).map(p => p.text ?? "").join("") : ""
          const g = out._tag === "Right" ? gradeMemoryCase(c, reply) : { failed: [`model error: ${out.left.reason}`] }
          for (const f of g.failed) if (!failed.includes(f)) failed.push(f)
        }
        rows.push({ id: c.id, passed: failed.length === 0, failed, reply, ms })
        console.log(`  ${failed.length ? "FAIL" : "PASS"}  ${c.id.padEnd(24)} ${failed.join("; ")}`)
      }
      results.push({ label: built.label, model: m, rows })
    }

    console.log(`\n${"case".padEnd(24)} ${results.map(r => r.label.slice(0, 22).padEnd(23)).join("")}`)
    for (const c of picked) console.log(`${c.id.padEnd(24)} ${results.map(r => (r.rows.find(x => x.id === c.id)?.passed ? "pass" : "FAIL").padEnd(23)).join("")}`)
    console.log(`${"passed".padEnd(24)} ${results.map(r => `${r.rows.filter(x => x.passed).length}/${r.rows.length}`.padEnd(23)).join("")}`)
    console.log(`${"median ms".padEnd(24)} ${results.map(r => String(median(r.rows.map(x => x.ms))).padEnd(23)).join("")}`)

    const ranAt = new Date().toISOString()
    const dir = join(homedir(), ".openrecord", "evals")
    mkdirSync(dir, { recursive: true })
    const file = join(dir, `memory-extract-${ranAt.replace(/[:.]/g, "-")}.json`)
    writeFileSync(file, JSON.stringify({ suite: MEMORY_SUITE, version: MEMORY_SUITE_VERSION, ranAt, repeat, results }, null, 2))
    console.log(`\nReport: ${file}`)

    if (args.includes("--assign")) {
      const r = results[0]!
      const evidence = { suite: MEMORY_SUITE, version: MEMORY_SUITE_VERSION, passed: r.rows.filter(x => x.passed).length, total: r.rows.length, label: r.label, ranAt }
      const assigned = await runtime.runPromise(assignProcessModel(member!, PROCESS, r.model, evidence).pipe(Effect.either))
      if (assigned._tag === "Left") {
        const gate = PROCESS_GATES[PROCESS]
        console.log(`Not assigned: ${"reason" in assigned.left ? assigned.left.reason : "error"}${"detail" in assigned.left && assigned.left.detail ? ` (${assigned.left.detail})` : ""}. The gate needs all ${gate.cases} cases and ${Math.round(gate.minPassRate * 100)}%.`)
        process.exitCode = 1
      } else console.log(`Assigned ${r.label} to ${PROCESS} for ${email}`)
    }
    const min = flag("min")
    if (min !== undefined && results.some(r => r.rows.filter(x => x.passed).length / r.rows.length < Number(min))) process.exitCode = 1
  } finally {
    await runtime.dispose()
  }
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exit(1) })
