// One collection for a watch: the same research run the agent uses, then the
// posts and ads from that run are kept on this business. A daily pass runs
// watches a person has turned on.
import { Effect } from "effect"
import { SqlClient } from "@effect/sql"
import type { ToolContext } from "../agent-registry.js"
import { runResearch } from "./tools.js"
import { ingestFindings, markWatch, watchById, watchResearch } from "./ugc-store.js"

export const pullWatch = (ctx: ToolContext, id: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const watch = yield* watchById(ctx.businessId, id)
  if (!watch) return { ok: false as const, error: "MISSING" as const }
  const claimed = yield* sql`UPDATE creator_watches SET running_since = now(), last_status = 'RUNNING', last_error = NULL WHERE id = ${id} AND business_id = ${ctx.businessId} AND (running_since IS NULL OR running_since < now() - interval '10 minutes') RETURNING id`
  if (!claimed[0]) return { ok: false as const, error: "RUNNING" as const }
  const spec = watchResearch(watch.kind, watch.target)
  const result = yield* runResearch(ctx, spec).pipe(Effect.either)
  if (result._tag === "Left") {
    yield* markWatch(id, "FAILED", "The source did not answer.")
    return { ok: true as const, status: "FAILED", error: "The source did not answer." }
  }
  const data = result.right.data as Record<string, unknown>
  const status = String(data["status"] ?? "FAILED").slice(0, 40)
  const observationId = typeof data["observationId"] === "string" ? data["observationId"] : null
  if (observationId && (status === "OBSERVED" || status === "NO_DATA")) {
    const row = (yield* sql`SELECT operation, findings FROM research_observations WHERE id = ${observationId} AND business_id = ${ctx.businessId}`)[0]
    const findings = row?.["findings"] && typeof row["findings"] === "object" ? row["findings"] as Record<string, unknown> : null
    if (row) yield* ingestFindings(ctx.businessId, String(row["operation"]), findings)
  }
  const error = status === "OBSERVED" || status === "NO_DATA" ? null : String(data["recovery"] ?? result.right.summary).slice(0, 300)
  yield* markWatch(id, status, error)
  return { ok: true as const, status, error }
})

/** One due watch per pass. An interrupted claim can run again after ten minutes. */
export const collectWatchesOnce = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`UPDATE creator_watches w SET enabled = false, revision = revision + 1, last_error = 'PermissionRevoked' WHERE enabled AND NOT EXISTS (
    SELECT 1 FROM businesses b JOIN account_users u ON u.account_id = b.account_id AND u.user_id = w.enabled_by WHERE b.id = w.business_id AND b.archived_at IS NULL)`
  const row = yield* sql.withTransaction(Effect.gen(function*() {
    const due = (yield* sql`SELECT w.id, w.business_id, b.account_id, w.enabled_by FROM creator_watches w
      JOIN businesses b ON b.id = w.business_id
      JOIN account_users u ON u.account_id = b.account_id AND u.user_id = w.enabled_by
      WHERE w.enabled AND b.archived_at IS NULL AND (w.running_since IS NULL OR w.running_since < now() - interval '10 minutes') AND w.next_run_at <= now()
      ORDER BY w.next_run_at FOR UPDATE OF w SKIP LOCKED LIMIT 1`)[0]
    if (!due) return null
    yield* sql`UPDATE creator_watches SET next_run_at = now() + interval '24 hours' WHERE id = ${due["id"] as string}`
    return { id: String(due["id"]), businessId: String(due["business_id"]), accountId: String(due["account_id"]), userId: String(due["enabled_by"]) }
  }))
  if (!row) return false
  yield* pullWatch(row, row.id)
  return true
})

export const creatorWatchScheduler = Effect.forever(collectWatchesOnce.pipe(
  Effect.catchAllCause(() => Effect.logWarning("Creator watch pass failed; the watch stays for the next day")),
  Effect.andThen(Effect.sleep("30 seconds")),
))
