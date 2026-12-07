// Assigning a model to one agent process: only on passing evidence for the
// current suite, kept per member, ignored once the suite moves on, and used by
// the process instead of the turn's model.
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Effect, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import pg from "pg"
import type { AgentModel } from "./agent-model.js"
import { PROCESS_GATES, assignProcessModel, clearProcessModel, listProcessModels, processAgentModel, processModelFor } from "./agent-process-models.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip

suite("agent process models (disposable PostgreSQL)", () => {
  let pool: pg.Pool
  const db = PgClient.layer({ url: Redacted.make(url) })
  const run = <A, E>(effect: Effect.Effect<A, E, never> | Effect.Effect<A, E, import("@effect/sql").SqlClient.SqlClient>) =>
    Effect.runPromise(Effect.either(effect.pipe(Effect.provide(db)) as Effect.Effect<A, E, never>))
  beforeAll(() => { pool = new pg.Pool({ connectionString: url }) })
  afterAll(async () => { await pool.end() })

  const member = async () => {
    const accountId = String((await pool.query("INSERT INTO accounts(name) VALUES('TEST process models') RETURNING id")).rows[0].id)
    const userId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id", [`process-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    return { accountId, userId }
  }
  const gate = PROCESS_GATES["memory.extract"]
  const evidence = (passed: number, over: Partial<{ version: number; total: number; suite: string }> = {}) =>
    ({ suite: gate.suite, version: gate.version, total: gate.cases, passed, label: "test:model", ranAt: "2026-12-04T00:00:00.000Z", ...over })

  it("refuses evidence below the gate, from another suite or version, or from a partial run", async () => {
    const m = await member()
    for (const [ev, reason] of [
      [evidence(gate.cases - 3), "BELOW_GATE"],
      [evidence(gate.cases, { suite: "other" }), "WRONG_SUITE"],
      [evidence(gate.cases, { version: gate.version - 1 }), "STALE_SUITE"],
      [evidence(2, { total: 2 }), "INCOMPLETE_RUN"],
    ] as const) {
      expect(await run(assignProcessModel(m, "memory.extract", "hosted", ev))).toMatchObject({ _tag: "Left", left: { reason } })
    }
    expect(await run(assignProcessModel(m, "chat.everything", "hosted", evidence(gate.cases)))).toMatchObject({ _tag: "Left", left: { reason: "UNKNOWN_PROCESS" } })
    expect(await run(assignProcessModel(m, "memory.extract", { instanceId: randomUUID(), model: "someone-elses" }, evidence(gate.cases)))).toMatchObject({ _tag: "Left", left: { reason: "MODEL_UNAVAILABLE" } })
    expect(await run(listProcessModels(m))).toMatchObject({ _tag: "Right", right: [] })
  })

  it("keeps a passing assignment per member, and drops it when cleared", async () => {
    const m = await member(), other = await member()
    expect((await run(assignProcessModel(m, "memory.extract", "hosted", evidence(gate.cases))))._tag).toBe("Right")
    expect(await run(processModelFor(m, "memory.extract"))).toMatchObject({ _tag: "Right", right: "hosted" })
    expect(await run(processModelFor(other, "memory.extract"))).toMatchObject({ _tag: "Right", right: undefined })
    await run(clearProcessModel(m, "memory.extract"))
    expect(await run(processModelFor(m, "memory.extract"))).toMatchObject({ _tag: "Right", right: undefined })
  })

  it("ignores an assignment made on an older suite", async () => {
    const m = await member()
    await pool.query("INSERT INTO agent_process_models(account_id,user_id,process,model,evidence) VALUES($1,$2,'memory.extract','\"hosted\"'::jsonb,$3::jsonb)",
      [m.accountId, m.userId, JSON.stringify(evidence(gate.cases, { version: gate.version - 1 }))])
    expect(await run(listProcessModels(m))).toMatchObject({ _tag: "Right", right: [{ process: "memory.extract", current: false }] })
    expect(await run(processModelFor(m, "memory.extract"))).toMatchObject({ _tag: "Right", right: undefined })
  })

  it("uses the turn's model when nothing is assigned, or the assigned model cannot run", async () => {
    const m = await member()
    const turn: AgentModel = () => Effect.die("not called")
    expect(await run(processAgentModel({ ...m, businessId: null }, "memory.extract", turn))).toMatchObject({ _tag: "Right", right: turn })
    // A subscription that is gone (its instance removed) falls back to the turn's model.
    await pool.query("INSERT INTO agent_process_models(account_id,user_id,process,model,evidence) VALUES($1,$2,'memory.extract',$3::jsonb,$4::jsonb)",
      [m.accountId, m.userId, JSON.stringify({ instanceId: randomUUID(), model: "gone" }), JSON.stringify(evidence(gate.cases))])
    expect(await run(processAgentModel({ ...m, businessId: null }, "memory.extract", turn))).toMatchObject({ _tag: "Right", right: turn })
  })
})
