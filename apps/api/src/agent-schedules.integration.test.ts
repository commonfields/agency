import { randomUUID } from "node:crypto"
import { afterAll,afterEach,describe,it,expect } from "vitest"
import { Effect,Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import pg from "pg"
import { dispatchScheduledTasks } from "./agent-schedules.js"
import { chatReadOnly } from "./chat-permissions.js"
const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip
suite("scheduled requests and inherited permissions (real PostgreSQL, no models)",() => {
 const pool = new pg.Pool({ connectionString: url })
 const db = PgClient.layer({ url: Redacted.make(url) })
 const run = <A,E>(effect: Effect.Effect<A,E,SqlClient.SqlClient>) => Effect.runPromise(effect.pipe(Effect.provide(db)))
 const accounts: string[] = []
 afterEach(async () => { if(accounts.length) await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])",[accounts.splice(0)]) })
 afterAll(async () => { await pool.end() })
 const fixture = async () => {
  const accountId = (await pool.query("INSERT INTO accounts(name) VALUES('TEST schedules') RETURNING id")).rows[0].id as string
  accounts.push(accountId)
  const userId = (await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id",[`schedule-${randomUUID()}@example.test`])).rows[0].id as string
  await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",[accountId,userId])
  const businessId = (await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST schedules') RETURNING id",[accountId])).rows[0].id as string
  const id = (await pool.query("INSERT INTO agent_schedules(account_id,user_id,business_id,title,prompt,schedule,remaining_runs,approved_runs,next_run_at) VALUES($1,$2,$3,'Competitor watch','Read new competitor evidence',$4,2,2,now()-interval '1 minute') RETURNING id",[accountId,userId,businessId,JSON.stringify({kind:"interval",minutes:60})])).rows[0].id as string
  return {accountId,userId,businessId,id}
 }
 it("dispatches a due occurrence only once across concurrent replicas and does not overlap",async () => {
  const f = await fixture()
  await Promise.all([run(dispatchScheduledTasks),run(dispatchScheduledTasks)])
  const rows = (await pool.query("SELECT r.*,j.payload,j.status AS job_status FROM agent_schedule_runs r JOIN agent_request_jobs j ON j.request_id=r.request_id WHERE r.schedule_id=$1",[f.id])).rows
  expect(rows).toHaveLength(1);expect(rows[0].status).toBe("QUEUED");expect(rows[0].payload.message).toBe("Read new competitor evidence")
  expect((await pool.query("SELECT remaining_runs FROM agent_schedules WHERE id=$1",[f.id])).rows[0].remaining_runs).toBe(1)
  await pool.query("UPDATE agent_schedules SET next_run_at=now()-interval '2 minutes' WHERE id=$1",[f.id])
  await run(dispatchScheduledTasks)
  expect((await pool.query("SELECT reason FROM agent_schedule_runs WHERE schedule_id=$1 AND status='SKIPPED'",[f.id])).rows[0].reason).toBe("PREVIOUS_RUN_ACTIVE")
  expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1",[f.accountId])).rows[0].n).toBe(1)
 })

 it("pauses after a stopped run and preserves read-only scheduled chat permissions",async()=>{
  const f=await fixture();await run(dispatchScheduledTasks)
  const job=(await pool.query("SELECT j.request_id,j.conversation_id,c.permission_mode FROM agent_schedule_runs r JOIN agent_request_jobs j ON j.request_id=r.request_id JOIN agent_conversations c ON c.id=j.conversation_id WHERE r.schedule_id=$1",[f.id])).rows[0]
  expect(job.permission_mode).toBe("READ_ONLY")
  await pool.query("UPDATE agent_request_jobs SET status='CANCELLED',finished_at=now() WHERE request_id=$1",[job.request_id])
  await pool.query("UPDATE agent_schedules SET next_run_at=now()-interval '1 minute' WHERE id=$1",[f.id])
  await run(dispatchScheduledTasks)
  expect((await pool.query("SELECT enabled,remaining_runs FROM agent_schedules WHERE id=$1",[f.id])).rows[0]).toMatchObject({enabled:false,remaining_runs:1})
  expect((await pool.query("SELECT reason FROM agent_schedule_runs WHERE schedule_id=$1 AND status='PAUSED'",[f.id])).rows[0].reason).toBe("PREVIOUS_RUN_STOPPED")
 })
 it("records missed slots without spending, and stops archived-business schedules",async () => {
  const f = await fixture()
  await pool.query("UPDATE agent_schedules SET next_run_at=now()-interval '2 days' WHERE id=$1",[f.id]);await run(dispatchScheduledTasks)
  expect((await pool.query("SELECT reason FROM agent_schedule_runs WHERE schedule_id=$1",[f.id])).rows[0].reason).toBe("MISSED")
  await pool.query("UPDATE businesses SET archived_at=now() WHERE id=$1",[f.businessId]);await pool.query("UPDATE agent_schedules SET next_run_at=now()-interval '1 minute' WHERE id=$1",[f.id]);await run(dispatchScheduledTasks)
  expect((await pool.query("SELECT enabled FROM agent_schedules WHERE id=$1",[f.id])).rows[0].enabled).toBe(false)
  expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1",[f.accountId])).rows[0].n).toBe(0)
 })
 it("never widens a read-only parent through helper chats or foreign ownership",async () => {
  const f = await fixture()
  const parent = (await pool.query("INSERT INTO agent_conversations(account_id,user_id,business_id,permission_mode) VALUES($1,$2,$3,'READ_ONLY') RETURNING id",[f.accountId,f.userId,f.businessId])).rows[0].id as string
  const child = (await pool.query("INSERT INTO agent_conversations(account_id,user_id,business_id,parent_conversation_id,depth,archived_at) VALUES($1,$2,$3,$4,1,now()) RETURNING id",[f.accountId,f.userId,f.businessId,parent])).rows[0].id as string
  expect(await run(chatReadOnly(f.accountId,f.userId,child))).toBe(true)
  expect(await run(chatReadOnly(randomUUID(),f.userId,child))).toBe(true)
  await pool.query("UPDATE agent_conversations SET permission_mode='ASSISTED' WHERE id=$1",[parent])
  expect(await run(chatReadOnly(f.accountId,f.userId,child))).toBe(false)
 })
})
