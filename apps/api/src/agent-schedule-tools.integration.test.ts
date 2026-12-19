import { randomUUID } from "node:crypto"
import { afterAll, afterEach, describe, expect, it } from "vitest"
import { Effect, ManagedRuntime, Redacted, Schema } from "effect"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import pg from "pg"
import { listScheduledTasks, stopScheduledTask } from "./agent-schedule-tools.js"
import { dispatchScheduledTasks } from "./agent-schedules.js"
import type { AgentToolResult } from "./agent-tools.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip
const data = (result: AgentToolResult) => Schema.decodeUnknownSync(Schema.Struct({
  tasks: Schema.Array(Schema.Struct({ taskId: Schema.UUID, enabled: Schema.Boolean, nextRunAt: Schema.NullOr(Schema.String) })),
  nextCursor: Schema.NullOr(Schema.Struct({ createdAt: Schema.String, taskId: Schema.UUID })),
}))(result.data)
suite("agent recurring-task controls (real PostgreSQL)", () => {
  const pool = new pg.Pool({ connectionString: url })
  const runtime = ManagedRuntime.make(PgClient.layer({ url: Redacted.make(url) }))
  const accounts: string[] = []
  const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) => runtime.runPromise(effect)
  afterEach(async () => {
    const owned = accounts.splice(0)
    await pool.query("DELETE FROM business_setups WHERE account_id=ANY($1::uuid[])", [owned])
    await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])", [owned])
  })
  afterAll(async () => { await runtime.dispose(); await pool.end() })
  const fixture = async () => {
    const accountId = randomUUID(), userId = randomUUID(), businessId = randomUUID(), conversationId = randomUUID(), taskId = randomUUID()
    await pool.query("INSERT INTO accounts(id,name) VALUES($1,'TEST task tools')", [accountId]); accounts.push(accountId)
    await pool.query("INSERT INTO users(id,email,password_hash) VALUES($1,$2,'TEST')", [userId, `task-tools-${userId}@example.test`])
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    await pool.query("INSERT INTO businesses(id,account_id,name) VALUES($1,$2,'TEST task tools')", [businessId, accountId])
    await pool.query("INSERT INTO agent_conversations(id,account_id,user_id,business_id) VALUES($1,$2,$3,$4)", [conversationId, accountId, userId, businessId])
    await pool.query(`INSERT INTO agent_schedules(id,account_id,user_id,business_id,title,prompt,schedule,remaining_runs,approved_runs,next_run_at)
      VALUES($1,$2,$3,$4,'Competitor watch','TEST research prompt','{"kind":"interval","minutes":60}',3,3,now()+interval '1 hour')`, [taskId, accountId, userId, businessId])
    return { scope: { accountId, userId, businessId }, conversationId, taskId }
  }
  it("lists only the current user's business tasks and pages stable creation order", async () => {
    const f = await fixture(), foreign = await fixture()
    const sameAccountBusiness = randomUUID()
    await pool.query("INSERT INTO businesses(id,account_id,name) VALUES($1,$2,'TEST other')", [sameAccountBusiness, f.scope.accountId])
    await pool.query(`INSERT INTO agent_schedules(account_id,user_id,business_id,title,prompt,schedule,remaining_runs,approved_runs,next_run_at)
      VALUES($1,$2,$3,'Other business task','PRIVATE','{"kind":"interval","minutes":60}',2,2,now())`, [f.scope.accountId, f.scope.userId, sameAccountBusiness])
    const sibling = randomUUID()
    await pool.query("INSERT INTO users(id,email,password_hash) VALUES($1,$2,'TEST')", [sibling, `task-sibling-${sibling}@example.test`])
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [f.scope.accountId, sibling])
    await pool.query(`INSERT INTO agent_schedules(account_id,user_id,business_id,title,prompt,schedule,remaining_runs,approved_runs,next_run_at)
      VALUES($1,$2,$3,'Private task','PRIVATE','{"kind":"interval","minutes":60}',2,2,now())`, [f.scope.accountId, sibling, f.scope.businessId])
    for (let i = 0; i < 2; i++) await pool.query(`INSERT INTO agent_schedules(account_id,user_id,business_id,title,prompt,schedule,remaining_runs,approved_runs,next_run_at,created_at)
      VALUES($1,$2,$3,'Another task','TEST','{"kind":"interval","minutes":60}',2,2,now(),'2026-01-01 01:01:01.00000${i + 1}+00')`, [f.scope.accountId, f.scope.userId, f.scope.businessId])
    const all = data(await run(listScheduledTasks(f.scope, f.conversationId, {})))
    expect(all.tasks).toHaveLength(3)
    const seen: string[] = []
    let before: { createdAt: string; taskId: string } | undefined
    do {
      const page = data(await run(listScheduledTasks(f.scope, f.conversationId, { limit: 1, ...(before ? { before } : {}) })))
      seen.push(...page.tasks.map(task => task.taskId)); before = page.nextCursor ?? undefined
    } while (before)
    expect(seen).toEqual(all.tasks.map(task => task.taskId))
    expect(new Set(seen).size).toBe(3)
    expect((await run(stopScheduledTask(f.scope, f.conversationId, { taskId: foreign.taskId, action: "remove" }))).data).toMatchObject({ code: "NOT_FOUND" })
    expect((await run(listScheduledTasks({ ...f.scope, userId: sibling }, f.conversationId, {}))).data).toMatchObject({ code: "NOT_ALLOWED" })
  })
  it("pauses idempotently, retains history and budgets, and prevents later dispatch", async () => {
    const f = await fixture()
    await pool.query("UPDATE agent_schedules SET next_run_at=now()-interval '1 minute' WHERE id=$1", [f.taskId])
    await pool.query("INSERT INTO agent_schedule_runs(schedule_id,due_at,status,reason) VALUES($1,now()-interval '1 day','SKIPPED','MISSED')", [f.taskId])
    const pause = () => run(stopScheduledTask(f.scope, f.conversationId, { taskId: f.taskId, action: "pause" }))
    expect((await pause()).data).toMatchObject({ saved: true, status: "PAUSED" })
    const first = (await pool.query("SELECT * FROM agent_schedules WHERE id=$1", [f.taskId])).rows[0]
    expect((await pause()).data).toMatchObject({ saved: true, status: "PAUSED" })
    await run(dispatchScheduledTasks)
    const after = (await pool.query("SELECT * FROM agent_schedules WHERE id=$1", [f.taskId])).rows[0]
    expect(after).toEqual(first)
    expect(after.remaining_runs).toBe(3); expect(after.permission_mode).toBe("READ_ONLY")
    expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1", [f.scope.accountId])).rows[0].n).toBe(0)
    expect(data(await run(listScheduledTasks(f.scope, f.conversationId, {}))).tasks[0]).toMatchObject({ enabled: false, nextRunAt: null })
    for (let i = 0; i < 2; i++) expect((await run(stopScheduledTask(f.scope, f.conversationId, { taskId: f.taskId, action: "remove" }))).data).toMatchObject({ status: "REMOVED" })
    expect(data(await run(listScheduledTasks(f.scope, f.conversationId, {}))).tasks).toEqual([])
    expect((await pool.query("SELECT count(*)::int AS n FROM agent_schedule_runs WHERE schedule_id=$1", [f.taskId])).rows[0].n).toBe(1)
    expect((await run(stopScheduledTask(f.scope, f.conversationId, { taskId: f.taskId, action: "pause" }))).data).toMatchObject({ code: "REMOVED" })
  })
  it("refuses read-only, helper, revoked, expired and archived-business writes", async () => {
    const f = await fixture()
    const stop = () => run(stopScheduledTask(f.scope, f.conversationId, { taskId: f.taskId, action: "pause" }))
    await pool.query("UPDATE agent_conversations SET permission_mode='READ_ONLY' WHERE id=$1", [f.conversationId])
    expect((await stop()).data).toMatchObject({ code: "NOT_ALLOWED" })
    expect(data(await run(listScheduledTasks(f.scope, f.conversationId, {}))).tasks).toHaveLength(1)
    await pool.query("UPDATE agent_conversations SET permission_mode='ASSISTED',depth=1 WHERE id=$1", [f.conversationId])
    expect((await stop()).data).toMatchObject({ code: "NOT_ALLOWED" })
    await pool.query("UPDATE agent_conversations SET depth=0,expires_at=now()-interval '1 second' WHERE id=$1", [f.conversationId])
    expect((await stop()).data).toMatchObject({ code: "NOT_ALLOWED" })
    await pool.query("UPDATE agent_conversations SET expires_at=now()+interval '1 day' WHERE id=$1", [f.conversationId])
    await pool.query("UPDATE businesses SET archived_at=now() WHERE id=$1", [f.scope.businessId])
    expect((await stop()).data).toMatchObject({ code: "NOT_ALLOWED" })
    expect((await pool.query("SELECT enabled FROM agent_schedules WHERE id=$1", [f.taskId])).rows[0].enabled).toBe(true)
    await pool.query("UPDATE businesses SET archived_at=NULL WHERE id=$1", [f.scope.businessId])
    // A forged scope cannot borrow the real caller's authority.
    expect((await run(stopScheduledTask({ ...f.scope, userId: randomUUID() }, f.conversationId, { taskId: f.taskId, action: "remove" }))).data).toMatchObject({ code: "NOT_ALLOWED" })
    await pool.query("DELETE FROM account_users WHERE account_id=$1 AND user_id=$2", [f.scope.accountId, f.scope.userId])
    expect((await stop()).data).toMatchObject({ code: "NOT_ALLOWED" })
    expect((await run(listScheduledTasks(f.scope, f.conversationId, {}))).data).toMatchObject({ code: "NOT_ALLOWED" })
  })
  it("preserves already dispatched work when future runs are removed", async () => {
    const f = await fixture()
    await pool.query("UPDATE agent_schedules SET next_run_at=now()-interval '1 minute' WHERE id=$1", [f.taskId])
    await run(dispatchScheduledTasks)
    const jobs = (await pool.query("SELECT request_id,status FROM agent_request_jobs WHERE account_id=$1", [f.scope.accountId])).rows
    expect(jobs).toHaveLength(1); expect(jobs[0].status).toBe("QUEUED")
    expect((await run(stopScheduledTask(f.scope, f.conversationId, { taskId: f.taskId, action: "remove" }))).data).toMatchObject({ saved: true })
    await run(dispatchScheduledTasks)
    expect((await pool.query("SELECT request_id,status FROM agent_request_jobs WHERE account_id=$1", [f.scope.accountId])).rows).toEqual(jobs)
    expect((await pool.query("SELECT remaining_runs FROM agent_schedules WHERE id=$1", [f.taskId])).rows[0].remaining_runs).toBe(2)
  })
  it("refuses setup drafts and reports lock contention without claiming a pause", async () => {
    const f = await fixture()
    const blocker = await pool.connect()
    try {
      await blocker.query("BEGIN")
      await blocker.query("SELECT account_id FROM account_users WHERE account_id=$1 AND user_id=$2 FOR UPDATE", [f.scope.accountId, f.scope.userId])
      expect((await run(stopScheduledTask(f.scope, f.conversationId, { taskId: f.taskId, action: "pause" }))).data).toMatchObject({ code: "UNAVAILABLE", saved: false })
      expect((await pool.query("SELECT enabled FROM agent_schedules WHERE id=$1", [f.taskId])).rows[0].enabled).toBe(true)
    } finally { await blocker.query("ROLLBACK"); blocker.release() }
    await pool.query("INSERT INTO business_setups(account_id,business_id,started_by_user_id,website_url,website_host,draft_conversation_id) VALUES($1,$2,$3,'https://example.test','example.test',$4)", [f.scope.accountId, f.scope.businessId, f.scope.userId, f.conversationId])
    expect((await run(listScheduledTasks(f.scope, f.conversationId, {}))).data).toMatchObject({ code: "NOT_ALLOWED" })
    expect((await run(stopScheduledTask(f.scope, f.conversationId, { taskId: f.taskId, action: "pause" }))).data).toMatchObject({ code: "NOT_ALLOWED" })
  })
})
