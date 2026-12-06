export type BrowserOwner="agent"|"person"
export class BrowserControlChanged extends Error {constructor(){super("Browser control changed; read the current page before trying again")}}
/** Handoff reserves the tab immediately. Previously queued commands cannot
 * start afterward; the new owner waits for already-started work to settle. */
export class BrowserControl {
 private tail:Promise<void>=Promise.resolve()
 private epoch=0
 private closed=false
 private current:BrowserOwner="agent"
 get owner(){return this.current}
 get generation(){return this.epoch}
 async handoff(owner:BrowserOwner){
  if(this.closed)throw new BrowserControlChanged()
  this.current=owner;this.epoch++
  await this.tail
 }
 run<A>(owner:BrowserOwner,work:()=>Promise<A>):Promise<A>{
  const epoch=this.epoch
  if(this.closed||owner!==this.current)return Promise.reject(new BrowserControlChanged())
  const result=this.tail.then(()=>{
   if(this.closed||owner!==this.current||epoch!==this.epoch)throw new BrowserControlChanged()
   return work()
  })
  this.tail=result.then(()=>undefined,()=>undefined)
  return result
 }
 async close(){this.closed=true;this.epoch++;await this.tail}
}
