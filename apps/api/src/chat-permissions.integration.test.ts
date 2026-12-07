import { randomUUID } from "node:crypto"
import { afterAll,describe,it,expect,vi } from "vitest"
import { HttpApp } from "@effect/platform"
import { ConfigProvider,Effect,Layer,Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import pg from "pg"
import { Repos } from "./services.js"
import { requireSession } from "./router.js"
import { chatPermissionsApi } from "./chat-permissions.js"
import { handleAgentMessage } from "./agent.js"
import { SESSION_TOOL_DECLARATIONS } from "./agent-session-tools.js"
const url=process.env["TEST_DATABASE_URL"]??""
const suite=url?describe:describe.skip
suite("chat permissions at the HTTP and model-dispatch boundaries",()=>{
 const pool=new pg.Pool({connectionString:url})
 const repos=Repos.pipe(Layer.provideMerge(PgClient.layer({url:Redacted.make(url)})))
 const web=HttpApp.toWebHandlerLayer(chatPermissionsApi(run=>Effect.flatMap(requireSession,({session})=>run(session))),repos)
 afterAll(async()=>{vi.unstubAllGlobals();await web.dispose();await pool.end()})
 const fixture=async()=>{
  const accountId=(await pool.query("INSERT INTO accounts(name) VALUES('TEST permissions') RETURNING id")).rows[0].id as string
  const userId=(await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id",[`permissions-${randomUUID()}@example.test`])).rows[0].id as string
  await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",[accountId,userId])
  const businessId=(await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST permissions') RETURNING id",[accountId])).rows[0].id as string
  const conversationId=(await pool.query("INSERT INTO agent_conversations(account_id,user_id,business_id) VALUES($1,$2,$3) RETURNING id",[accountId,userId,businessId])).rows[0].id as string
  const token=randomUUID();await pool.query("INSERT INTO sessions(account_id,user_id,token_digest,expires_at) VALUES($1,$2,encode(sha256(convert_to($3,'UTF8')),'hex'),now()+interval '1 hour')",[accountId,userId,token])
  return {accountId,userId,businessId,conversationId,cookie:`or_session=${token}`}
 }
 it("changes only an owned idle chat, attributes the change, and rejects cross-origin writes",async()=>{
  const f=await fixture(),foreign=await fixture();const path=`http://localhost/api/agent/conversations/${f.conversationId}/permissions`
  const change=(cookie:string,origin?:string)=>web.handler(new Request(path,{method:"PUT",headers:{cookie,"content-type":"application/json",...(origin?{origin}:{})},body:JSON.stringify({mode:"READ_ONLY"})}))
  expect((await change(foreign.cookie)).status).toBe(404)
  expect((await change(f.cookie,"https://attacker.test")).status).toBe(403)
  await pool.query("UPDATE agent_conversations SET lease_until=now()+interval '1 minute' WHERE id=$1",[f.conversationId])
  expect((await change(f.cookie)).status).toBe(409)
  await pool.query("UPDATE agent_conversations SET lease_until=NULL WHERE id=$1",[f.conversationId])
  const response=await change(f.cookie);expect(response.status).toBe(200);expect(await response.json()).toMatchObject({effectiveMode:"READ_ONLY"})
  expect((await pool.query("SELECT user_id,previous_mode,mode FROM agent_permission_changes WHERE conversation_id=$1",[f.conversationId])).rows).toEqual([{user_id:f.userId,previous_mode:"ASSISTED",mode:"READ_ONLY"}])
  await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])",[[f.accountId,foreign.accountId]])
 })
 it("refuses a model-requested write and does not extract business memory in read-only chat",async()=>{
  const f=await fixture();await pool.query("UPDATE agent_conversations SET permission_mode='READ_ONLY' WHERE id=$1",[f.conversationId])
  let calls=0
  vi.stubGlobal("fetch",async(_url:unknown,init?:RequestInit)=>{
   const input=JSON.parse(String(init?.body??"{}")) as {tools?:unknown;contents?:unknown}
   if(calls++===0){expect(JSON.stringify(input.tools)).not.toContain('"name":"create_artifact"');return new Response(JSON.stringify({candidates:[{content:{role:"model",parts:[{functionCall:{name:"create_artifact",args:{title:"Unauthorized"}}}]},finishReason:"STOP"}]}))}
   return new Response(JSON.stringify({candidates:[{content:{role:"model",parts:[{text:"This chat is read only; the draft was not saved."}]},finishReason:"STOP"}]}))
  })
  const config=ConfigProvider.fromMap(new Map([["AGENT_EXTERNAL_PROCESSING_ENABLED","true"],["AGENT_PROVIDER","gemini"],["AGENT_MODEL","fixture"],["AGENT_API_KEY","TEST-key"],["AGENT_DECISION_ENGINE","false"]]))
  try{
   const reply=await Effect.runPromise(handleAgentMessage(f.accountId,f.userId,f.businessId,"Remember that our business only sells red products and save a draft.",[],undefined,Effect.void,undefined,undefined,false,undefined,undefined,{pausable:false,conversationId:f.conversationId}).pipe(Effect.provide(repos),Effect.withConfigProvider(config)))
   expect(reply.reply).toContain("read only")
   expect(reply.toolCalls).toContainEqual({tool:"create_artifact",summary:"Tool not available for this request"})
   expect((await pool.query("SELECT count(*)::int AS n FROM agent_artifacts WHERE business_id=$1",[f.businessId])).rows[0].n).toBe(0)
   expect(calls).toBe(2)
   expect((await pool.query("SELECT count(*)::int AS n FROM business_memories WHERE business_id=$1",[f.businessId])).rows[0].n).toBe(0)
  }finally{vi.unstubAllGlobals();await pool.query("DELETE FROM accounts WHERE id=$1",[f.accountId])}
 })
 it("keeps history reads available but blocks chat organization at model dispatch in read-only mode",async()=>{
  const f=await fixture();await pool.query("UPDATE agent_conversations SET permission_mode='READ_ONLY' WHERE id=$1",[f.conversationId])
  let calls=0,dispatches=0
  vi.stubGlobal("fetch",async(_url:unknown,init?:RequestInit)=>{
   const input=JSON.parse(String(init?.body??"{}")) as {tools?:unknown}
   if(calls++===0){
    expect(JSON.stringify(input.tools)).toContain('"name":"search_sessions"')
    expect(JSON.stringify(input.tools)).toContain('"name":"read_session_message"')
    expect(JSON.stringify(input.tools)).not.toContain('"name":"organize_session"')
    expect(JSON.stringify(input.tools)).toContain('"name":"list_scheduled_tasks"')
    expect(JSON.stringify(input.tools)).not.toContain('"name":"stop_scheduled_task"')
    return new Response(JSON.stringify({candidates:[{content:{role:"model",parts:[{functionCall:{name:"organize_session",args:{action:"archive",sessionId:randomUUID()}}},{functionCall:{name:"stop_scheduled_task",args:{action:"pause",taskId:randomUUID()}}}]},finishReason:"STOP"}]}))
   }
   return new Response(JSON.stringify({candidates:[{content:{role:"model",parts:[{text:"No chat was changed."}]},finishReason:"STOP"}]}))
  })
  const config=ConfigProvider.fromMap(new Map([["AGENT_EXTERNAL_PROCESSING_ENABLED","true"],["AGENT_PROVIDER","gemini"],["AGENT_MODEL","fixture"],["AGENT_API_KEY","TEST-key"],["AGENT_DECISION_ENGINE","false"]]))
  try{
   const reply=await Effect.runPromise(handleAgentMessage(f.accountId,f.userId,f.businessId,"Read our earlier chat.",[],undefined,Effect.void,undefined,
    {tools:SESSION_TOOL_DECLARATIONS,system:"",dispatch:()=>Effect.sync(()=>{dispatches++;return {summary:"Must not run",citations:[],data:{}}})},false,undefined,undefined,
    {pausable:false,conversationId:f.conversationId}).pipe(Effect.provide(repos),Effect.withConfigProvider(config)))
   expect(reply.toolCalls).toContainEqual({tool:"organize_session",summary:"Tool not available for this request"})
   expect(reply.toolCalls).toContainEqual({tool:"stop_scheduled_task",summary:"Tool not available for this request"})
   expect(dispatches).toBe(0)
  }finally{vi.unstubAllGlobals();await pool.query("DELETE FROM accounts WHERE id=$1",[f.accountId])}
 })
})
