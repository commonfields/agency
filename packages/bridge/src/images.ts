import { AgentMediaData } from "@openrecord/contracts"
import type { HarnessJob } from "@openrecord/contracts"
import { Schema } from "effect"
/** Every image and PDF in the person's messages, as the model's native file input takes them. */
export const inputMedia=(contents:HarnessJob["input"]["contents"]):AgentMediaData[]=>contents.flatMap(c=>c.role!=="user" ? [] : c.parts.flatMap(p=>{
 if(typeof p!=="object" || p===null || !("inlineData" in p))return []
 const parsed=Schema.decodeUnknownEither(AgentMediaData)(p.inlineData)
 return parsed._tag==="Right" ? [parsed.right] : []
}))
/** Only the images, for connectors that read images but not PDFs (their text is already in the message). */
export const inputImages=(contents:HarnessJob["input"]["contents"]):AgentMediaData[]=>inputMedia(contents).filter(m=>m.mimeType.startsWith("image/"))
/** File bytes go through the provider's native channel, never prose. */
export const withoutImageData=(contents:HarnessJob["input"]["contents"])=>contents.map(c=>({...c,parts:c.parts.map(p=>typeof p==="object" && p!==null && "inlineData" in p ? {text:(p as {inlineData?:{mimeType?:string}}).inlineData?.mimeType==="application/pdf" ? "[User-attached PDF supplied through native document content; its text is also above]" : "[User-attached image supplied through native image content]"} : p)}))
/**
 * A job names uploaded files by reference; this fetches each one through the
 * job's own lease and puts its bytes where the reference was. A file that
 * cannot be fetched becomes a note, never a failed turn.
 */
export const withMediaBytes=async(job:HarnessJob,fetch:(upload:string)=>Promise<AgentMediaData>):Promise<HarnessJob>=>{
 const cache=new Map<string,Promise<AgentMediaData|null>>()
 const get=(upload:string)=>{let p=cache.get(upload);if(!p){p=fetch(upload).catch(()=>null);cache.set(upload,p)}return p}
 const contents=await Promise.all(job.input.contents.map(async c=>({...c,parts:await Promise.all(c.parts.map(async p=>{
  const ref=typeof p==="object" && p!==null && "media" in p ? (p as {media?:{upload?:unknown;name?:unknown}}).media : undefined
  if(!ref || typeof ref.upload!=="string")return p
  const data=await get(ref.upload)
  return data ? {inlineData:data} : {text:`[${typeof ref.name==="string" ? ref.name : "An attached file"} could not be loaded]`}
 }))})))
 return {...job,input:{...job.input,contents}}
}
