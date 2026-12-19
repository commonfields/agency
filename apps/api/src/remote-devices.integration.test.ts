import { randomUUID } from "node:crypto"
import { afterAll,describe,it,expect } from "vitest"
import { HttpApp } from "@effect/platform"
import { Effect,Layer,Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { AuthRepositoryLive } from "@openrecord/db"
import pg from "pg"
import { remoteDevicesApi,remoteOrigin } from "./remote-devices.js"
import { requireSession } from "./router.js"
const url=process.env["TEST_DATABASE_URL"]??""
const suite=url?describe:describe.skip
suite("remote device invitations (real PostgreSQL)",()=>{
 const pool=new pg.Pool({connectionString:url})
 const repos=AuthRepositoryLive.pipe(Layer.provideMerge(PgClient.layer({url:Redacted.make(url)})))
 const web=HttpApp.toWebHandlerLayer(remoteDevicesApi(run=>Effect.flatMap(requireSession,({session})=>run(session))),repos)
 afterAll(async()=>{await web.dispose();await pool.end()})
 const fixture=async()=>{
  const account=(await pool.query("INSERT INTO accounts(name) VALUES('TEST devices') RETURNING id")).rows[0].id as string
  const user=(await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id",[`device-${randomUUID()}@example.test`])).rows[0].id as string
  await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",[account,user])
  const cookie=(await pool.query("INSERT INTO sessions(account_id,user_id,token_digest,expires_at) SELECT $1,$2,encode(sha256(convert_to(u::text,'UTF8')),'hex'),now()+interval '1 hour' FROM gen_random_uuid() u RETURNING id",[account,user])).rows[0].id as string
  // Native session tokens are not the session row id. Use a fixture token with its digest explicitly.
  const token=randomUUID();await pool.query("UPDATE sessions SET token_digest=encode(sha256(convert_to($2,'UTF8')),'hex') WHERE id=$1",[cookie,token])
  return {account,user,cookie:`or_session=${token}`}
 }
 const req=(path:string,method="GET",body?:unknown,cookie?:string,origin?:string)=>web.handler(new Request(`http://localhost${path}`,{method,headers:{...(cookie?{cookie}:{}),...(body?{"content-type":"application/json"}:{}),...(origin?{origin}:{})},...(body?{body:JSON.stringify(body)}:{})}))
 it("grants a single device once, never returns stored credentials, and revokes its session",async()=>{
  const f=await fixture(),other=await fixture()
  const invite=await req("/api/devices/invitations","POST",{},f.cookie)
  expect(invite.status).toBe(201)
  const issued=await invite.json() as {id:string;url:string}
  const token=new URLSearchParams(new URL(issued.url).hash.slice(1)).get("token")!
  const list=await (await req("/api/devices","GET",undefined,f.cookie)).json()
  expect(JSON.stringify(list)).not.toContain(token)
  expect((await req("/api/devices/invitations","POST",{},f.cookie,"https://attacker.test")).status).toBe(403)
  expect((await req("/api/devices/redeem","POST",{token,label:"Phone"},undefined,"https://attacker.test")).status).toBe(403)
  const results=await Promise.all([req("/api/devices/redeem","POST",{token,label:"Phone"}),req("/api/devices/redeem","POST",{token,label:"Phone"})])
  expect(results.map(r=>r.status).sort()).toEqual([200,404])
  const connected=results.find(r=>r.status===200)!
  const cookie=connected.headers.get("set-cookie")!.split(";")[0]!
  expect((await req("/api/devices","GET",undefined,cookie)).status).toBe(200)
  const device=(await (await req("/api/devices","GET",undefined,f.cookie)).json() as {devices:Array<{id:string}>}).devices[0]!
  expect((await req(`/api/devices/${device.id}`,"DELETE",undefined,other.cookie)).status).toBe(404)
  expect((await req(`/api/devices/${device.id}`,"DELETE",undefined,f.cookie)).status).toBe(200)
  expect((await req("/api/devices","GET",undefined,cookie)).status).toBe(401)
  await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])",[[f.account,other.account]])
 },60000)

 it("inspects an invitation and returns a native credential only on explicit native redemption",async()=>{
  const f=await fixture(),other=await fixture()
  const issued=await (await req("/api/devices/invitations","POST",{},f.cookie)).json() as {id:string;url:string}
  const token=new URLSearchParams(new URL(issued.url).hash.slice(1)).get("token")!
  const inspection=await req("/api/devices/inspect","POST",{token})
  expect(inspection.status).toBe(200)
  expect(await inspection.json()).toMatchObject({accountName:"TEST devices",expiresAt:expect.any(String)})
  expect((await req("/api/devices/redeem","POST",{token,label:"Phone",delivery:"native"},other.cookie)).status).toBe(409)
  const response=await req("/api/devices/redeem","POST",{token,label:"Phone",delivery:"native"})
  expect(response.status).toBe(200)
  const connected=await response.json() as {connected:boolean;token:string;deviceId:string}
  expect(connected).toMatchObject({connected:true,token:expect.any(String),deviceId:expect.any(String)})
  expect((await req("/api/devices","GET",undefined,`or_session=${connected.token}`)).status).toBe(200)
  expect(JSON.stringify((await pool.query("SELECT token_sha256 FROM device_invitations WHERE id=$1",[issued.id])).rows)).not.toContain(token)
  await pool.query("DELETE FROM accounts WHERE id=ANY($1::uuid[])",[[f.account,other.account]])
 },60000)
 it("membership removal revokes paired sessions permanently",async()=>{
  const f=await fixture()
  const issued=await (await req("/api/devices/invitations","POST",{},f.cookie)).json() as {id:string;url:string}
  const token=new URLSearchParams(new URL(issued.url).hash.slice(1)).get("token")!
  const response=await req("/api/devices/redeem","POST",{token,label:"Phone"})
  expect(response.status).toBe(200)
  const cookie=response.headers.get("set-cookie")!.split(";")[0]!
  await pool.query("DELETE FROM account_users WHERE account_id=$1 AND user_id=$2",[f.account,f.user])
  expect((await req("/api/devices","GET",undefined,cookie)).status).toBe(401)
  await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",[f.account,f.user])
  expect((await req("/api/devices","GET",undefined,cookie)).status).toBe(401)
  await pool.query("DELETE FROM accounts WHERE id=$1",[f.account])
 })
 it("refuses expired and revoked invitations without creating sessions",async()=>{
  const f=await fixture()
  for(const expired of [true,false]){
   const issued=await (await req("/api/devices/invitations","POST",{},f.cookie)).json() as {id:string;url:string}
   const token=new URLSearchParams(new URL(issued.url).hash.slice(1)).get("token")!
   if(expired)await pool.query("UPDATE device_invitations SET expires_at=now()-interval '1 second' WHERE id=$1",[issued.id])
   else expect((await req(`/api/devices/invitations/${issued.id}`,"DELETE",undefined,f.cookie)).status).toBe(200)
   expect((await req("/api/devices/redeem","POST",{token,label:"Phone"})).status).toBe(404)
  }
  expect(remoteOrigin("http://192.168.1.2:3000")).toBeNull()
  expect(remoteOrigin("https://user:password@example.test")).toBeNull()
  expect(remoteOrigin("https://example.test/?server=evil")).toBeNull()
  expect(remoteOrigin("https://example.test")).toBe("https://example.test")
  await pool.query("DELETE FROM accounts WHERE id=$1",[f.account])
 })
})
