#!/usr/bin/env node
// Reproducible local contracts and isolated database proof. Never calls paid providers.
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
const root = fileURLToPath(new URL("../",import.meta.url))
const units = ["search-products","statistics","analysis","export","openapi","fallback","registered-cli","seo-playbook","seo-pages","growth-seasonal","buying-signals","topic-audience"].map(n => `src/research/${n}.test.ts`)
const steps = [
  ["pnpm",["--filter","@openrecord/api","typecheck"]],
  ["pnpm",["--filter","@openrecord/fs-containment","typecheck"]],
  ["pnpm",["--filter","@openrecord/api","exec","vitest","run",...units,"src/research/endpoints/gtm.test.ts","src/research/endpoints/endpoints.test.ts","src/capabilities/capabilities.test.ts"]],
  ["pnpm",["--filter","@openrecord/providers","exec","vitest","run","src/architecture.test.ts"]],
  ["pnpm",["--filter","@openrecord/fs-containment","test"]],
  ["scripts/test-db.sh",["pnpm","--filter","@openrecord/api","exec","vitest","run","src/research/endpoints/metering.integration.test.ts","src/research/research.integration.test.ts"]],
]
if (process.argv.includes("--desktop")) steps.push(["cargo",["test","--locked","--manifest-path","apps/desktop/Cargo.toml","channel_setup"]])
for (const [program,args] of steps) {
  process.stdout.write(`\nRunning ${program} ${args.join(" ")}\n`)
  const result = spawnSync(program,args,{ cwd: root,env: process.env,stdio: "inherit",shell: false })
  if (result.error || result.status !== 0) process.exit(result.status ?? 1)
}
process.stdout.write("\nNative research contracts passed. Paid-provider coverage, account eligibility and commercial agreements require separate live evidence.\n")
