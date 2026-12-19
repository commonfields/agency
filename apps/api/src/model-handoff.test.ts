import { it,expect } from "vitest"
import { buildContext } from "./agent-context.js"
it("carries the original request and newest corrections across a bounded model handoff",()=>{
 const original="Investigate our competitor. Never publish or send anything; use only cited observations."
 const history=[{role:"user" as const,text:original},...Array.from({length:180},(_,i)=>({role:i%2 ? "agent" as const:"user" as const,text:`Step ${i}: ${"evidence ".repeat(150)}`})),{role:"user" as const,text:"Correction: use the Indonesian market, not the US."}]
 const context=buildContext(history,"Continue on the new model",{historyChars:12000,verbatimMessages:6})
 expect(JSON.stringify(context.contents)).toContain(original)
 expect(JSON.stringify(context.contents)).toContain("Indonesian market")
 expect(context.historyChars).toBeLessThanOrEqual(12000)
 expect(context.compactedMessages+context.omittedMessages+context.verbatimMessages).toBe(history.length)
 expect(context.contents.at(-1)).toEqual({role:"user",parts:[{text:"Continue on the new model"}]})
})
