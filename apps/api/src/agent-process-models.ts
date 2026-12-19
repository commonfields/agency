// Which model runs one agent process, apart from the chat model, so each
// process can be swapped on its own with no vendor tied to any of them.
//
//   - A process is a named job with its own eval suite (memory.extract first).
//   - Its model is "hosted" or one of the member's own subscriptions; the
//     member sets it, because subscriptions belong to the member.
//   - Assigning a model is gated in code: it must come with a passing run of
//     the process's current suite on that same model. The evidence is kept
//     with the row.
//   - When the suite changes (a new version), older assignments stop applying
//     until the eval is run again, and the process uses what it used before.
//   - When the assigned model cannot run now, the process falls back to the
//     model of the turn that started it, as it did before slots, and says so
//     in the log. Nothing else is retried or switched.
import { SqlClient } from "@effect/sql"
import { HarnessSelection } from "@openrecord/contracts"
import { Data, Effect, Schema } from "effect"
import { configuredAgentModel, AgentModelError, type AgentModel } from "./agent-model.js"
import { assertWithinSpend, isMeteredProvider } from "./agent-spend.js"
import { MEMORY_CASES, MEMORY_SUITE, MEMORY_SUITE_VERSION } from "./evals/memory-extraction-suite.js"
import { harnessModel } from "./harness-model.js"
import { resolveHarness } from "./harness-store.js"

export const AGENT_PROCESSES = ["memory.extract"] as const
export type AgentProcess = typeof AGENT_PROCESSES[number]

/** What a model must show on a process's suite before it may run that process. */
export const PROCESS_GATES: Readonly<Record<AgentProcess, { readonly suite: string; readonly version: number; readonly cases: number; readonly minPassRate: number }>> = {
  "memory.extract": { suite: MEMORY_SUITE, version: MEMORY_SUITE_VERSION, cases: MEMORY_CASES.length, minPassRate: 0.9 },
}

export const ProcessModel = Schema.Union(Schema.Literal("hosted"), HarnessSelection)
export type ProcessModel = typeof ProcessModel.Type
export const ProcessEvidence = Schema.Struct({
  suite: Schema.String, version: Schema.Int, passed: Schema.NonNegativeInt, total: Schema.NonNegativeInt,
  label: Schema.String.pipe(Schema.maxLength(300)), ranAt: Schema.String,
})
export type ProcessEvidence = typeof ProcessEvidence.Type

export class ProcessModelRefused extends Data.TaggedError("ProcessModelRefused")<{
  readonly reason: "UNKNOWN_PROCESS" | "WRONG_SUITE" | "STALE_SUITE" | "INCOMPLETE_RUN" | "BELOW_GATE" | "MODEL_UNAVAILABLE"
  readonly detail?: string
}> {}

type Member = { readonly accountId: string; readonly userId: string }

/** Why this evidence does not open the gate, or undefined when it does. */
export const gateRefusal = (process: AgentProcess, evidence: ProcessEvidence): ProcessModelRefused | undefined => {
  const gate = PROCESS_GATES[process]
  if (evidence.suite !== gate.suite) return new ProcessModelRefused({ reason: "WRONG_SUITE", detail: `${evidence.suite}, expected ${gate.suite}` })
  if (evidence.version !== gate.version) return new ProcessModelRefused({ reason: "STALE_SUITE", detail: `version ${evidence.version}, current ${gate.version}` })
  if (evidence.total < gate.cases) return new ProcessModelRefused({ reason: "INCOMPLETE_RUN", detail: `${evidence.total} of ${gate.cases} cases` })
  if (evidence.passed / evidence.total < gate.minPassRate) return new ProcessModelRefused({ reason: "BELOW_GATE", detail: `${evidence.passed}/${evidence.total}, needs ${Math.round(gate.minPassRate * 100)}%` })
  return undefined
}

/** Assigns a model to a process for this member, only on passing evidence for that model. */
export const assignProcessModel = (member: Member, process: string, model: ProcessModel, evidence: ProcessEvidence) => Effect.gen(function*() {
  const known = AGENT_PROCESSES.find(p => p === process)
  if (!known) return yield* Effect.fail(new ProcessModelRefused({ reason: "UNKNOWN_PROCESS", detail: process }))
  const refused = gateRefusal(known, evidence)
  if (refused) return yield* Effect.fail(refused)
  if (model !== "hosted") yield* resolveHarness(member, model).pipe(Effect.mapError(() => new ProcessModelRefused({ reason: "MODEL_UNAVAILABLE" })))
  const sql = yield* SqlClient.SqlClient
  yield* sql`INSERT INTO agent_process_models(account_id,user_id,process,model,evidence)
    VALUES(${member.accountId},${member.userId},${known},${JSON.stringify(model)}::jsonb,${JSON.stringify(evidence)}::jsonb)
    ON CONFLICT(account_id,user_id,process) DO UPDATE SET model=EXCLUDED.model,evidence=EXCLUDED.evidence,updated_at=now()`
  return { process: known, model, evidence }
})

/** Returns the process to the turn's model. */
export const clearProcessModel = (member: Member, process: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`DELETE FROM agent_process_models WHERE account_id=${member.accountId} AND user_id=${member.userId} AND process=${process}`
})

/** The member's assignments, each marked current or stale against today's suite. */
export const listProcessModels = (member: Member) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT process,model,evidence,updated_at AS "updatedAt" FROM agent_process_models
    WHERE account_id=${member.accountId} AND user_id=${member.userId} ORDER BY process`
  return yield* Effect.forEach(rows, row => Effect.gen(function*() {
    const model = yield* Schema.decodeUnknown(ProcessModel)(row["model"])
    const evidence = yield* Schema.decodeUnknown(ProcessEvidence)(row["evidence"])
    const process = AGENT_PROCESSES.find(p => p === row["process"])
    return { process: String(row["process"]), model, evidence, current: process !== undefined && gateRefusal(process, evidence) === undefined }
  }))
})

/** The assignment a process should use now, or undefined to keep the turn's model. */
export const processModelFor = (member: Member, process: AgentProcess) =>
  listProcessModels(member).pipe(Effect.map(rows => rows.find(r => r.process === process && r.current)?.model))

/** The model a process runs on for this turn: its assigned model when it can run, else the turn's own. */
export const processAgentModel = (scope: Member & { readonly businessId: string | null }, process: AgentProcess, turnModel: AgentModel) => Effect.gen(function*() {
  const assigned = yield* processModelFor(scope, process).pipe(Effect.orElseSucceed(() => undefined))
  if (!assigned) return turnModel
  const built: { readonly invoke: AgentModel; readonly provider: string } | undefined = assigned === "hosted"
    ? yield* configuredAgentModel.pipe(Effect.orElseSucceed(() => undefined))
    : yield* harnessModel(scope, assigned).pipe(Effect.orElseSucceed(() => undefined))
  if (!built) {
    yield* Effect.logWarning("process model unavailable; using the turn's model").pipe(Effect.annotateLogs({ process, model: assigned === "hosted" ? "hosted" : assigned.model }))
    return turnModel
  }
  const sql = yield* SqlClient.SqlClient
  // Hosted calls count toward the account's spend limits, as the turn's own do.
  const spend = assigned === "hosted" && isMeteredProvider(built.provider) ? assertWithinSpend(scope.accountId) : Effect.void
  const invoke: AgentModel = input => spend.pipe(Effect.andThen(built.invoke(input)), Effect.provideService(SqlClient.SqlClient, sql),
    Effect.mapError(e => e instanceof AgentModelError ? e : new AgentModelError({ reason: "UNAVAILABLE" })))
  return invoke
})
