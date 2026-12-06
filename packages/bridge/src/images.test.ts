import { it,expect } from "vitest"
import { inputImages,withoutImageData } from "./images.js"
import { SessionPool } from "./sessions.js"
import { HarnessJob } from "@openrecord/contracts"
import { Schema } from "effect"
const image={mimeType:"image/jpeg" as const,data:"/9j/"}
it("uses native image content without leaking base64 into transport prose",()=>{
 const contents=[{role:"user" as const,parts:[{text:"Review this"},{inlineData:image}]}]
 expect(inputImages(contents)).toEqual([image])
 expect(JSON.stringify(withoutImageData(contents))).not.toContain(image.data)
 expect(inputImages([{role:"user",parts:[{inlineData:{mimeType:"text/html",data:"bad"}}]}])).toEqual([])
})
it("does not resend images or drop isolation when a warm session continues",async()=>{
 const pool=new SessionPool()
 const job=Schema.decodeUnknownSync(HarnessJob)({id:"00000000-0000-4000-8000-000000000001",lease:"00000000-0000-4000-8000-000000000002",localId:"00000000-0000-4000-8000-000000000003",driver:"claude",model:"test",input:{system:"test",tools:[],contents:[{role:"user",parts:[{text:"Review"},{inlineData:image}]}]}})
 const seen:Array<unknown>=[]
 const start=async()=>({close:()=>{},step:async(_text:string,_signal:AbortSignal,_thought?:unknown,images?:unknown)=>{seen.push(images);return "{}"}})
 try{
  await pool.run(job.localId,job,start,"No bytes in prose",new AbortController().signal)
  const next={...job,input:{...job.input,contents:[...job.input.contents,{role:"model" as const,parts:[{text:"Read"}]},{role:"user" as const,parts:[{text:"Continue"}]}]}}
  const result=await pool.run(job.localId,next,start,"New cold prompt",new AbortController().signal)
  expect(result.warm).toBe(true)
  expect(seen).toEqual([[image],[]])
 }finally{pool.closeAll()}
})
