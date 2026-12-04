import { Context, Effect, Option, Schema } from "effect"
import { SqlClient } from "@effect/sql"
import { HttpRouter, HttpServerResponse } from "@effect/platform"
import { credentialFor } from "./research/endpoints/run.js"
import { runResearch } from "./research/tools.js"
import { digest, importProspects } from "./prospecting.js"

export class OutreachHttp extends Context.Tag("OutreachHttp")<OutreachHttp, {
 call: (key:string,path:string,body?:unknown,idempotency?:string) => Promise<{ status:number; body:unknown }>
}>() {}
const ResendResult = Schema.Struct({ id:Schema.UUID })
const Readback = Schema.Struct({ id:Schema.UUID,from:Schema.String,to:Schema.Array(Schema.String),subject:Schema.String,text:Schema.NullOr(Schema.String),last_event:Schema.optional(Schema.String) })
const call = (key:string,path:string,body?:unknown,idempotency?:string) => Effect.gen(function*() {
 const service=yield* Effect.serviceOption(OutreachHttp)
 return yield* Effect.tryPromise({ try:async()=> {
  if(Option.isSome(service))return service.value.call(key,path,body,idempotency)
  const r=await fetch(`https://api.resend.com${path}`,{method:body===undefined?"GET":"POST",redirect:"error",signal:AbortSignal.timeout(15_000),
   headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json",...(idempotency?{"Idempotency-Key":idempotency}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})})
  const text=await r.text()
  return {status:r.status,body:text.length<100_000?JSON.parse(text):null}
 },catch:()=>new Error("ProviderOutcomeUnknown") })
})
/** Claim before sending. Interrupted attempts are never automatically sent again. */
export const sendOutreachOnce = Effect.gen(function*() {
 const sql=yield* SqlClient.SqlClient
 yield* sql`UPDATE outreach_messages m SET status='CANCELLED',failure='PermissionRevoked' WHERE m.status='APPROVED' AND NOT EXISTS(
  SELECT 1 FROM businesses b JOIN account_users u ON u.account_id=b.account_id AND u.user_id=m.approved_by WHERE b.id=m.business_id AND b.archived_at IS NULL)`
 yield* sql`UPDATE outreach_messages SET status='UNKNOWN' ,failure='InterruptedSend' WHERE status='SENDING' AND attempted_at<now()-interval '5 minutes'`
 const message=yield* sql.withTransaction(Effect.gen(function*() {
  const candidate=(yield* sql`SELECT business_id FROM outreach_messages WHERE status='APPROVED' ORDER BY approved_at LIMIT 1`)[0]
  if(!candidate)return null
  yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${`outreach:${String(candidate["business_id"])}`},0))`
  const m=(yield* sql`SELECT m.* FROM outreach_messages m JOIN businesses b ON b.id=m.business_id
   JOIN account_users u ON u.account_id=b.account_id AND u.user_id=m.approved_by
   WHERE m.status='APPROVED' AND m.business_id=${candidate["business_id"] as string} AND b.archived_at IS NULL ORDER BY m.approved_at FOR UPDATE OF m SKIP LOCKED LIMIT 1`)[0]
  if(!m)return null
  const p=(yield* sql`SELECT * FROM prospects WHERE id=${m["prospect_id"] as string} FOR UPDATE`)[0]
  const s=(yield* sql`SELECT revision FROM outreach_settings WHERE business_id=${m["business_id"] as string} FOR SHARE`)[0]
  const origin=new URL(process.env["PUBLIC_API_BASE_URL"] ?? process.env["APP_BASE_URL"] ?? "http://localhost:3001").origin
  const validFooter=String(m["body"]).split("Unsubscribe: ").at(-1)?.startsWith(`${origin}/api/outreach/unsubscribe/`) === true
  const suppressed=(yield* sql`SELECT 1 FROM outreach_suppressions WHERE business_id=${m["business_id"] as string} AND email=${m["recipient"] as string}`)[0]
  if(!validFooter || !p || p["contact_state"]!=="OPTED_IN" || p["contact_revision"]!==m["contact_revision"] || p["email"]!==m["recipient"] || s?.["revision"]!==m["sender_revision"] || suppressed){
   yield* sql`UPDATE outreach_messages SET status='CANCELLED',failure='PermissionOrSenderChanged' WHERE id=${m["id"] as string}`;return null
  }
  const key=yield* credentialFor(String(m["business_id"]),"resend")
  if(!key){yield* sql`UPDATE outreach_messages SET status='FAILED',failure='ResendNotConnected' WHERE id=${m["id"] as string}`;return null}
  yield* sql`UPDATE outreach_messages SET status='SENDING',attempted_at=now() WHERE id=${m["id"] as string}`
  return {id:String(m["id"]),businessId:String(m["business_id"]),recipient:String(m["recipient"]),sender:String(m["sender"]),subject:String(m["subject"]),body:String(m["body"]),key}
 }))
 if(!message)return false
 const result=yield* call(message.key,"/emails",{from:message.sender,to:[message.recipient],subject:message.subject,text:message.body},`openrecord-outreach/${message.id}`).pipe(Effect.either)
 if(result._tag==="Left") {yield* sql`UPDATE outreach_messages SET status='UNKNOWN',failure='ProviderOutcomeUnknown' WHERE id=${message.id} AND status='SENDING'`;return true}
 const decoded=Schema.decodeUnknownEither(ResendResult)(result.right.body)
 if(result.right.status<200 || result.right.status>=300 || decoded._tag==="Left") {
  const ambiguous=result.right.status>=500 || result.right.status===429 || (result.right.status>=200 && result.right.status<300)
  yield* sql`UPDATE outreach_messages SET status=${ambiguous?"UNKNOWN":"FAILED"},failure=${ambiguous?"ProviderOutcomeUnknown":"ProviderRejected"} WHERE id=${message.id} AND status='SENDING'`
 }else{
  yield* sql`UPDATE outreach_messages SET status='ACCEPTED',provider_id=${decoded.right.id} WHERE id=${message.id} AND status='SENDING'`
  // Sent means contacted, unless the team already moved it further along.
  yield* sql`UPDATE prospects SET stage='CONTACTED',revision=revision+1,updated_at=now() FROM outreach_messages m WHERE m.id=${message.id} AND prospects.id=m.prospect_id AND prospects.stage IN ('NEW','RESEARCHING','READY')`
 }
 return true
})
export const refreshOutreachOnce = Effect.gen(function*() {
 const sql=yield* SqlClient.SqlClient
 const m=(yield* sql`UPDATE outreach_messages SET last_checked_at=now() WHERE id=(SELECT id FROM outreach_messages WHERE status IN ('ACCEPTED','DELIVERED') AND provider_id IS NOT NULL AND (last_checked_at IS NULL OR last_checked_at<now()-interval '1 hour') AND created_at>now()-interval '30 days' ORDER BY last_checked_at NULLS FIRST FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`)[0]
 if(!m)return false
 const key=yield* credentialFor(String(m["business_id"]),"resend")
 if(!key)return false
 const result=yield* call(key,`/emails/${String(m["provider_id"])}`).pipe(Effect.either)
 if(result._tag==="Left" || result.right.status!==200)return false
 const parsed=Schema.decodeUnknownEither(Readback)(result.right.body)
 if(parsed._tag==="Left")return false
 const r=parsed.right
 if(r.id!==m["provider_id"] || r.from!==m["sender"] || r.to.length!==1 || r.to[0]!==m["recipient"] || r.subject!==m["subject"] || r.text!==m["body"]){
  yield* sql`UPDATE outreach_messages SET status='UNKNOWN',failure='ReadbackMismatch' WHERE id=${m["id"] as string}`;return false
 }
 const status=r.last_event==="bounced"?"BOUNCED":r.last_event==="complained"?"COMPLAINED":["delivered","opened","clicked"].includes(r.last_event??"")?"DELIVERED":"ACCEPTED"
 yield* sql.withTransaction(Effect.gen(function*(){
  yield* sql`UPDATE outreach_messages SET status=${status} WHERE id=${m["id"] as string}`
  if(status==="BOUNCED" || status==="COMPLAINED")yield* sql`INSERT INTO outreach_suppressions(business_id,email,reason) VALUES(${m["business_id"] as string},${m["recipient"] as string},${status}) ON CONFLICT DO NOTHING`
 }))
 return true
})
/** "dentist in Mumbai" or "cafe in Austin, US": the kind, the city and an optional country code. */
export const parseMonitorQuery=(query:string)=>{
 const m=query.trim().match(/^(.{2,60}?)\s+in\s+(.{2,80}?)(?:,\s*([A-Za-z]{2}))?$/i)
 return m?{category:m[1]!,city:m[2]!,...(m[3]?{country:m[3].toUpperCase()}:{})}:null
}
/** One scheduled paid search per monitor per day; an interrupted claim is recorded, never replayed. */
export const monitorProspectsOnce = Effect.gen(function*() {
 const sql=yield* SqlClient.SqlClient
 yield* sql`UPDATE prospect_monitors m SET enabled=false,revision=revision+1,last_error='PermissionRevoked' WHERE enabled AND NOT EXISTS(
 SELECT 1 FROM businesses b JOIN account_users u ON u.account_id=b.account_id AND u.user_id=m.enabled_by WHERE b.id=m.business_id AND b.archived_at IS NULL)`
 yield* sql`UPDATE prospect_monitor_runs SET status='INTERRUPTED' ,finished_at=now() WHERE status='RUNNING' AND started_at<now()-interval '10 minutes'`
 yield* sql`UPDATE prospect_monitors SET last_status='INTERRUPTED',running_since=NULL WHERE running_since<now()-interval '10 minutes'`
 const m=yield* sql.withTransaction(Effect.gen(function*(){
  const row=(yield* sql`SELECT m.*,b.account_id FROM prospect_monitors m JOIN businesses b ON b.id=m.business_id JOIN account_users u ON u.account_id=b.account_id AND u.user_id=m.enabled_by
   WHERE m.enabled AND b.archived_at IS NULL AND m.running_since IS NULL AND m.next_run_at<=now() ORDER BY m.next_run_at FOR UPDATE OF m SKIP LOCKED LIMIT 1`)[0]
  if(!row)return null
  const run=(yield* sql`INSERT INTO prospect_monitor_runs(monitor_id,status) VALUES(${row["id"] as string},'RUNNING') RETURNING id`)[0]!
  yield* sql`UPDATE prospect_monitors SET running_since=now(),next_run_at=now()+interval '24 hours',last_status='RUNNING',last_error=NULL WHERE id=${row["id"] as string}`
  return {runId:String(run["id"]),id:String(row["id"]),business_id:String(row["business_id"]),account_id:String(row["account_id"]),enabled_by:String(row["enabled_by"]),query:String(row["query"]),revision:Number(row["revision"]),list_id:String(row["list_id"])}
 }))
 if(!m)return false
 const ctx={businessId:String(m["business_id"]),accountId:String(m["account_id"]),userId:String(m["enabled_by"])}
 // A connected Maps provider adds ratings and reviews, so it goes first; without one, "dentist in Mumbai, IN" runs the built-in map search.
 const provider=(yield* credentialFor(String(m["business_id"]),"serper"))!==null
 const where=provider?null:parseMonitorQuery(String(m["query"]))
 const result=yield* (where
  ? runResearch(ctx,{capability:"places.search",question:`Monitor new businesses: ${String(m["query"])}`.slice(0,500),input:{...where,limit:300}},m.runId)
  : runResearch(ctx,{capability:"local_business.read",question:`Monitor public business opportunities: ${String(m["query"])}`.slice(0,500),input:{operation:"search",parameters:{q:String(m["query"])}}},m.runId)).pipe(Effect.either)
 const data=result._tag==="Right"?Schema.decodeUnknownEither(Schema.Struct({observationId:Schema.UUID,status:Schema.String}))(result.right.data):null
 let status="FAILED",observation:string|null=null,imported=0
 if(data?._tag==="Right"){
  observation=data.right.observationId
  if(data.right.status==="OBSERVED"){
   const importResult=yield* sql.withTransaction(Effect.gen(function*(){
    const current=(yield* sql`SELECT enabled,revision FROM prospect_monitors WHERE id=${m["id"] as string} FOR UPDATE`)[0]
    if(!current?.["enabled"] || current["revision"]!==m["revision"])return null
    return yield* importProspects(ctx,{listId:String(m["list_id"]),observationId:observation})
   })).pipe(Effect.either)
   if(importResult._tag==="Right" && importResult.right){status="OBSERVED";imported=importResult.right.imported}
  }else if(data.right.status==="NO_DATA")status="NO_DATA"
 }
 yield* sql.withTransaction(Effect.gen(function*(){
  yield* sql`UPDATE prospect_monitor_runs SET status=${status},observation_id=${observation},imported=${imported},finished_at=now() WHERE id=${m.runId} AND status='RUNNING'`
  yield* sql`UPDATE prospect_monitors SET last_status=${status},last_observation_id=${observation},last_error=${status==="FAILED"?"ResearchUnavailableOrMonitorChanged":null},running_since=NULL WHERE id=${m["id"] as string}`
 }))
 return true
})
export const prospectScheduler = Effect.forever(Effect.all([sendOutreachOnce,refreshOutreachOnce,monitorProspectsOnce],{concurrency:1}).pipe(
 Effect.catchAllCause(()=>Effect.logWarning("Prospecting worker cycle failed; durable states retained")),Effect.andThen(Effect.sleep("30 seconds"))))

const tokenValid=(s:string)=>/^[a-f0-9]{64}$/.test(s)
export const unsubscribeOutreach = (token:string) => Effect.gen(function*(){
 const sql=yield* SqlClient.SqlClient
 if(!tokenValid(token))return false
 return yield* sql.withTransaction(Effect.gen(function*(){
  const m=(yield* sql`SELECT business_id,recipient FROM outreach_messages WHERE unsubscribe_digest=${digest(token)}`)[0]
  if(!m)return false
  yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${`outreach:${String(m["business_id"])}`},0))`
  yield* sql`INSERT INTO outreach_suppressions(business_id,email,reason) VALUES(${m["business_id"] as string},${m["recipient"] as string},'UNSUBSCRIBED') ON CONFLICT DO NOTHING`
  yield* sql`UPDATE prospects SET contact_state='SUPPRESSED',contact_revision=contact_revision+1 WHERE business_id=${m["business_id"] as string} AND email=${m["recipient"] as string} AND contact_state<>'SUPPRESSED'`
  yield* sql`UPDATE outreach_messages SET status='CANCELLED',failure='Unsubscribed' WHERE business_id=${m["business_id"] as string} AND recipient=${m["recipient"] as string} AND status IN ('DRAFT','APPROVED')`
  return true
 }))
})
export const outreachPublicApi = HttpRouter.empty.pipe(
 HttpRouter.get("/api/outreach/unsubscribe/:token",Effect.gen(function*(){
  const {params}=yield* HttpRouter.RouteContext
  if(!tokenValid(params["token"]??""))return HttpServerResponse.text("Not found",{status:404})
  return HttpServerResponse.text('<!doctype html><meta name="referrer" content="no-referrer"><title>Unsubscribe</title><h1>Stop these emails</h1><form method="post"><button>Unsubscribe</button></form>',{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":"default-src 'none'; form-action 'self'; frame-ancestors 'none'"}})
 })),
 HttpRouter.post("/api/outreach/unsubscribe/:token",Effect.gen(function*(){
  const {params}=yield* HttpRouter.RouteContext
  const ok=yield* unsubscribeOutreach(params["token"]??"")
  return HttpServerResponse.text(ok?"You are unsubscribed. No further emails will be sent.":"Not found",{status:ok?200:404,headers:{"cache-control":"no-store"}})
 }).pipe(Effect.catchAll(()=>Effect.succeed(HttpServerResponse.text("Please try again",{status:503})))))
)
