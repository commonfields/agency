import { it,expect } from "vitest"
import { Effect } from "effect"
import { runConversation } from "./agent.js"
import type { ModelContent } from "./agent-model.js"
it("includes the current image once in the actual bounded model request",async()=>{
 const image={mimeType:"image/jpeg" as const,data:"/9j/"}
 const seen:ReadonlyArray<ModelContent>[]=[]
 const result=await Effect.runPromise(runConversation({message:"Review my window",images:[image],history:[{role:"user",text:"An earlier request"}],model:input=>{
  seen.push(input.contents)
  return Effect.succeed({candidates:[{content:{role:"model",parts:[{text:"The window is attached."}]},finishReason:"STOP"}]})
 },dispatch:()=>Effect.die("No tool call expected")}))
 expect(result.reply).toBe("The window is attached.")
 expect(seen[0]?.flatMap(c=>c.parts).filter(p=>typeof p==="object" && p!==null && "inlineData" in p)).toEqual([{inlineData:image}])
 expect(seen[0]?.find(c=>c.parts.some(p=>typeof p==="object" && p!==null && "text" in p && p.text==="Review my window"))?.parts).toContainEqual({inlineData:image})
})
