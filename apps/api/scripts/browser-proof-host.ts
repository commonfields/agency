// Test-only child process: proves model workers and Chromium need not share memory.
import { NodeRuntime } from "@effect/platform-node"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import { Effect, Redacted } from "effect"
import { browserWorker } from "../src/browser-service.js"
const url = process.env["TEST_DATABASE_URL"] ?? ""
if (!/^\/openrecord_test_[a-zA-Z0-9_]+$/.test(new URL(url).pathname))
  throw new Error("A disposable test database is required")
process.on("disconnect", () => process.kill(process.pid, "SIGTERM"))
NodeRuntime.runMain(
  Effect.scoped(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`SELECT 1`
      process.send?.({ ready: true })
      yield* browserWorker
    }),
  ).pipe(
    Effect.provide(PgClient.layer({ url: Redacted.make(url) })),
    Effect.timeout("120 seconds"),
  ),
)
