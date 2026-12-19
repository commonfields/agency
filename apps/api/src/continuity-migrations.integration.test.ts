import { randomUUID } from "node:crypto"
import { describe,it,expect } from "vitest"
import pg from "pg"
import { migrate } from "@openrecord/db/migrate"
const url=process.env["TEST_DATABASE_URL"]??""
const suite=url?describe:describe.skip
suite("continuity migration replay",()=>{
 it("preserves connection feedback and new state when every migration replays",async()=>{
  const pool=new pg.Pool({connectionString:url})
  let account:string|undefined
  try{
   account=(await pool.query("INSERT INTO accounts(name) VALUES('TEST migration replay') RETURNING id")).rows[0].id
   const business=(await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST replay') RETURNING id",[account])).rows[0].id
   const item=randomUUID()
   await pool.query("INSERT INTO decision_feedback(account_id,business_id,kind,item_id,verdict,title) VALUES($1,$2,'CONNECTION_REQUEST',$3,'REJECTED','TEST connection')",[account,business,item])
   await migrate(url)
   expect((await pool.query("SELECT kind FROM decision_feedback WHERE item_id=$1",[item])).rows[0].kind).toBe("CONNECTION_REQUEST")
   expect((await pool.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name='mcp_connections' AND column_name='auth_kind'")).rows[0].n).toBe(1)
  }finally{if(account)await pool.query("DELETE FROM accounts WHERE id=$1",[account]);await pool.end()}
 },120000)
})
