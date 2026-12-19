import {randomUUID,createHash} from "node:crypto"
import {afterAll,describe,it,expect} from "vitest"
import {Effect,Redacted} from "effect"
import {PgClient} from "@effect/sql-pg"
import pg from "pg"
import {mediaBytes} from "./agent-media.js"
const url=process.env["TEST_DATABASE_URL"]??""
const suite=url?describe:describe.skip
suite("private model media",()=>{
 const pool=new pg.Pool({connectionString:url})
 afterAll(()=>pool.end())
 it("loads only this owner's unexpired files, even inside the same account and business",async()=>{
  const account=(await pool.query("INSERT INTO accounts(name) VALUES('TEST private media') RETURNING id")).rows[0].id as string
  try{
   const users:string[]=[]
   for(let i=0;i<2;i++){const id=(await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id",[`media-${randomUUID()}@example.test`])).rows[0].id as string;users.push(id);await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",[account,id])}
   const business=(await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST media') RETURNING id",[account])).rows[0].id as string
   const bytes=Buffer.from([0xff,0xd8,0xff,0xe0]);const ids:string[]=[]
   for(const owner of users){ids.push((await pool.query("INSERT INTO agent_uploads(account_id,business_id,user_id,name,mime_type,size_bytes,sha256,bytes) VALUES($1,$2,$3,'Image.jpg','image/jpeg',$4,$5,$6) RETURNING id",[account,business,owner,bytes.length,createHash("sha256").update(bytes).digest("hex"),bytes])).rows[0].id)}
   const scope={accountId:account,businessId:business,userId:users[0]!}
   const load=()=>Effect.runPromise(mediaBytes(scope,ids).pipe(Effect.provide(PgClient.layer({url:Redacted.make(url)}))))
   expect([...(await load()).keys()]).toEqual([ids[0]])
   await pool.query("UPDATE agent_uploads SET expires_at=now()-interval '1 second' WHERE id=$1",[ids[0]])
   expect((await load()).size).toBe(0)
  }finally{await pool.query("DELETE FROM accounts WHERE id=$1",[account])}
 })
})
