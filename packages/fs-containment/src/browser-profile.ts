// Chromium owns files only inside a private, server-configured profile root.
import { createHash } from "node:crypto"
import { promises as fs } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export async function prepareBrowserProfile(accountId:string,userId:string,businessId:string):Promise<string>{
 if(![accountId,userId,businessId].every(value=>UUID.test(value)))throw new Error("Invalid browser profile scope")
 const root=resolve(process.env["OPENRECORD_BROWSER_HOME"]??join(homedir(),".openrecord","browser"))
 await fs.mkdir(root,{recursive:true,mode:0o700})
 const privateDirectory=async(path:string)=>{
  const stat=await fs.lstat(path)
  if(stat.isSymbolicLink()||!stat.isDirectory()||(stat.mode&0o077)!==0||(process.getuid && stat.uid!==process.getuid()))throw new Error("Browser profile directory is not private")
  return stat
 }
 const before=await privateDirectory(root)
 const canonical=await fs.realpath(root)
 const name=createHash("sha256").update(`${accountId}:${userId}:${businessId}`).digest("hex")
 const profile=join(canonical,name)
 try{await fs.mkdir(profile,{mode:0o700})}catch(error){if(!(typeof error==="object" && error!==null && "code" in error && error.code==="EEXIST"))throw error}
 await privateDirectory(profile)
 const after=await privateDirectory(root)
 if(before.dev!==after.dev||before.ino!==after.ino||await fs.realpath(root)!==canonical||await fs.realpath(profile)!==profile)throw new Error("Browser profile changed during preparation")
 return profile
}
