import { it,expect } from "vitest"
import { readOnlyToolAllowed } from "./tool-permissions.js"
import { AGENT_TOOL_SPECS } from "./agent-registry.js"
it("read-only permits bounded research observations but no drafts, approvals or delegation",()=>{
 for(const spec of AGENT_TOOL_SPECS){
  const name=spec.declaration.name
  if(spec.effect==="propose" || spec.effect==="delegate" || ["prepare_custom_api_action","create_artifact","record_business_memory","request_connection"].includes(name))expect(readOnlyToolAllowed(name,spec.effect),name).toBe(false)
 }
 for(const name of ["run_research","call_custom_api_read","run_research_fallback"])expect(readOnlyToolAllowed(name,"record")).toBe(true)
})
