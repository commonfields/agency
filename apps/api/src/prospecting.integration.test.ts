import { createHash, randomUUID } from "node:crypto"
import { HttpApp, HttpRouter } from "@effect/platform"
import { PgClient } from "@effect/sql-pg"
import { AdsProvider, adsConfigFromEnv } from "@openrecord/ads"
import { Effect, Layer, ManagedRuntime, Redacted, Schema } from "effect"
import pg from "pg"
import { afterAll, afterEach, describe, expect, it, vi } from "vitest"
import { Repos } from "./services.js"
import { requireSession } from "./router.js"
import { prospectingApi, createProspectList, importProspects, prepareOutreach, readProspecting } from "./prospecting.js"
import { OutreachHttp, sendOutreachOnce, refreshOutreachOnce, monitorProspectsOnce, outreachPublicApi } from "./prospecting-worker.js"
import { ResearchHttp } from "./research/net.js"

const url=process.env["TEST_DATABASE_URL"]??""
describe.skipIf(!url)("prospecting workspace (disposable PostgreSQL and scripted providers)",()=>{
 const db=new pg.Pool({connectionString:url})
 const ads=adsConfigFromEnv({ADS_TOKEN_ENCRYPTION_KEYS:`k1:${Buffer.alloc(32,7).toString("base64")}`})
 const delivered=new Map<string,{id:string;from:string;to:readonly string[];subject:string;text:string}>()
 let sent=0,fail=false,event="delivered",searches=0
 const fakeKey="re_test_123456789012345678901234"
 const layer=Layer.mergeAll(Repos,Layer.succeed(AdsProvider,ads),Layer.succeed(OutreachHttp,{
  call:async(_key,path,raw)=>{
   if(raw!==undefined){
    sent++;if(fail)throw new Error("timeout")
    const body=Schema.decodeUnknownSync(Schema.Struct({from:Schema.String,to:Schema.Array(Schema.String),subject:Schema.String,text:Schema.String}))(raw)
    const id=randomUUID();delivered.set(id,{id,...body});return {status:200,body:{id}}
   }
   return {status:200,body:{...delivered.get(path.split("/").at(-1)??""),last_event:event}}
  },
 }),Layer.succeed(ResearchHttp,{
  lookup:async()=>["8.8.8.8"],fetch:async()=>{
   searches++;return {status:200,headers:{"content-type":"application/json"},body:new TextEncoder().encode(JSON.stringify({places:[{title:"New monitored shop",placeId:"new-place",rating:2.5,ratingCount:3}]})),peerIp:"8.8.8.8"}
  },
 })).pipe(Layer.provideMerge(PgClient.layer({url:Redacted.make(url)})))
 const runtime=ManagedRuntime.make(layer)
 const web=HttpApp.toWebHandlerLayer(HttpRouter.concat(prospectingApi(run=>Effect.flatMap(requireSession,({session})=>run(session))),outreachPublicApi),layer)
 afterEach(()=>{vi.unstubAllEnvs();fail=false;event="delivered"})
 afterAll(async()=>{await web.dispose();await runtime.dispose();await db.end()})
 const fixture=async()=>{
  const accountId=randomUUID(),businessId=randomUUID(),userId=randomUUID(),cookie=randomUUID()
  await db.query("INSERT INTO accounts(id,name) VALUES($1,'TEST prospects')",[accountId])
  await db.query("INSERT INTO users(id,email,password_hash) VALUES($1,$2,'TEST')",[userId,`${userId}@example.test`])
  await db.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",[accountId,userId])
  await db.query("INSERT INTO businesses(id,account_id,name) VALUES($1,$2,'TEST prospects')",[businessId,accountId])
  await db.query("INSERT INTO sessions(id,account_id,user_id,expires_at,token_digest) VALUES($1,$2,$3,now()+interval '1 hour',encode(sha256(convert_to($1::uuid::text,'UTF8')),'hex'))",[cookie,accountId,userId])
  for(const provider of ["resend","serper"])await db.query("INSERT INTO research_connections(business_id,account_id,provider,credential_ciphertext,credential_hint,status,connected_by_user_id) VALUES($1,$2,$3,$4,'1234','ACTIVE',$5)",[businessId,accountId,provider,ads.cipher!.encrypt(fakeKey,`research:${businessId}:${provider}`),userId])
  const ctx={accountId,businessId,userId}
  const list=await runtime.runPromise(createProspectList(ctx,{name:"Potential partners"}))
  const obs=randomUUID()
  await db.query(`INSERT INTO research_observations(id,account_id,business_id,request_key,source,operation,subject,question,params,status,findings,requested_by_user_id,observed_at)
   VALUES($1,$2,$3,$4,'CONNECTED_ACCOUNT','local_business.read','Shops','Find shops','{}','OBSERVED',$5,$6,now())`,[obs,accountId,businessId,createHash("sha256").update(obs).digest("hex"),{operation:"search",answer:{places:[{title:"A shop",placeId:"place-1",rating:3,ratingCount:4,address:"Test street"}]}},userId])
  const imported=await runtime.runPromise(importProspects(ctx,{listId:list["id"],observationId:obs}))
  expect(imported.imported).toBe(1)
  const prospect=(await db.query("SELECT id FROM prospects WHERE list_id=$1",[list["id"]])).rows[0].id as string
  const call=(action:string,body:unknown={},token:string=cookie)=>web.handler(new Request(`http://localhost/api/businesses/${businessId}/prospects${action?`/${action}`:""}`,{method:action?"POST":"GET",headers:{"content-type":"application/json",cookie:`or_session=${token}`},...(action?{body:JSON.stringify(body)}:{})}))
  await call("sender",{sender:"hello@example.test",postalAddress:"10 Test Street"})
  return {ctx,listId:String(list["id"]),obs,prospect,call,cookie}
 }
 it("isolates records, imports idempotently and preserves observed signals",async()=>{
  const f=await fixture(),other=await fixture()
  expect((await f.call("",{},"")).status).toBe(401)
  expect((await f.call("",{},other.cookie)).status).toBe(404)
  expect(await runtime.runPromise(importProspects(f.ctx,{listId:f.listId,observationId:f.obs}))).toMatchObject({imported:1})
  expect((await db.query("SELECT count(*) AS n FROM prospects WHERE list_id=$1",[f.listId])).rows[0].n).toBe("1")
  expect((await db.query("SELECT count(*) AS n FROM prospect_evidence WHERE prospect_id=$1",[f.prospect])).rows[0].n).toBe("1")
  expect(await runtime.runPromise(Effect.either(importProspects(other.ctx,{listId:other.listId,observationId:f.obs})))).toMatchObject({_tag:"Left"})
  const data=await runtime.runPromise(readProspecting(f.ctx))
  expect(data.signals.map(s=>s["kind"])).toEqual(expect.arrayContaining(["LOW_RATING","FEW_REVIEWS","NO_LISTED_WEBSITE"]))
 })
 it("rejects stale stage updates and revoked monitoring or sending authority",async()=>{
  vi.stubEnv("PUBLIC_API_BASE_URL","https://api.example.test")
  const f=await fixture(),before=sent,searchBefore=searches
  expect((await f.call("stage",{prospectId:f.prospect,revision:1,stage:"READY",notes:"Reviewed source"})).status).toBe(200)
  expect((await f.call("stage",{prospectId:f.prospect,revision:1,stage:"LOST",notes:"Stale edit"})).status).toBe(409)
  await f.call("contact",{prospectId:f.prospect,email:"requested@example.test",state:"OPTED_IN",note:"Requested information",revision:1})
  const draft=await runtime.runPromise(prepareOutreach(f.ctx,{prospectId:f.prospect,subject:"Information",body:"Requested information"}))
  await f.call("approve",{id:draft["id"]})
  const monitor=Schema.decodeUnknownSync(Schema.Struct({data:Schema.Struct({id:Schema.UUID})}))(await (await f.call("monitor",{listId:f.listId,query:"shops in York"})).json())
  await f.call("toggle",{id:monitor.data.id,enabled:true})
  await db.query("DELETE FROM account_users WHERE account_id=$1 AND user_id=$2",[f.ctx.accountId,f.ctx.userId])
  await runtime.runPromise(sendOutreachOnce)
  await runtime.runPromise(monitorProspectsOnce)
  expect(sent).toBe(before)
  expect(searches).toBe(searchBefore)
  expect((await db.query("SELECT status FROM outreach_messages WHERE id=$1",[draft["id"]])).rows[0].status).toBe("CANCELLED")
  expect((await db.query("SELECT enabled FROM prospect_monitors WHERE id=$1",[monitor.data.id])).rows[0].enabled).toBe(false)
 })
 it("paginates within the selected list without crossing business boundaries",async()=>{
  const f=await fixture()
  await db.query(`INSERT INTO prospects(business_id,list_id,identity_key,name,observation_id,observed_at)
   SELECT $1,$2,'page-'||n,'Shop '||n,$3,now() FROM generate_series(1,105) n`,[f.ctx.businessId,f.listId,f.obs])
  const first=await runtime.runPromise(readProspecting(f.ctx,{listId:f.listId,offset:0}))
  const second=await runtime.runPromise(readProspecting(f.ctx,{listId:f.listId,offset:100}))
  expect(first.prospects).toHaveLength(100)
  expect(second.prospects).toHaveLength(6)
  expect(second.nextOffset).toBeNull()
  expect(first.prospects.some(a=>second.prospects.some(b=>a["id"]===b["id"]))).toBe(false)
 })
 it("requires opt-in and exact approval, sends once, reads back and suppresses unsubscribe",async()=>{
  vi.stubEnv("PUBLIC_API_BASE_URL","https://api.example.test")
  const f=await fixture(),start=sent
  expect((await f.call("contact",{prospectId:f.prospect,email:"person@example.test",state:"RESEARCH_ONLY",note:"Public listing",revision:1})).status).toBe(200)
  const draft=await runtime.runPromise(prepareOutreach(f.ctx,{prospectId:f.prospect,subject:"A useful idea",body:"Requested information."}))
  expect((await f.call("approve",{id:draft["id"]})).status).toBe(409)
  expect(sent).toBe(start)
  expect((await f.call("contact",{prospectId:f.prospect,email:"person@example.test",state:"OPTED_IN",note:"Requested details by email at our event",revision:2})).status).toBe(200)
  const input={prospectId:f.prospect,subject:"Requested details",body:"Here are the details you requested."}
  const a=await runtime.runPromise(prepareOutreach(f.ctx,input)),b=await runtime.runPromise(prepareOutreach(f.ctx,input))
  expect(a["id"]).toBe(b["id"])
  expect((await f.call("approve",{id:a["id"]})).status).toBe(200)
  expect((await f.call("approve",{id:a["id"]})).status).toBe(409)
  await runtime.runPromise(Effect.all([sendOutreachOnce,sendOutreachOnce],{concurrency:"unbounded"}))
  expect(sent).toBe(start+1)
  expect((await db.query("SELECT status FROM outreach_messages WHERE id=$1",[a["id"]])).rows[0].status).toBe("ACCEPTED")
  await runtime.runPromise(refreshOutreachOnce)
  expect((await db.query("SELECT status FROM outreach_messages WHERE id=$1",[a["id"]])).rows[0].status).toBe("DELIVERED")
  await expect(db.query("UPDATE outreach_messages SET subject='Changed' WHERE id=$1",[a["id"]])).rejects.toMatchObject({code:"23514"})
  const body=String((await db.query("SELECT body FROM outreach_messages WHERE id=$1",[a["id"]])).rows[0].body)
  const unsubscribe=body.split("Unsubscribe: ")[1]!
  expect((await web.handler(new Request(unsubscribe))).status).toBe(200)
  expect((await db.query("SELECT count(*) AS n FROM outreach_suppressions WHERE business_id=$1",[f.ctx.businessId])).rows[0].n).toBe("0")
  expect((await web.handler(new Request(unsubscribe,{method:"POST"}))).status).toBe(200)
  expect((await f.call("contact",{prospectId:f.prospect,email:"person@example.test",state:"OPTED_IN",note:"Old permission",revision:4})).status).toBe(409)
 })
 it("does not replay an unknown send or send a stale contact",async()=>{
  vi.stubEnv("PUBLIC_API_BASE_URL","https://api.example.test")
  const f=await fixture(),start=sent
  await f.call("contact",{prospectId:f.prospect,email:"requested@example.test",state:"OPTED_IN",note:"Requested information",revision:1})
  const draft=await runtime.runPromise(prepareOutreach(f.ctx,{prospectId:f.prospect,subject:"Requested information",body:"Information."}))
  await f.call("approve",{id:draft["id"]})
  fail=true
  await runtime.runPromise(sendOutreachOnce)
  await runtime.runPromise(sendOutreachOnce)
  expect(sent).toBe(start+1)
  expect((await db.query("SELECT status FROM outreach_messages WHERE id=$1",[draft["id"]])).rows[0].status).toBe("UNKNOWN")
  const stale=await runtime.runPromise(prepareOutreach(f.ctx,{prospectId:f.prospect,subject:"Other details",body:"More information."}))
  await f.call("approve",{id:stale["id"]})
  await f.call("contact",{prospectId:f.prospect,email:"requested@example.test",state:"SUPPRESSED",note:"Asked us to stop",revision:2})
  await runtime.runPromise(sendOutreachOnce)
  expect(sent).toBe(start+1)
  expect((await db.query("SELECT status FROM outreach_messages WHERE id=$1",[stale["id"]])).rows[0].status).toBe("CANCELLED")
 })
 it("blocks stale sender settings, records bounces and recovers interrupted monitoring without replay",async()=>{
  vi.stubEnv("PUBLIC_API_BASE_URL","https://api.example.test")
  const f=await fixture(),start=sent
  await f.call("contact",{prospectId:f.prospect,email:"opted@example.test",state:"OPTED_IN",note:"Requested email",revision:1})
  const stale=await runtime.runPromise(prepareOutreach(f.ctx,{prospectId:f.prospect,subject:"Details",body:"Requested details"}))
  await f.call("approve",{id:stale["id"]})
  await f.call("sender",{sender:"updated@example.test",postalAddress:"20 Test Street"})
  await runtime.runPromise(sendOutreachOnce)
  expect(sent).toBe(start)
  const fresh=await runtime.runPromise(prepareOutreach(f.ctx,{prospectId:f.prospect,subject:"Details",body:"Requested details"}))
  await f.call("approve",{id:fresh["id"]})
  await runtime.runPromise(sendOutreachOnce)
  event="bounced"
  await runtime.runPromise(refreshOutreachOnce)
  expect((await db.query("SELECT count(*) AS n FROM outreach_suppressions WHERE business_id=$1",[f.ctx.businessId])).rows[0].n).toBe("1")
  const monitor=Schema.decodeUnknownSync(Schema.Struct({data:Schema.Struct({id:Schema.UUID})}))(await (await f.call("monitor",{listId:f.listId,query:"shops in Oxford"})).json())
  await db.query("UPDATE prospect_monitors SET enabled=true,enabled_by=$2,running_since=now()-interval '20 minutes',next_run_at=now()+interval '1 day',last_status='RUNNING' WHERE id=$1",[monitor.data.id,f.ctx.userId])
  await db.query("INSERT INTO prospect_monitor_runs(monitor_id,status,started_at) VALUES($1,'RUNNING',now()-interval '20 minutes')",[monitor.data.id])
  const before=searches
  await runtime.runPromise(monitorProspectsOnce)
  expect(searches).toBe(before)
  expect((await db.query("SELECT last_status FROM prospect_monitors WHERE id=$1",[monitor.data.id])).rows[0].last_status).toBe("INTERRUPTED")
  await f.call("toggle",{id:monitor.data.id,enabled:false})
 })
 it("runs only operator-enabled monitors, imports evidence, and waits a day",async()=>{
  const f=await fixture(),before=searches
  const monitor=await f.call("monitor",{listId:f.listId,query:"shops in London"})
  const payload=await monitor.json() as {data:{id:string}}
  await runtime.runPromise(monitorProspectsOnce)
  expect(searches).toBe(before)
  await f.call("toggle",{id:payload.data.id,enabled:true})
  await runtime.runPromise(monitorProspectsOnce)
  expect(searches).toBe(before+1)
  await runtime.runPromise(monitorProspectsOnce)
  expect(searches).toBe(before+1)
  expect((await db.query("SELECT last_status FROM prospect_monitors WHERE id=$1",[payload.data.id])).rows[0].last_status).toBe("OBSERVED")
  expect((await db.query("SELECT count(*) AS n FROM prospects WHERE list_id=$1",[f.listId])).rows[0].n).toBe("2")
  await f.call("toggle",{id:payload.data.id,enabled:false})
 })
})
