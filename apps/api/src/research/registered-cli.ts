import { githubCliAvailable, localVendorCliEnabled, runLocalGithubRead, runLocalNpmRead, runLocalStripeRead, vendorCliAvailable, NpmPackagePattern } from "@openrecord/fs-containment"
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

/** The local-mode process owner validates the fixed read contract again. */
export const githubCliRead = async (args: string[], token: string, binary = "/usr/local/bin/gh", signal?: AbortSignal) => {
  const result = await runLocalGithubRead(args,token,binary,signal)
  return result.ok ? { ...result,value: scrub(result.value,[token]) } : result
}

export const NpmReadInput = Schema.Struct({ package: Schema.String.pipe(Schema.pattern(NpmPackagePattern)) })
export const StripeReadInput = Schema.Struct({ resource: Schema.Literal("customers","charges","subscriptions"),limit: Schema.optional(Schema.Int.pipe(Schema.between(1,100))) })
const installed = (driver: "npm" | "stripe") => Effect.gen(function*() {
  if (!localVendorCliEnabled()) return "Vendor CLIs run only on this computer in local mode. Hosted deployments use direct provider APIs."
  return yield* Effect.tryPromise(() => vendorCliAvailable(driver)).pipe(Effect.as(null),Effect.orElseSucceed(() => `Install the reviewed ${driver} CLI on this computer first.`))
})
export const CLI_CAPABILITIES: ReadonlyArray<AnyCapability> = [{
  id: "tools.github_read", platform: "developer-tools", title: "Read GitHub through its credential-injected vendor CLI", source: "CONNECTED_ACCOUNT", label: "SEEN", cache: "day", input: GithubReadInput,
  description: "Read a repository, its issues or releases through the server's installed GitHub CLI using only the business's connected GitHub token. Fixed read-only commands; no shell, arbitrary flags, local files, inherited logins or write actions. Results are saved as scoped research evidence.",
  subject: (i: typeof GithubReadInput.Type) => `${i.owner}/${i.repository}/${i.resource}`,
  availability: ctx => Effect.gen(function*() {
    if (!localVendorCliEnabled()) return "Vendor CLIs run only on this computer in local mode. Hosted deployments use direct provider APIs."
    if (!(yield* credentialFor(ctx.businessId,"github",ctx.accountId))) return "Connect a GitHub token for this business; ambient server logins are never used"
    const installed = yield* Effect.tryPromise(() => githubCliAvailable()).pipe(Effect.as(true),Effect.orElseSucceed(() => false))
    return installed ? null : "The server needs the GitHub CLI installed at /usr/local/bin/gh"
  }),
  run: (ctx, i: typeof GithubReadInput.Type) => Effect.gen(function*() {
    const token = yield* credentialFor(ctx.businessId,"github",ctx.accountId)
    if (!token) return refuse("NOT_CONNECTED", "Connect the business's GitHub token first.")
    const result = yield* Effect.tryPromise(signal => githubCliRead(githubReadArguments(i),token,undefined,signal))
    return result.ok ? { status: "OBSERVED", findings: { result: result.value }, coverage: { note: "Fixed read-only GitHub CLI command, isolated temporary home, no inherited provider credentials. GitHub access follows the connected token's permissions." } } satisfies Observed
      : refuse(result.reason, "The installed GitHub CLI could not complete the read. No raw diagnostics or credentials are returned.")
  }),
}, {
  id: "tools.npm_read",platform: "developer-tools",title: "Read public npm package metadata through npm",source: "PUBLIC_REGISTRY",label: "SEEN",cache: "day",input: NpmReadInput,
  description: "Run only npm view for one validated public package, using the npm installed beside this Node runtime. Fixed public registry, no lifecycle scripts, private home/config/cache and no ambient npm tokens. Local mode only.",subject: (i: typeof NpmReadInput.Type) => i.package,availability: () => installed("npm"),
  run: (_,i: typeof NpmReadInput.Type) => Effect.gen(function*() {
    const result = yield* Effect.tryPromise(signal => runLocalNpmRead(i.package,signal))
    return result.ok ? { status: "OBSERVED" as const,findings: { result: result.value },coverage: { note: "Public npm view metadata; no package installed and no lifecycle script executed." } } : refuse(result.reason,"The local npm metadata read could not complete.")
  }),
}, {
  id: "tools.stripe_read",platform: "finance",title: "Read Stripe through its restricted vendor CLI",source: "CONNECTED_ACCOUNT",label: "SEEN",cache: "day",input: StripeReadInput,
  description: "List a bounded page of customers, charges or subscriptions using a read-only restricted Stripe key and the installed Stripe CLI. No create/update/delete commands, login, inherited profiles or raw diagnostics. Local mode only.",subject: (i: typeof StripeReadInput.Type) => `stripe ${i.resource}`,
  availability: ctx => Effect.gen(function*() { const reason = yield* installed("stripe"); if (reason) return reason; return (yield* credentialFor(ctx.businessId,"stripe",ctx.accountId)) ? null : "Connect the business's read-only restricted Stripe key." }),
  run: (ctx,i: typeof StripeReadInput.Type) => Effect.gen(function*() {
    const token = yield* credentialFor(ctx.businessId,"stripe",ctx.accountId)
    if (!token) return refuse("NOT_CONNECTED","Connect the business's restricted Stripe key first.")
    const result = yield* Effect.tryPromise(signal => runLocalStripeRead(i.resource,i.limit ?? 20,token,signal))
    return result.ok ? { status: "OBSERVED" as const,findings: { result: scrub(result.value,[token]) },coverage: { note: "Fixed Stripe list command with a restricted key in an isolated home. Provider permissions and terms apply. Records do not establish marketing attribution." } } : refuse(result.reason,"The local Stripe read could not complete. No raw diagnostics are returned.")
  }),
}]

