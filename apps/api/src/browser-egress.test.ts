import { describe, it, expect } from "vitest"
import { request } from "node:http"
import { browserEgress, publicDestination } from "./browser-egress.js"
describe("browser egress boundary", () => {
  it("pins the checked numeric address and refuses mixed public/private DNS answers", async () => {
    const publicIp="93.184.216.34"
    expect(await publicDestination("https://example.test/path",async()=>[publicIp])).toMatchObject({address:publicIp,host:"example.test",port:443})
    for(const addresses of [[],["127.0.0.1"],["10.1.2.3"],["169.254.169.254"],["::1"],[publicIp,"192.168.1.2"]])await expect(publicDestination("https://example.test",async()=>addresses)).rejects.toThrow("NOT_PUBLIC")
  })
  it("refuses non-web schemes, embedded credentials and unexpected ports", async()=>{
    for(const url of ["file:///etc/passwd","ftp://example.test","http://user:password@example.test","https://example.test:22","http://localhost","https://foo.internal"]){await expect(publicDestination(url,async()=>["93.184.216.34"])).rejects.toThrow()}
  })
  it("requires proxy credentials and refuses private CONNECT destinations before a socket is opened", async()=>{
    const proxy=await browserEgress()
    const call=(authenticated:boolean)=>new Promise<number>((resolve,reject)=>{
      const req=request(proxy.proxy.server,{method:"CONNECT",path:"127.0.0.1:443",headers:authenticated?{"proxy-authorization":`Basic ${Buffer.from(`openrecord:${proxy.proxy.password}`).toString("base64")}`}:{}})
      req.on("connect",(res,socket)=>{resolve(res.statusCode??0);socket.destroy()}); req.on("error",reject); req.end()
    })
    try{expect(await call(false)).toBe(407);expect(await call(true)).toBe(403)}finally{await proxy.close();await proxy.close()}
  })
})
