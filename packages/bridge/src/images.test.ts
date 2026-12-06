import { it,expect } from "vitest"
import { inputImages,inputMedia,withMediaBytes,withoutImageData } from "./images.js"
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
it("fetches referenced files through the job, and notes one that cannot be fetched",async()=>{
 const job=Schema.decodeUnknownSync(HarnessJob)({id:"00000000-0000-4000-8000-000000000001",lease:"00000000-0000-4000-8000-000000000002",localId:"00000000-0000-4000-8000-000000000003",driver:"claude",model:"test",
  input:{system:"test",tools:[],contents:[{role:"user",parts:[{text:"Read"},{media:{upload:"u1",mimeType:"application/pdf",name:"deck.pdf"}},{media:{upload:"u1",mimeType:"application/pdf",name:"deck.pdf"}},{media:{upload:"u2",mimeType:"image/png",name:"lost.png"}}]}]}})
 const asked:string[]=[]
 const out=await withMediaBytes(job,async upload=>{asked.push(upload);if(upload==="u2")throw new Error("gone");return {mimeType:"application/pdf",data:"JVBERi0="}})
 expect(asked).toEqual(["u1","u2"])
 expect(out.input.contents[0]!.parts).toEqual([{text:"Read"},{inlineData:{mimeType:"application/pdf",data:"JVBERi0="}},{inlineData:{mimeType:"application/pdf",data:"JVBERi0="}},{text:"[lost.png could not be loaded]"}])
 // Claude reads PDFs; connectors that only take images get the images, and the PDF's text is in the message.
 expect(inputMedia(out.input.contents).map(m=>m.mimeType)).toEqual(["application/pdf","application/pdf"])
 expect(inputImages(out.input.contents)).toEqual([])
 expect(JSON.stringify(withoutImageData(out.input.contents))).toContain("native document content")
})
it("reads Codex's reported tokens, including the cached part of the input",async()=>{
 const { codexUsage } = await import("./adapters.js")
 expect(codexUsage(['{"type":"thread.started"}','{"type":"turn.completed","usage":{"input_tokens":12000,"cached_input_tokens":9000,"output_tokens":400}}'].join("\n"))).toEqual({promptTokens:12000,outputTokens:400,cachedTokens:9000})
 expect(codexUsage('{"type":"turn.failed"}')).toBeNull()
})
