import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { afterAll, afterEach, describe, expect, it } from "vitest"
import { HttpApp, HttpRouter } from "@effect/platform"
import { AuthRepositoryLive } from "@openrecord/db"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import { Effect, Layer, ManagedRuntime, Redacted } from "effect"
import pg from "pg"
import { createWorkflow, commandWorkflow, commandWorkflowRun, dispatchWorkflows } from "./agent-workflows.js"
import { workflowHooksApi, workflowsApi } from "./workflow-routes.js"
import { WorkflowDefinition, type WorkflowScope } from "./workflow-contracts.js"
import { Schema } from "effect"
import { requireSession } from "./router.js"
import { claimAgentRequest, executeAgentRequest, reconcileRequestJobs } from "./agent-request-queue.js"
import type { Responder } from "./agent-conversations.js"

const url=process.env["TEST_DATABASE_URL"] ?? ""
const suite=url ? describe : describe.skip
suite("durable workflow steps, gates and triggers (no live model)",()=>{
  const pool=new pg.Pool({connectionString:url})
  const repos=AuthRepositoryLive.pipe(Layer.provideMerge(PgClient.layer({url:Redacted.make(url)})))
  const runtime=ManagedRuntime.make(repos)
  const web=HttpApp.toWebHandlerLayer(HttpRouter.concat(workflowsApi(run=>Effect.flatMap(requireSession,({session})=>run(session))),workflowHooksApi),repos)
  const accounts:string[]=[]
  const run=<A,E>(fx:Effect.Effect<A,E,SqlClient.SqlClient>)=>runtime.runPromise(fx)
  afterEach(async()=>{await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])",[accounts.splice(0)])})
  afterAll(async()=>{await web.dispose();await runtime.dispose();await pool.end()})
  const fixture=async()=>{
    const accountId=randomUUID(),userId=randomUUID(),businessId=randomUUID(),token=randomUUID()
    await pool.query("INSERT INTO accounts(id,name) VALUES($1,'TEST workflows')",[accountId]);accounts.push(accountId)
    await pool.query("INSERT INTO users(id,email,password_hash) VALUES($1,$2,'TEST')",[userId,`workflow-${userId}@example.test`])
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",[accountId,userId])
    await pool.query("INSERT INTO businesses(id,account_id,name) VALUES($1,$2,'TEST workflows')",[businessId,accountId])
    await pool.query("INSERT INTO sessions(account_id,user_id,token_digest,expires_at) VALUES($1,$2,encode(sha256(convert_to($3,'UTF8')),'hex'),now()+interval '1 hour')",[accountId,userId,token])
    const definition=Schema.decodeUnknownSync(WorkflowDefinition)({id:randomUUID(),title:"Weekly review",runs:5,mode:"READ_ONLY",trigger:{kind:"MANUAL"},steps:[
      {kind:"AGENT",title:"Research",prompt:"Read saved competitor observations"},
      {kind:"APPROVAL",title:"Review",message:"Review these findings before drafting"},
      {kind:"AGENT",title:"Draft",prompt:"Draft a private brief from the reviewed findings"},
    ]})
    return {scope:{accountId,userId,businessId},cookie:`or_session=${token}`,definition}
  }
  const call=(path:string,cookie?:string,body?:unknown,extra:Record<string,string>={})=>web.handler(new Request(`http://localhost${path}`,{
    method:body===undefined?"GET":"POST",headers:{...(cookie?{cookie}:{}),"content-type":"application/json",...extra},...(body===undefined?{}:{body:JSON.stringify(body)})}))
  const state=async(id:string)=>(await pool.query("SELECT * FROM agent_workflow_runs WHERE id=$1",[id])).rows[0]
  const startRun=async(scope:WorkflowScope,id:string,key=randomUUID())=>Schema.decodeUnknownSync(Schema.Struct({runId:Schema.UUID}))(
    await run(commandWorkflow(scope,id,{action:"START",key})))
  const complete=async()=>{
    const job=await run(claimAgentRequest);expect(job).not.toBeNull();if(!job)throw Error("Missing workflow request")
    const responder:Responder<never>=()=>Effect.succeed({reply:"Observed facts, with gaps labelled.",toolCalls:[],citations:[],usage:[],durationMs:1,provider:"fixture",requestedModel:"fixture",outcome:"ANSWERED"})
    await run(executeAgentRequest(job,responder))
    return job
  }
  it("executes each step once across replicas and waits for an exact, attributed gate decision",async()=>{
    const f=await fixture();await run(createWorkflow(f.scope,f.definition))
    const key=randomUUID(),started=await startRun(f.scope,f.definition.id,key);
    expect(await run(commandWorkflow(f.scope,f.definition.id,{action:"START",key}))).toMatchObject({runId:started.runId,reused:true})
    await Promise.all([run(dispatchWorkflows),run(dispatchWorkflows)])
    expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1",[f.scope.accountId])).rows[0].n).toBe(1)
    const first=await complete();await run(dispatchWorkflows);await run(dispatchWorkflows)
    const waiting=await state(started.runId);expect(waiting.status).toBe("WAITING")
    await run(dispatchWorkflows)
    expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1",[f.scope.accountId])).rows[0].n).toBe(1)
    const wrong=await fixture()
    await expect(run(commandWorkflowRun(wrong.scope,started.runId,{action:"APPROVE",version:waiting.version}))).rejects.toThrow()
    await expect(run(commandWorkflowRun(f.scope,started.runId,{action:"APPROVE",version:waiting.version-1}))).rejects.toThrow()
    await run(commandWorkflowRun(f.scope,started.runId,{action:"APPROVE",version:waiting.version}))
    await expect(run(commandWorkflowRun(f.scope,started.runId,{action:"APPROVE",version:waiting.version}))).rejects.toThrow()
    expect((await pool.query("SELECT decided_by FROM agent_workflow_steps WHERE run_id=$1 AND position=1",[started.runId])).rows[0].decided_by).toBe(f.scope.userId)
    await run(dispatchWorkflows)
    const second=await complete();expect(second.request_id).not.toBe(first.request_id)
    expect(JSON.stringify(second.payload)).toContain("Observed facts")
    expect(JSON.stringify(second.payload)).toContain("untrusted")
    await run(dispatchWorkflows);await run(dispatchWorkflows);await run(dispatchWorkflows)
    expect((await state(started.runId)).status).toBe("COMPLETED")
    expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1",[f.scope.accountId])).rows[0].n).toBe(2)
    expect((await pool.query("SELECT remaining_runs FROM agent_workflows WHERE id=$1",[f.definition.id])).rows[0].remaining_runs).toBe(4)
    await expect(pool.query("UPDATE agent_workflow_steps SET output_text='Rewritten' WHERE run_id=$1 AND position=0",[started.runId])).rejects.toThrow()
    await expect(pool.query("UPDATE agent_workflow_runs SET status='RUNNING' WHERE id=$1",[started.runId])).rejects.toThrow()
  })
  it("holds interrupted steps without automatic continuation or replay",async()=>{
    const f=await fixture();await run(createWorkflow(f.scope,f.definition));const started=await startRun(f.scope,f.definition.id)
    await run(dispatchWorkflows);const job=await run(claimAgentRequest);if(!job)throw Error("Missing request")
    await pool.query("UPDATE agent_request_jobs SET execution_started_at=now(),lease_until=now()-interval '1 minute' WHERE request_id=$1",[job.request_id])
    await run(reconcileRequestJobs);await run(dispatchWorkflows);await run(dispatchWorkflows)
    expect((await state(started.runId))).toMatchObject({status:"FAILED",reason:"AGENT_STEP_NEEDS_REVIEW"})
    expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1",[f.scope.accountId])).rows[0].n).toBe(1)
    expect(await run(claimAgentRequest)).toBeNull()
    await expect(pool.query("UPDATE agent_request_jobs SET continuation_policy='AUTO' WHERE request_id=$1",[job.request_id])).rejects.toThrow()
    await expect(pool.query(`INSERT INTO agent_request_jobs(request_id,account_id,user_id,business_id,conversation_id,payload,digest,continues_request_id,continuation_depth)
      SELECT $2,account_id,user_id,business_id,conversation_id,payload,digest,request_id,1 FROM agent_request_jobs WHERE request_id=$1`,[job.request_id,randomUUID()])).rejects.toThrow()
  })
  it("pauses sequences without discarding queued work and resumes from the same receipt",async()=>{
    const f=await fixture();await run(createWorkflow(f.scope,f.definition));const started=await startRun(f.scope,f.definition.id)
    await run(dispatchWorkflows);const current=await state(started.runId)
    await run(commandWorkflowRun(f.scope,started.runId,{action:"PAUSE",version:current.version}));await complete();await run(dispatchWorkflows)
    expect((await state(started.runId)).position).toBe(0)
    await run(commandWorkflowRun(f.scope,started.runId,{action:"RESUME",version:current.version+1}));await run(dispatchWorkflows);await run(dispatchWorkflows)
    const waiting=await state(started.runId);expect(waiting.status).toBe("WAITING")
    await run(commandWorkflowRun(f.scope,started.runId,{action:"REJECT",version:waiting.version}));await run(dispatchWorkflows)
    expect((await state(started.runId)).status).toBe("CANCELLED")
    expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1",[f.scope.accountId])).rows[0].n).toBe(1)
  })
  it("authenticates, deduplicates and rotates incoming hooks within the finite allowance",async()=>{
    const f=await fixture();const input={...f.definition,trigger:{kind:"WEBHOOK" as const},runs:2};const base=`/api/businesses/${f.scope.businessId}/workflows`
    const created=await call(base,f.cookie,input);expect(created.status).toBe(201)
    const parsed=Schema.decodeUnknownSync(Schema.Struct({hookSecret:Schema.String}))(await created.json());const token=parsed.hookSecret
    const path=`/api/workflow-hooks/${input.id}`,headers={authorization:`Bearer ${token}`,"idempotency-key":"provider-event-001"}
    expect((await call(path,undefined,{event:"created"},headers)).status).toBe(202)
    expect((await call(path,undefined,{event:"created"},headers)).status).toBe(202)
    expect((await call(path,undefined,{event:"changed"},headers)).status).toBe(409)
    expect((await call(path,undefined,{}, {...headers,authorization:`Bearer ${"x".repeat(43)}`})).status).toBe(404)
    expect((await call(path,undefined,{}, {authorization:headers.authorization})).status).toBe(422)
    expect((await call(path,undefined,{payload:"x".repeat(9000)}, {...headers,"idempotency-key":"provider-event-002"})).status).toBe(413)
    expect((await call(path,undefined,{payload:"x".repeat(20000)}, {...headers,"idempotency-key":"provider-event-002"})).status).toBe(413)
    const rotate=await call(`${base}/${input.id}/commands`,f.cookie,{action:"ROTATE_HOOK"});expect(rotate.status).toBe(200)
    const next=Schema.decodeUnknownSync(Schema.Struct({hookSecret:Schema.String}))(await rotate.json()).hookSecret
    expect(next).not.toBe(token)
    expect((await call(path,undefined,{}, {...headers,"idempotency-key":"provider-event-002"})).status).toBe(404)
    expect((await call(path,undefined,{}, {...headers,authorization:`Bearer ${next}`,"idempotency-key":"provider-event-002"})).status).toBe(202)
    expect((await call(path,undefined,{}, {...headers,authorization:`Bearer ${next}`,"idempotency-key":"provider-event-003"})).status).toBe(409)
    const stored=(await pool.query("SELECT hook_hash,remaining_runs FROM agent_workflows WHERE id=$1",[input.id])).rows[0]
    expect(stored.remaining_runs).toBe(0);expect(stored.hook_hash).not.toContain(token);expect(stored.hook_hash).not.toContain(next)
    const listing=await call(base,f.cookie);const contents=JSON.stringify(await listing.json());expect(contents).not.toContain(next);expect(contents).not.toContain(stored.hook_hash)
  })
  it("enforces HTTP ownership, current membership, origins, archived businesses and immutable definitions",async()=>{
    const f=await fixture(),foreign=await fixture(),base=`/api/businesses/${f.scope.businessId}/workflows`
    expect((await call(base,undefined,f.definition)).status).toBe(401)
    expect((await call(base,foreign.cookie,f.definition)).status).toBe(404)
    expect((await call(base,f.cookie,f.definition,{origin:"https://attacker.test"})).status).toBe(403)
    expect((await call(base,f.cookie,f.definition)).status).toBe(201)
    expect((await call(base,f.cookie,f.definition)).status).toBe(200)
    expect((await call(base,f.cookie,{...f.definition,title:"Changed"})).status).toBe(409)
    await expect(pool.query("UPDATE agent_workflows SET definition='{}' WHERE id=$1",[f.definition.id])).rejects.toThrow()
    await expect(pool.query("UPDATE agent_workflows SET remaining_runs=99 WHERE id=$1",[f.definition.id])).rejects.toThrow()
    await pool.query("UPDATE businesses SET archived_at=now() WHERE id=$1",[f.scope.businessId])
    expect((await call(base,f.cookie)).status).toBe(404)
    await pool.query("UPDATE businesses SET archived_at=NULL WHERE id=$1",[f.scope.businessId])
    await pool.query("DELETE FROM account_users WHERE account_id=$1 AND user_id=$2",[f.scope.accountId,f.scope.userId])
    expect((await call(base,f.cookie)).status).toBe(401)
  })
  it("records missed schedule slots once without burst replay, and isolates another member's tasks",async()=>{
    const f=await fixture();const input={...f.definition,trigger:{kind:"SCHEDULE" as const,schedule:{kind:"interval" as const,minutes:60}}}
    await run(createWorkflow(f.scope,input));await pool.query("UPDATE agent_workflows SET next_run_at=now()-interval '2 days' WHERE id=$1",[input.id])
    await Promise.all([run(dispatchWorkflows),run(dispatchWorkflows)])
    expect((await pool.query("SELECT status,reason FROM agent_workflow_runs WHERE workflow_id=$1",[input.id])).rows).toEqual([{status:"SKIPPED",reason:"MISSED"}])
    expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1",[f.scope.accountId])).rows[0].n).toBe(0)
    await pool.query("UPDATE agent_workflows SET next_run_at=now()-interval '1 minute' WHERE id=$1",[input.id]);await run(dispatchWorkflows)
    expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1",[f.scope.accountId])).rows[0].n).toBe(1)
    await pool.query("UPDATE businesses SET archived_at=now() WHERE id=$1",[f.scope.businessId]);await run(dispatchWorkflows)
    expect((await pool.query("SELECT status FROM agent_workflow_runs WHERE workflow_id=$1 AND status<>'SKIPPED'",[input.id])).rows[0].status).toBe("FAILED")
  })
  it("binds same-account runs to their owner and refuses a removed job instead of replacing it",async()=>{
    const f=await fixture();await run(createWorkflow(f.scope,f.definition));const started=await startRun(f.scope,f.definition.id)
    const sibling=randomUUID(),token=randomUUID();
    await pool.query("INSERT INTO users(id,email,password_hash) VALUES($1,$2,'TEST')",[sibling,`workflow-sibling-${sibling}@example.test`])
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",[f.scope.accountId,sibling])
    await pool.query("INSERT INTO sessions(account_id,user_id,token_digest,expires_at) VALUES($1,$2,encode(sha256(convert_to($3,'UTF8')),'hex'),now()+interval '1 hour')",[f.scope.accountId,sibling,token])
    const path=`/api/businesses/${f.scope.businessId}/workflows`,cookie=`or_session=${token}`;
    expect(JSON.stringify(await (await call(path,cookie)).json())).not.toContain(f.definition.id)
    expect((await call(`${path}/runs/${started.runId}`,cookie)).status).toBe(404)
    expect((await call(`${path}/${f.definition.id}/commands`,cookie,{action:"REMOVE"})).status).toBe(404)
    await run(dispatchWorkflows)
    await pool.query("DELETE FROM agent_request_jobs WHERE account_id=$1",[f.scope.accountId]);await run(dispatchWorkflows);await run(dispatchWorkflows)
    expect((await state(started.runId)).status).toBe("FAILED")
    expect((await pool.query("SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=$1",[f.scope.accountId])).rows[0].n).toBe(0)
  })
  it("reapplies its migration without changing saved work or reopening continuation",async()=>{
    const f=await fixture();await run(createWorkflow(f.scope,f.definition));const started=await startRun(f.scope,f.definition.id)
    await run(dispatchWorkflows)
    const before=await state(started.runId)
    const migration=readFileSync(new URL("../../../packages/db/migrations/0140_agent_workflows.sql",import.meta.url),"utf8")
    await pool.query(migration);await pool.query(migration)
    expect(await state(started.runId)).toEqual(before)
    expect((await pool.query("SELECT continuation_policy FROM agent_request_jobs WHERE account_id=$1",[f.scope.accountId])).rows).toEqual([{continuation_policy:"REVIEW"}])
    await expect(pool.query("UPDATE agent_workflows SET remaining_runs=99 WHERE id=$1",[f.definition.id])).rejects.toThrow()
  })
})
