import { it,expect } from "vitest"
import { BrowserControl } from "./browser-control.js"
it("reserves human control before draining and cancels queued agent commands",async()=>{
 const control=new BrowserControl();const calls:string[]=[]
 let release=()=>{}
 const blocked=new Promise<void>(resolve=>{release=resolve})
 const first=control.run("agent",async()=>{calls.push("first");await blocked})
 await Promise.resolve()
 const queued=control.run("agent",async()=>{calls.push("queued")})
 const refused=expect(queued).rejects.toThrow("control changed")
 const handoff=control.handoff("person")
 expect(control.owner).toBe("person")
 const human=control.run("person",async()=>{calls.push("human")})
 release();await Promise.all([first,refused,handoff,human])
 expect(calls).toEqual(["first","human"])
 await expect(control.run("agent",async()=>{})).rejects.toThrow("control changed")
 await control.close();await expect(control.run("person",async()=>{})).rejects.toThrow("control changed")
})
it("does not revive queued work when control changes away and back",async()=>{
 const control=new BrowserControl();let release=()=>{}
 const blocker=control.run("agent",()=>new Promise<void>(resolve=>{release=resolve}))
 await Promise.resolve()
 const queued=control.run("agent",async()=>"should not run")
 const refused=expect(queued).rejects.toThrow("control changed")
 const person=control.handoff("person"),agent=control.handoff("agent")
 release();await Promise.all([blocker,refused,person,agent])
 expect(await control.run("agent",async()=>"new work")).toBe("new work")
})
