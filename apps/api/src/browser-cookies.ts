import { Schema } from "effect"

const Text=Schema.String.pipe(Schema.maxLength(4096),Schema.pattern(/^[^\x00-\x1f\x7f]*$/))
export const ImportedCookie=Schema.Struct({
  name:Text.pipe(Schema.minLength(1),Schema.pattern(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)),
  value:Text,
  domain:Schema.String.pipe(Schema.maxLength(253),Schema.pattern(/^\.?[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/)),
  path:Text.pipe(Schema.minLength(1),Schema.startsWith("/")),
  expires:Schema.Finite.pipe(Schema.filter(n=>n===-1 || n>0)),
  secure:Schema.Boolean,httpOnly:Schema.Boolean,
  sameSite:Schema.optional(Schema.Literal("Strict","Lax","None")),
})
export const ImportedCookies=Schema.Array(ImportedCookie).pipe(Schema.minItems(1),Schema.maxItems(100))
/** Import only this exact HTTPS host. Parent-domain imports need a separate review. */
export const cookiesForPage=(raw:unknown,expectedOrigin:string,pageUrl:string,now=Date.now()/1000)=>{
  const expected=new URL(expectedOrigin),page=new URL(pageUrl)
  if(expected.protocol!=="https:" || expected.username || expected.password || expected.origin!==expectedOrigin || page.origin!==expected.origin)throw new Error("STALE_COOKIE_DESTINATION")
  const cookies=Schema.decodeUnknownSync(ImportedCookies,{onExcessProperty:"error"})(raw)
  if(Buffer.byteLength(JSON.stringify(cookies))>20000)throw new Error("COOKIE_IMPORT_TOO_LARGE")
  for(const c of cookies){
    if(c.domain.replace(/^\./,"")!==page.hostname || c.expires!==-1&&c.expires<=now || c.sameSite==="None"&&!c.secure || c.name.startsWith("__Secure-")&&!c.secure || c.name.startsWith("__Host-")&&(!c.secure||c.path!=="/"||c.domain.startsWith(".")))throw new Error("COOKIE_SCOPE_REFUSED")
  }
  return cookies
}
