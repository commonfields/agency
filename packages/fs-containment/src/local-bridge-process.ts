// Narrow local-mode process capability: the only hosted-graph code allowed to
// start a subprocess. It starts this Node binary running the bridge program,
// for a managed bridge home, with an environment the caller has already
// reduced to an allowlist. Reviewed vendor reads below are also local-only, with no shell.
import { withIsolatedCliHome } from "./cli-home.js"
import { spawn } from "node:child_process"
import { basename, dirname, join, resolve } from "node:path"
import { homedir } from "node:os"

const enabled = () => /^(1|true|on)$/i.test(process.env["OPENRECORD_LOCAL_BRIDGE"] ?? "")
const base = () => resolve(process.env["OPENRECORD_LOCAL_BRIDGE_HOME"] ?? join(homedir(), ".openrecord", "app"))

export const startManagedBridge = (dir: string, args: ReadonlyArray<string>, options: { readonly cwd?: string; readonly env: NodeJS.ProcessEnv }) => {
  if (!enabled() || dirname(resolve(dir)) !== base() || !/^[0-9a-f-]{36}$/i.test(basename(dir))) throw new Error("Local bridge is not enabled for this directory")
  return spawn(process.execPath, [...args], { ...(options.cwd ? { cwd: options.cwd } : {}), env: options.env, stdio: ["ignore", "pipe", "pipe"], shell: false })
}
export type ManagedBridgeProcess = ReturnType<typeof startManagedBridge>

/** Vendor reads are a local-mode facility, never a hosted subprocess capability. */
export const localVendorCliEnabled = () => enabled()
export const runLocalGithubRead = async (args: readonly string[], token: string, binary = "/usr/local/bin/gh", signal?: AbortSignal): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> => {
  if (!enabled()) return { ok: false, reason: "LOCAL_ONLY" }
  if (binary !== "/usr/local/bin/gh" && process.env["NODE_ENV"] !== "test") return { ok: false, reason: "NOT_ALLOWED" }
  if (args.length !== 6 || args.slice(0,5).join(" ") !== "api --hostname github.com --method GET" || !/^\/repos\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}(?:\/(?:issues|releases)\?per_page=(?:[1-9]\d?|100))?$/.test(args[5] ?? "")) return { ok: false, reason: "NOT_ALLOWED" }
  return localVendorJson(binary,args,home => ({ GH_CONFIG_DIR: home,GH_HOST: "github.com",GH_TOKEN: token,GH_PROMPT_DISABLED: "1",GH_PAGER: "cat" }),signal)
}

type VendorReadResult = { ok: true; value: unknown } | { ok: false; reason: string }
const localVendorJson = async (binary: string,args: readonly string[],configuration: (home: string) => NodeJS.ProcessEnv,signal?: AbortSignal): Promise<VendorReadResult> => {
  if (!enabled()) return { ok: false,reason: "LOCAL_ONLY" }
  if (signal?.aborted) return { ok: false, reason: "CANCELLED" }
  return withIsolatedCliHome(async home => {
    return await new Promise(resolve => {
      const child = spawn(binary, [...args], { shell: false, cwd: home, detached: process.platform !== "win32", env: {
        PATH: `${dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`, HOME: home, NO_COLOR: "1", TERM: "dumb", ...configuration(home),
      }, stdio: ["ignore", "pipe", "pipe"] })
      const output: Buffer[] = []
      let size = 0, stopped: string | null = null
      const stop = (reason: string) => {
        stopped = reason
        try { if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL") } catch { child.kill("SIGKILL") }
      }
      const abort = () => stop("CANCELLED")
      signal?.addEventListener("abort", abort, { once: true })
      if (signal?.aborted) abort()
      const timer = setTimeout(() => stop("TIMEOUT"), 25_000)
      child.stdout.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 1_000_000) stop("TOO_LARGE"); else output.push(chunk) })
      // Error text is deliberately discarded: vendor diagnostics can contain credentials.
      child.stderr.on("data", (chunk: Buffer) => { size += chunk.length; if (size > 1_000_000) stop("TOO_LARGE") })
      child.on("error", () => { clearTimeout(timer); signal?.removeEventListener("abort",abort); resolve({ ok: false, reason: "UNAVAILABLE" }) })
      child.on("close", code => {
        clearTimeout(timer)
        signal?.removeEventListener("abort",abort)
        if (stopped || code !== 0) return resolve({ ok: false, reason: stopped ?? "PROVIDER_FAILED" })
        try { const value: unknown = JSON.parse(Buffer.concat(output).toString("utf8")); resolve({ ok: true, value }) }
        catch { resolve({ ok: false, reason: "MALFORMED" }) }
      })
    })
  })
}

export const NpmPackagePattern = /^(?:@[a-z0-9][a-z0-9._-]{0,60}\/)?[a-z0-9][a-z0-9._-]{0,100}(?:@[A-Za-z0-9][A-Za-z0-9.*^~_-]{0,60})?$/
export const runLocalNpmRead = async (packageName: string,signal?: AbortSignal): Promise<VendorReadResult> => {
  if (!NpmPackagePattern.test(packageName)) return { ok: false,reason: "NOT_ALLOWED" }
  const program = resolve(dirname(process.execPath),"../lib/node_modules/npm/bin/npm-cli.js")
  return localVendorJson(process.execPath,[program,"view",packageName,"--json","--registry=https://registry.npmjs.org/","--ignore-scripts"],home => ({ NPM_CONFIG_USERCONFIG: join(home,"npmrc"),NPM_CONFIG_GLOBALCONFIG: join(home,"global-npmrc"),NPM_CONFIG_CACHE: join(home,"cache"),NPM_CONFIG_UPDATE_NOTIFIER: "false" }),signal)
}
export const runLocalStripeRead = async (resource: "customers" | "charges" | "subscriptions",limit: number,token: string,signal?: AbortSignal): Promise<VendorReadResult> => {
  if (!["customers","charges","subscriptions"].includes(resource) || !Number.isInteger(limit) || limit < 1 || limit > 100 || !/^rk_(test|live)_[A-Za-z0-9]{20,}$/.test(token)) return { ok: false,reason: "NOT_ALLOWED" }
  return localVendorJson("/usr/local/bin/stripe",[resource,"list","--limit",String(limit)],home => ({ XDG_CONFIG_HOME: home,STRIPE_API_KEY: token,STRIPE_CLI_TELEMETRY_OPTOUT: "1" }),signal)
}
