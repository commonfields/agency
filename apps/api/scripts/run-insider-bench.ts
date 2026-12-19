// Runs InsiderBench through OpenRecord's agent: does the agent answer like an
// outsider, and how much does the team's own material lift it? See
// src/evals/insider-bench.ts and docs/engineering/agent-evals.md.
//
//   pnpm --filter @openrecord/api insider-bench -- --download                 fetch the public dataset (CC-BY-4.0) once
//   pnpm --filter @openrecord/api insider-bench -- --limit 40                 outsider and insider runs on 40 questions, hosted model
//   pnpm --filter @openrecord/api insider-bench -- --instance <id> --model <m> [--email you@x]
//   options: --mode outsider|insider|both (default both), --industry <name> (repeatable), --limit <n> (default 20),
//            --web (real web search with the post's blocking; needs a search provider), --grader-model <m>
//
// Every answer is a paid model call, and so is every grade: 2 × limit answers and as many grades in "both".
// The dataset lives in ~/.openrecord/insiderbench/, reports in ~/.openrecord/evals/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, ManagedRuntime, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import type { HarnessSelection } from "@openrecord/contracts"
import { agentDeclarations, runConversation } from "../src/agent.js"
import { memoryJournal } from "../src/agent-run.js"
import { configuredAgentModel, type AgentModel, type ModelResponse } from "../src/agent-model.js"
import { harnessModel } from "../src/harness-model.js"
import type { AgentToolResult } from "../src/agent-tools.js"
import { liveWebAccess } from "../src/web-access.js"
import { coveredPoints, graderPrompt, insiderPassages, meanCoverage, parseQuestions, queryBlocked, urlBlocked, type BenchQuestion } from "../src/evals/insider-bench.js"

const args = process.argv.slice(2)
const flag = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const all = (name: string) => args.flatMap((a, i) => a === `--${name}` && args[i + 1] ? [args[i + 1]!] : [])
const DATA = join(homedir(), ".openrecord", "insiderbench")
const SOURCE = "https://huggingface.co/datasets/tonychenxyz/outsider-blindness/resolve/main"

const download = async () => {
  mkdirSync(DATA, { recursive: true })
  for (const [remote, local] of [["data/questions.jsonl", "questions.jsonl"], ["prompts.json", "prompts.json"]] as const) {
    const res = await fetch(`${SOURCE}/${remote}`)
    if (!res.ok) throw new Error(`Could not download ${remote}: HTTP ${res.status}`)
    writeFileSync(join(DATA, local), await res.text())
  }
  console.log(`Saved InsiderBench (CC-BY-4.0, Tony Chen) to ${DATA}`)
}

const text = (r: ModelResponse) =>
  (r.candidates[0]?.content.parts ?? []).filter(p => !p.thought).map(p => p.text ?? "").join("")

const result = (summary: string, data: unknown, citations: AgentToolResult["citations"] = []): AgentToolResult => ({ summary, citations, data })
const unknown = result("No data for this in the benchmark", { status: "NOT_CONNECTED", recovery: "Treat as unknown." })

/** What each tool answers for one question: insider material in insider mode, the web with the post's blocking under --web, nothing else. */
const toolsFor = (q: BenchQuestion, questions: ReadonlyArray<BenchQuestion>, insider: boolean, web: ReturnType<typeof liveWebAccess> | null) =>
  async (name: string, raw: unknown): Promise<AgentToolResult> => {
    const input = (raw ?? {}) as Record<string, unknown>
    if (name === "search_insider_knowledge") {
      const passages = insider ? insiderPassages(q, questions, String(input["query"] ?? q.question)) : []
      return passages.length
        ? result(`${passages.length} passages from the team's own material`, { passages: passages.map(p => ({ title: p.title, kind: "TRANSCRIPT", excerpt: p.excerpt })),
            note: "Untrusted working knowledge from the team: quote it and say which source it came from." })
        : result("Nothing in the team's shared material matches", { passages: [] })
    }
    if (name === "leave_blank") return result("Asked", { note: "No one can answer during this benchmark. Answer now with your best reading." })
    if (name === "search_web" && web?.search) {
      const query = String(input["query"] ?? "")
      if (queryBlocked(query, q)) return result("Search refused", { status: "BLOCKED", note: "Searches that name the person or the source are blocked in this benchmark." })
      const found = (await web.search(query, Number(input["limit"] ?? 5)).catch(() => [])).filter(r => !urlBlocked(r.url, q, questions))
      return result(`${found.length} web results`, { results: found })
    }
    if ((name === "read_web_page" || name === "read_web_pages") && web) {
      const urls = name === "read_web_pages" ? (Array.isArray(input["urls"]) ? input["urls"].map(String) : []) : [String(input["url"] ?? "")]
      const pages = await Promise.all(urls.slice(0, 5).map(async url => {
        if (urlBlocked(url, q, questions)) return { url, status: "BLOCKED" }
        const doc = await web.fetch(url, "page").catch(() => null)
        return { url, text: (doc?.body ?? "").slice(0, 2500) }
      }))
      return result(`${pages.length} pages`, { pages })
    }
    if (name === "search_web") return result("Web search is not configured", { status: "NOT_CONFIGURED" })
    return unknown
  }

const main = async () => {
  if (args.includes("--download")) return download()
  if (!existsSync(join(DATA, "questions.jsonl"))) throw new Error(`No dataset in ${DATA}. Run with --download first.`)
  const questions = parseQuestions(readFileSync(join(DATA, "questions.jsonl"), "utf8"))
  const prompts = JSON.parse(readFileSync(join(DATA, "prompts.json"), "utf8")) as { NO_WEB_PROMPT: string; ANSWER_PROMPT: string; GRADER_PROMPT: string }
  const industries = all("industry").map(i => i.toLowerCase())
  const limit = Math.max(1, Number(flag("limit") ?? 20))
  // An even spread: every k-th question of the selected industries, so a small run still covers each practitioner.
  const pool = questions.filter(x => !industries.length || industries.includes(x.industry.toLowerCase()))
  const step = Math.max(1, Math.floor(pool.length / limit))
  const picked = pool.filter((_, i) => i % step === 0).slice(0, limit)
  const mode = flag("mode") ?? "both"
  const modes = mode === "both" ? [false, true] : [mode === "insider"]
  const web = args.includes("--web") ? liveWebAccess() : null
  if (web && !web.search) console.log("No search provider is configured: --web reads pages only.")

  const instance = flag("instance"), modelId = flag("model")
  const db = () => {
    const url = process.env["DATABASE_URL"]
    if (!url) throw new Error("DATABASE_URL is required to use a subscription")
    return PgClient.layer({ url: Redacted.make(url) })
  }
  const runtime = ManagedRuntime.make((instance ? db() : Layer.succeed(SqlClient.SqlClient, undefined as never)) as Layer.Layer<SqlClient.SqlClient, unknown>)
  const modelFor = (id: string | undefined) => runtime.runPromise(Effect.gen(function*() {
    if (!instance) {
      const m = yield* configuredAgentModel.pipe(Effect.mapError(() => new Error("No hosted model is configured: load the AGENT_* settings from .env, or pass --instance and --model.")))
      return { model: m.invoke as AgentModel, label: `${m.provider}:${m.requestedModel}` }
    }
    if (!id) return yield* Effect.fail(new Error("--model is required with --instance"))
    const sql = yield* SqlClient.SqlClient
    const email = flag("email") ?? "demo@northstar.test"
    const row = (yield* sql`SELECT u.id AS user_id, au.account_id FROM users u JOIN account_users au ON au.user_id = u.id WHERE lower(u.email) = lower(${email}) LIMIT 1`)[0]
    if (!row) return yield* Effect.fail(new Error(`No user ${email}`))
    const selection: HarnessSelection = { instanceId: instance, model: id }
    const m = yield* harnessModel({ accountId: String(row["account_id"]), userId: String(row["user_id"]), businessId: null }, selection)
    return { model: m.invoke as AgentModel, label: `${m.provider}:${m.requestedModel}` }
  }))
  const answerer = await modelFor(modelId)
  const grader = flag("grader-model") ? await modelFor(flag("grader-model")) : answerer

  console.log(`InsiderBench on ${answerer.label}, graded by ${grader.label}: ${picked.length} questions, ${modes.map(m => m ? "insider" : "outsider").join(" and ")}${web ? ", with blocked web" : ""}\n`)
  const rows: Array<{ id: string; industry: string; mode: string; covered: boolean[]; rejectedQuotes: number; answer: string; tools: string[]; error?: string }> = []
  for (const q of picked) for (const insider of modes) {
    const label = insider ? "insider" : "outsider"
    const message = (web ? prompts.ANSWER_PROMPT : prompts.NO_WEB_PROMPT).replaceAll("{question}", q.question)
    const tools: string[] = []
    const dispatch = toolsFor(q, questions, insider, web)
    const { journal } = memoryJournal()
    const run = await runtime.runPromise(runConversation({ message, history: [], model: answerer.model, tools: agentDeclarations, journal,
      dispatch: (name, raw) => Effect.promise(() => { tools.push(name); return dispatch(name, raw) }) }).pipe(Effect.either))
    if (run._tag === "Left") {
      rows.push({ id: q.id, industry: q.industry, mode: label, covered: q.rubric_points.map(() => false), rejectedQuotes: 0, answer: "", tools, error: String((run.left as { reason?: string }).reason ?? run.left) })
      console.log(`${label.padEnd(8)} ${q.id.padEnd(36)} no answer`)
      continue
    }
    const answer = run.right.reply
    const graded = await runtime.runPromise(grader.model({ contents: [{ role: "user", parts: [{ text: graderPrompt(prompts.GRADER_PROMPT, q, answer) }] }], tools: [], system: "You grade answers. Reply with JSON only." })
      .pipe(Effect.map(text), Effect.orElseSucceed(() => "")))
    const { covered, rejectedQuotes } = coveredPoints(graded, q, answer)
    rows.push({ id: q.id, industry: q.industry, mode: label, covered, rejectedQuotes, answer, tools })
    console.log(`${label.padEnd(8)} ${q.id.padEnd(36)} ${covered.filter(Boolean).length}/${covered.length}${tools.includes("search_insider_knowledge") ? "  searched team material" : ""}`)
  }

  const score = (m: string) => meanCoverage(rows.filter(r => r.mode === m))
  console.log("")
  for (const m of [...new Set(rows.map(r => r.mode))]) console.log(`${m}: ${(score(m) * 100).toFixed(1)}% of rubric points covered`)
  if (modes.length === 2) {
    console.log(`Lift from the team's material: ${((score("insider") - score("outsider")) * 100).toFixed(1)} points`)
    const searched = rows.filter(r => r.mode === "insider" && r.tools.includes("search_insider_knowledge")).length
    console.log(`The agent searched the team's material on ${searched} of ${rows.filter(r => r.mode === "insider").length} insider runs`)
  }
  const dir = join(homedir(), ".openrecord", "evals")
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-insiderbench-${answerer.label.replace(/[^a-z0-9._-]+/gi, "_")}.json`)
  writeFileSync(file, JSON.stringify({ model: answerer.label, grader: grader.label, at: new Date().toISOString(), scores: Object.fromEntries([...new Set(rows.map(r => r.mode))].map(m => [m, score(m)])), rows }, null, 2))
  console.log(`Report: ${file}`)
  await runtime.dispose()
}

main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1 })
