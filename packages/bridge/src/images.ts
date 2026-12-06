import { AgentImage } from "@openrecord/contracts"
import type { HarnessJob } from "@openrecord/contracts"
import { Schema } from "effect"
export const inputImages=(contents:HarnessJob["input"]["contents"]):AgentImage[]=>contents.flatMap(c=>c.role!=="user" ? [] : c.parts.flatMap(p=>{
 if(typeof p!=="object" || p===null || !("inlineData" in p))return []
 const parsed=Schema.decodeUnknownEither(AgentImage)(p.inlineData)
 return parsed._tag==="Right" ? [parsed.right] : []
}))
/** Image bytes go through the provider's native image channel, never prose. */
export const withoutImageData=(contents:HarnessJob["input"]["contents"])=>contents.map(c=>({...c,parts:c.parts.map(p=>typeof p==="object" && p!==null && "inlineData" in p ? {text:"[User-attached image supplied through native image content]"} : p)}))
