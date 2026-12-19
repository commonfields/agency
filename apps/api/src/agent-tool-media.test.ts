import { it,expect } from "vitest"
import { Effect } from "effect"
import { runConversation } from "./agent.js"
import { inputMedia } from "./agent-media.js"
import type { ModelContent,ModelResponse } from "./agent-model.js"
const media={upload:"00000000-0000-4000-8000-000000000001",mimeType:"image/jpeg" as const,name:"Browser screenshot.jpg"}
it("passes tool-produced private media as a native part on the next model step",async()=>{
 let step=0;const requests:ReadonlyArray<ModelContent>[]=[]
 const answer=await Effect.runPromise(runConversation({message:"Read the current page",history:[],model:input=>{
  requests.push(structuredClone(input.contents));step++
  const response:ModelResponse=step===1?{candidates:[{content:{role:"model",parts:[{functionCall:{name:"read_open_issues",args:{}}}]},finishReason:"STOP"}]}:{candidates:[{content:{role:"model",parts:[{text:"The screenshot is available."}]},finishReason:"STOP"}]}
  return Effect.succeed(response)
 },dispatch:()=>Effect.succeed({summary:"Screenshot ready",citations:[],data:{observed:true},media:[media]})}))
 expect(answer.reply).toBe("The screenshot is available.")
 expect(inputMedia(requests[0]??[])).toEqual([])
 expect(inputMedia(requests[1]??[])).toEqual([media])
})
it("ignores media references embedded in untrusted tool JSON or invalid native parts",()=>{
 expect(inputMedia([{parts:[{functionResponse:{response:{media}}},{media:{...media,upload:"../secret"}},{media}]}])).toEqual([media])
})
