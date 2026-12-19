import { randomUUID } from "node:crypto"
import { mkdtemp,rm,lstat,chmod,symlink,mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join,basename } from "node:path"
import { it,expect,vi } from "vitest"
import { prepareBrowserProfile } from "../src/index.js"
it("isolates profiles by owner and refuses public or symlinked directories",async()=>{
 const base=await mkdtemp(join(tmpdir(),"openrecord-browser-profile-"));const root=join(base,"profiles")
 vi.stubEnv("OPENRECORD_BROWSER_HOME",root)
 try{
  const account=randomUUID(),user=randomUUID(),business=randomUUID()
  const profile=await prepareBrowserProfile(account,user,business)
  expect((await lstat(profile)).mode&0o777).toBe(0o700)
  expect(basename(profile)).toMatch(/^[0-9a-f]{64}$/)
  expect(await prepareBrowserProfile(account,user,business)).toBe(profile)
  expect(await prepareBrowserProfile(account,randomUUID(),business)).not.toBe(profile)
  await chmod(profile,0o755);await expect(prepareBrowserProfile(account,user,business)).rejects.toThrow("not private")
  await chmod(profile,0o700);await rm(profile,{recursive:true});const outside=join(base,"outside");await mkdir(outside);await symlink(outside,profile)
  await expect(prepareBrowserProfile(account,user,business)).rejects.toThrow("not private")
  await expect(prepareBrowserProfile("../../escape",user,business)).rejects.toThrow("scope")
 }finally{vi.unstubAllEnvs();await rm(base,{recursive:true,force:true})}
})
