import { describe,it,expect } from "vitest"
import { cookiesForPage } from "./browser-cookies.js"
import { browserDeclarations } from "./browser-protocol.js"
const cookie={name:"session",value:"TEST-private",domain:".example.com",path:"/",expires:-1,secure:true,httpOnly:true,sameSite:"Lax"}
describe("site-scoped browser cookie imports",()=>{
 it("preserves HttpOnly, expiry, path and SameSite without returning cookies to the model",()=>{
  expect(cookiesForPage([cookie],"https://example.com","https://example.com/account")).toEqual([cookie])
  expect(browserDeclarations.map(t=>t.name)).not.toContain("IMPORT_COOKIES")
 })
 it("refuses changed origins, parent or foreign domains and partitioned cookies",()=>{
  for(const args of [
   [[cookie],"https://example.com","https://other.test"],
   [[cookie],"http://example.com","http://example.com"],
   [[cookie],"https://www.example.com","https://www.example.com"],
   [[{...cookie,partitionKey:"https://other.test"}],"https://example.com","https://example.com"],
  ])expect(()=>cookiesForPage(args[0],String(args[1]),String(args[2]))).toThrow()
 })
 it("refuses expiry, unsafe prefixes, insecure SameSite=None and unbounded input",()=>{
  for(const c of [{...cookie,expires:1},{...cookie,secure:false,sameSite:"None"},{...cookie,name:"__Host-session"},{...cookie,path:"/\n"},{...cookie,value:"x".repeat(4097)}])expect(()=>cookiesForPage([c],"https://example.com","https://example.com")).toThrow()
  expect(()=>cookiesForPage(Array.from({length:101},()=>cookie),"https://example.com","https://example.com")).toThrow()
 })
})
