import { chmod, mkdtemp, rm, writeFile, access } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Schema } from "effect"
import { afterEach, beforeEach, vi, describe, expect, it } from "vitest"
import { githubCliRead, githubReadArguments, NpmReadInput, StripeReadInput } from "./registered-cli.js"
import { runLocalNpmRead,runLocalStripeRead } from "@openrecord/fs-containment"

const dirs: string[] = []
beforeEach(() => vi.stubEnv("OPENRECORD_LOCAL_BRIDGE","1"))
afterEach(async () => { vi.unstubAllEnvs(); for (const dir of dirs.splice(0)) await rm(dir,{ recursive: true,force: true }) })
const executable = async (body: string) => {
  const dir = await mkdtemp(join(tmpdir(),"openrecord-test-cli-")); dirs.push(dir)
  const file = join(dir,"gh"); await writeFile(file,`#!${process.execPath}\n${body}`); await chmod(file,0o700)
  return file
}
describe("credential-injected CLI", () => {
  it("refuses package URLs, paths, flags and unsupported vendor operations",async () => {
    for (const value of ["--eval=anything","file:/tmp/package","https://evil.test/package","../package","git+ssh://example.com/pkg"]) expect(Schema.decodeUnknownEither(NpmReadInput)({ package: value })._tag).toBe("Left")
    expect(Schema.decodeUnknownEither(NpmReadInput)({ package: "@scope/package@1.2.3" })._tag).toBe("Right")
    expect(Schema.decodeUnknownEither(StripeReadInput)({ resource: "refunds",limit: 10 })._tag).toBe("Left")
    expect(await runLocalNpmRead("--eval=anything")).toEqual({ ok:false,reason:"NOT_ALLOWED" })
    expect(await runLocalStripeRead("charges",1000,"rk_test_"+"x".repeat(20))).toEqual({ ok:false,reason:"NOT_ALLOWED" })
    vi.stubEnv("OPENRECORD_LOCAL_BRIDGE","0")
    expect(await runLocalNpmRead("effect")).toEqual({ ok:false,reason:"LOCAL_ONLY" })
    expect(await runLocalStripeRead("charges",10,"rk_test_"+"x".repeat(20))).toEqual({ ok:false,reason:"LOCAL_ONLY" })
  })
  it("refuses subprocess execution on hosted servers", async () => {
    vi.stubEnv("OPENRECORD_LOCAL_BRIDGE","0")
    expect(await githubCliRead(githubReadArguments({ owner: "example",repository: "repo",resource: "repository" }),"TEST-TOKEN")).toEqual({ ok:false,reason:"LOCAL_ONLY" })
  })
  it("runs a real isolated process without ambient credentials, scrubs its token and removes HOME", async () => {
    const binary = await executable('process.stdout.write(JSON.stringify({ args: process.argv.slice(2),home: process.env.HOME,token: process.env.GH_TOKEN,config: process.env.GH_CONFIG_DIR,secret: process.env.OPENRECORD_TEST_UNRELATED_SECRET }))')
    const previous = process.env["OPENRECORD_TEST_UNRELATED_SECRET"]
    process.env["OPENRECORD_TEST_UNRELATED_SECRET"] = "TEST-UNRELATED-PRIVATE-VALUE"
    try {
      const args = githubReadArguments({ owner:"example",repository:"repo",resource:"repository" })
      const result = await githubCliRead(args,"TEST-ONLY-THIS-GITHUB-TOKEN",binary)
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error(result.reason)
      expect(result.value).toMatchObject({ args,token:"[credential removed]" })
      expect(result.value).not.toHaveProperty("secret")
      const { home } = Schema.decodeUnknownSync(Schema.Struct({ home: Schema.String }))(result.value)
      expect(home).not.toBe(process.env["HOME"])
      await expect(access(home)).rejects.toThrow()
    } finally { if (previous === undefined) delete process.env["OPENRECORD_TEST_UNRELATED_SECRET"]; else process.env["OPENRECORD_TEST_UNRELATED_SECRET"] = previous }
  })
  it("bounds output and cancels a running child without returning vendor diagnostics", async () => {
    const large = await executable('process.stdout.write("x".repeat(1100000))')
    expect(await githubCliRead(githubReadArguments({ owner: "example", repository: "repo", resource: "repository" }),"TEST-TOKEN",large)).toMatchObject({ ok:false,reason:"TOO_LARGE" })
    const idle = await executable('setInterval(()=>{},1000)')
    const abort = new AbortController()
    const result = githubCliRead(githubReadArguments({ owner: "example", repository: "repo", resource: "repository" }),"TEST-TOKEN",idle,abort.signal)
    setTimeout(()=>abort.abort(),100)
    expect(await result).toMatchObject({ ok:false,reason:"CANCELLED" })
  })
})
