// Explicit process entry: hosted API requests cannot start or import this host.
import { NodeRuntime } from "@effect/platform-node"
import { PgClient } from "@effect/sql-pg"
import { Config, Effect } from "effect"
import { browserCipher } from "../src/browser-queue.js"
import { browserWorker } from "./browser-host-runtime.js"

NodeRuntime.runMain(
  Effect.gen(function* () {
    const enabled = yield* Config.boolean(
      "OPENRECORD_BROWSER_HOST_ENABLED",
    ).pipe(Config.withDefault(false))
    if (!enabled)
      return yield* Effect.fail(
        new Error(
          "Set OPENRECORD_BROWSER_HOST_ENABLED=true to start the standalone browser host.",
        ),
      )
    const url = yield* Config.redacted("DATABASE_URL")
    yield* browserCipher
    yield* Effect.logInfo("Standalone browser host started")
    yield* Effect.scoped(browserWorker).pipe(
      Effect.provide(PgClient.layer({ url })),
    )
  }),
)
