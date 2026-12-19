// Replays the decision engine on this database's finished agent runs, without
// any model call: trains the learned decision on the older runs and tests it,
// and the hand-written rules, on the newer ones.
//
//   DATABASE_URL=... pnpm --filter @openrecord/api exec tsx scripts/decision-replay.ts [--split 0.75]
//
// For each held-out run: how many tools the turn would declare, whether every
// tool the model actually called was among them (a miss costs a tool_details
// search), and for runs whose first step was the model's own, whether the
// prefetched reads were the ones it asked for first (a hit saves that step).
import pg from "pg"
import { agentDeclarations } from "../src/agent.js"
import { decideTurn } from "../src/agent-decision.js"
import { learnedChoice, train, type Example } from "../src/agent-decision-learned.js"
import { LEARNED_CORE, lightReadNames } from "../src/agent-decision.js"

const splitFlag = process.argv.indexOf("--split")
const split = splitFlag === -1 ? 0.75 : Number(process.argv[splitFlag + 1])
const db = new pg.Client({ connectionString: process.env["DATABASE_URL"] })

const main = async () => {
  if (!Number.isFinite(split) || split <= 0 || split >= 1) throw new Error("Invalid split")
  await db.connect()
  const runs = (await db.query(`SELECT r.id, r.objective, r.started_at FROM agent_runs r WHERE r.status = 'COMPLETED' AND r.workflow IS NULL AND length(r.objective) > 0 ORDER BY r.started_at`)).rows
  const events = (await db.query(`SELECT run_id, seq, type, payload FROM agent_run_events WHERE run_id = ANY($1) AND type IN ('TOOL_STARTED', 'MODEL_STEP', 'VERIFICATION') ORDER BY run_id, seq`, [runs.map(r => r.id)])).rows
  const byRun = new Map<string, typeof events>()
  for (const e of events) byRun.set(e.run_id, [...(byRun.get(e.run_id) ?? []), e])
  const examples = runs.flatMap(r => {
    const ev = byRun.get(r.id) ?? []
    const steps = ev.filter(e => e.type === "MODEL_STEP").map(e => e.seq)
    if (!steps.length) return []
    const prefetched = ev.some(e => e.type === "VERIFICATION" && e.payload?.action === "DECIDED")
    const calls = ev.filter(e => e.type === "TOOL_STARTED")
    const before = calls.filter(c => c.seq < steps[0]!).map(c => String(c.payload.tool))
    const firstModel = calls.filter(c => c.seq > steps[0]! && (steps[1] === undefined || c.seq < steps[1]!)).map(c => String(c.payload.tool))
    // A prefetched read is assumed needed: the model saw its result and did not ask again.
    const model = calls.filter(c => c.seq > steps[0]!).map(c => String(c.payload.tool))
    return [{ text: String(r.objective), tools: [...new Set([...before, ...model])], first: [...new Set(prefetched ? [...before, ...firstModel] : firstModel)], prefetched, modelFirst: firstModel, called: [...new Set(model)] }]
  })
  const cut = Math.floor(examples.length * split)
  const trainSet: Example[] = examples.slice(0, cut), test = examples.slice(cut)
  if (!trainSet.length || !test.length) throw new Error("Insufficient completed runs for replay")
  const model = train(trainSet)
  const available = new Set(agentDeclarations.map(d => d.name)), light = new Set(lightReadNames(agentDeclarations))

  type Tally = { declared: number[]; covered: number; prefetchRuns: number; prefetchHits: number; prefetchWasted: number; stepSaved: number; firstSteps: number; learned: number }
  const tally = (): Tally => ({ declared: [], covered: 0, prefetchRuns: 0, prefetchHits: 0, prefetchWasted: 0, stepSaved: 0, firstSteps: 0, learned: 0 })
  const rules = tally(), learned = tally()
  for (const e of test) {
    const r = decideTurn(e.text, agentDeclarations)
    const ruleTools = new Set(r.tools ?? [...available])
    const choice = learnedChoice(model, e.text, { light, available })
    const learnedTools = choice ? new Set([...LEARNED_CORE.filter(n => available.has(n)), ...choice.tools, ...choice.prefetch]) : ruleTools
    const learnedPrefetch = choice ? choice.prefetch : r.prefetch.map(p => p.name)
    if (choice) learned.learned++
    for (const [t, tools, prefetch] of [[rules, ruleTools, r.prefetch.map(p => p.name)], [learned, learnedTools, learnedPrefetch]] as const) {
      t.declared.push(tools.size)
      if (e.called.every(c => tools.has(c) || c === "tool_details")) t.covered++
      // Prefetch is judged only where the model chose its own first reads.
      if (!e.prefetched && e.modelFirst.length) {
        t.firstSteps++
        if (prefetch.length) {
          t.prefetchRuns++
          const hits = prefetch.filter(p => e.modelFirst.includes(p)).length
          t.prefetchHits += hits; t.prefetchWasted += prefetch.length - hits
          if (e.modelFirst.every(f => prefetch.includes(f))) t.stepSaved++
        }
      }
    }
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0
  const line = (name: string, t: Tally) => `${name.padEnd(8)} tools declared (median) ${String(median(t.declared)).padStart(3)}   all called tools declared ${String(Math.round(t.covered / test.length * 100)).padStart(3)}%   `
    + `prefetch: ${t.prefetchRuns}/${t.firstSteps} runs, ${t.prefetchHits} reads used, ${t.prefetchWasted} unused, first step fully covered in ${t.stepSaved}`
  console.log(`${examples.length} finished runs: trained on ${trainSet.length}, tested on ${test.length} (learned decided ${learned.learned}, rules the rest)\n`)
  console.log(line("rules", rules))
  console.log(line("learned", learned))
  // The trade-off: fewer tools declared against how often a needed one is missing.
  const toolRecall = (pick: (e: typeof test[number]) => Set<string>) => { let hit = 0, all = 0; for (const e of test) { const s = pick(e); for (const c of e.called) { if (c === "tool_details") continue; all++; if (s.has(c)) hit++ } } return Math.round(hit / Math.max(1, all) * 100) }
  console.log(`\nrules: tool-level recall ${toolRecall(e => new Set(decideTurn(e.text, agentDeclarations).tools ?? [...available]))}%`)
  for (const min of [0.02, 0.05, 0.08]) for (const cap of [30, 45]) {
    const sizes: number[] = []; let full = 0
    const pick = (e: typeof test[number]) => { const r = decideTurn(e.text, agentDeclarations); const c = learnedChoice(model, e.text, { light, available, maxTools: cap, minNeed: min }); const s = c ? new Set([...LEARNED_CORE, ...c.tools, ...(r.tools ? r.intentTools ?? [] : [])]) : new Set(r.tools ?? [...available]); return s }
    for (const e of test) { const s = pick(e); sizes.push(s.size); if (e.called.every(c => s.has(c) || c === "tool_details")) full++ }
    console.log(`learned min ${min} cap ${cap}: median ${median(sizes)} tools, all declared ${Math.round(full / test.length * 100)}%, tool-level recall ${toolRecall(pick)}%`)
  }
}

main().finally(() => db.end()).catch(() => {
  console.error("Decision replay failed. Check database access, completed runs and --split (between 0 and 1).")
  process.exitCode = 1
})
