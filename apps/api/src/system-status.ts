import { SqlClient } from "@effect/sql"
import { HttpRouter } from "@effect/platform"
import { Effect } from "effect"
import { json, operatorSessionFor, type WithSession } from "./record-routes.js"
import { readStartupGit } from "./runtime.js"

/** A service heartbeat is evidence of liveness, not proof a model/provider works. */
export const readSystemStatus = (scope: {
  readonly accountId: string
  readonly userId: string
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{
      checked_at: string
      agent_online: boolean
      browser_online: boolean
      queued: number
      running: number
      interrupted: number
      browser_queued: number
      browser_running: number
    }>`SELECT now()::text AS checked_at,
    EXISTS(SELECT 1 FROM agent_worker_instances WHERE stopped_at IS NULL AND heartbeat_at>now()-interval '30 seconds') AS agent_online,
    EXISTS(SELECT 1 FROM browser_host WHERE lease_until>now()) AS browser_online,
    (SELECT count(*)::int FROM agent_request_jobs WHERE account_id=${scope.accountId} AND user_id=${scope.userId} AND status='QUEUED') AS queued,
    (SELECT count(*)::int FROM agent_request_jobs WHERE account_id=${scope.accountId} AND user_id=${scope.userId} AND status='RUNNING') AS running,
    (SELECT count(*)::int FROM agent_request_jobs WHERE account_id=${scope.accountId} AND user_id=${scope.userId} AND status='INTERRUPTED' AND created_at>now()-interval '24 hours') AS interrupted,
    (SELECT count(*)::int FROM browser_commands WHERE account_id=${scope.accountId} AND user_id=${scope.userId} AND status='QUEUED') AS browser_queued,
    (SELECT count(*)::int FROM browser_commands WHERE account_id=${scope.accountId} AND user_id=${scope.userId} AND status='RUNNING') AS browser_running`
    const row = rows[0]
    if (!row) return yield* Effect.fail(new Error("Status unavailable"))
    return {
      checkedAt: new Date(row.checked_at).toISOString(),
      version: readStartupGit().shortCommitSha,
      database: "CONNECTED" as const,
      agentWorkerOnline: row.agent_online,
      browserHostOnline: row.browser_online,
      requests: {
        queued: row.queued,
        running: row.running,
        interruptedLastDay: row.interrupted,
      },
      browserCommands: {
        queued: row.browser_queued,
        running: row.browser_running,
      },
    }
  })

export const systemStatusApi = (withSession: WithSession) =>
  HttpRouter.empty.pipe(
    HttpRouter.get(
      "/api/system/status",
      operatorSessionFor(withSession)((session) =>
        Effect.gen(function* () {
          const status = yield* readSystemStatus(session).pipe(Effect.option)
          return status._tag === "Some"
            ? yield* json(200, status.value, { "Cache-Control": "no-store" })
            : yield* json(
                503,
                { _tag: "StatusUnavailable" },
                { "Cache-Control": "no-store" },
              )
        }),
      ).pipe(
        Effect.catchAll((error) =>
          json(
            error._tag === "NotAuthenticated" ? 401 : 503,
            {
              _tag:
                error._tag === "NotAuthenticated"
                  ? "NotAuthenticated"
                  : "StatusUnavailable",
            },
            { "Cache-Control": "no-store" },
          ),
        ),
      ),
    ),
  )
