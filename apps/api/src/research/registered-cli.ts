import { spawn } from "node:child_process"
import { access, mkdtemp, rm } from "node:fs/promises"
import { constants } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Schema } from "effect"
import { credentialFor } from "./endpoints/run.js"
import { scrub } from "./endpoints/http.js"
import { refuse, type AnyCapability, type Observed } from "./types.js"

const Segment = Schema.String.pipe(Schema.pattern(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/))
export const GithubReadInput = Schema.Struct({ owner: Segment, repository: Segment, resource: Schema.Literal("repository", "issues", "releases"), limit: Schema.optional(Schema.Int.pipe(Schema.between(1,100))) })
export const githubReadArguments = (i: typeof GithubReadInput.Type) => {
  const root = `/repos/${encodeURIComponent(i.owner)}/${encodeURIComponent(i.repository)}`
  const path = i.resource === "repository" ? root : `${root}/${i.resource}?per_page=${i.limit ?? 30}`
  return ["api", "--hostname", "github.com", "--method", "GET", path]
}

/** Fixed executable and argv, no shell, no user's HOME, and no inherited keys. */
export const githubCliRead = async (args: string[], token: string, binary = "/usr/local/bin/gh", signal?: AbortSignal): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> => {
  if (signal?.aborted) return { ok: false, reason: "CANCELLED" }
  const home = await mkdtemp(join(tmpdir(), "openrecord-cli-"))
  try {
    if (signal?.aborted) return { ok: false, reason: "CANCELLED" }
    return await new Promise(resolve => {
      const child = spawn(binary, args, { shell: false, cwd: home, detached: process.platform !== "win32", env: {
        PATH: "/usr/bin:/bin", HOME: home, GH_CONFIG_DIR: home, GH_HOST: "github.com", GH_TOKEN: token, GH_PROMPT_DISABLED: "1", GH_PAGER: "cat", NO_COLOR: "1", TERM: "dumb",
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
        try { const value: unknown = JSON.parse(Buffer.concat(output).toString("utf8")); resolve({ ok: true, value: scrub(value, [token, Buffer.from(token).toString("base64")]) }) }
        catch { resolve({ ok: false, reason: "MALFORMED" }) }
      })
    })
  } finally { await rm(home, { recursive: true, force: true }) }
}

export const CLI_CAPABILITIES: ReadonlyArray<AnyCapability> = [{
  id: "tools.github_read", platform: "developer-tools", title: "Read GitHub through its credential-injected vendor CLI", source: "CONNECTED_ACCOUNT", label: "SEEN", cache: "day", input: GithubReadInput,
  description: "Read a repository, its issues or releases through the server's installed GitHub CLI using only the business's connected GitHub token. Fixed read-only commands; no shell, arbitrary flags, local files, inherited logins or write actions. Results are saved as scoped research evidence.",
  subject: (i: typeof GithubReadInput.Type) => `${i.owner}/${i.repository}/${i.resource}`,
  availability: ctx => Effect.gen(function*() {
    if (!(yield* credentialFor(ctx.businessId,"github"))) return "Connect a GitHub token for this business; ambient server logins are never used"
    const installed = yield* Effect.tryPromise(() => access("/usr/local/bin/gh",constants.X_OK)).pipe(Effect.as(true),Effect.orElseSucceed(() => false))
    return installed ? null : "The server needs the GitHub CLI installed at /usr/local/bin/gh"
  }),
  run: (ctx, i: typeof GithubReadInput.Type) => Effect.gen(function*() {
    const token = yield* credentialFor(ctx.businessId,"github")
    if (!token) return refuse("NOT_CONNECTED", "Connect the business's GitHub token first.")
    const result = yield* Effect.tryPromise(signal => githubCliRead(githubReadArguments(i),token,undefined,signal))
    return result.ok ? { status: "OBSERVED", findings: { result: result.value }, coverage: { note: "Fixed read-only GitHub CLI command, isolated temporary home, no inherited provider credentials. GitHub access follows the connected token's permissions." } } satisfies Observed
      : refuse(result.reason, "The installed GitHub CLI could not complete the read. No raw diagnostics or credentials are returned.")
  }),
}]
