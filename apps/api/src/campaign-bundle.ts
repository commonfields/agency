// One-click Campaign Bundle Approval: collapses the multi-step approval
// ceremony (GitHub PR + WordPress change + LinkedIn post + Resend email drafts)
// into a single operator review and 1-click "Approve & Ship Bundle" action.
// Every item still executes through its exact underlying authorization boundary
// and Postgres trigger guards; nothing is bypassed.
import { HttpRouter } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { BusinessRepository, type Session } from "@openrecord/db"
import { decodeRouteId } from "@openrecord/contracts"
import { Effect, JSONSchema, Schema } from "effect"
import { AgentNotInScope } from "./agent-tool-errors.js"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"
import { approveAction } from "./account-actions.js"
import { approveChange } from "./wordpress.js"
import { approveOutreach } from "./prospecting.js"
import { attributionSnippet } from "./campaign-attribution.js"
import { json, operatorSessionFor, type WithSession } from "./record-routes.js"

const PRIVATE = { "cache-control": "no-store" }
const BundleInput = Schema.Struct({ campaignId: Schema.UUID })

export interface BundleItem {
  readonly kind: "GITHUB_PR" | "WORDPRESS_CHANGE" | "LINKEDIN_POST" | "EMAIL_DRAFT"
  readonly id: string
  readonly taskId: string
  readonly title: string
  readonly status: string
  readonly summary: string
}

export interface CampaignBundle {
  readonly campaignId: string
  readonly runId: string | null
  readonly pendingCount: number
  readonly items: ReadonlyArray<BundleItem>
  readonly attributionSnippet: string
}

const scoped = (accountId: string, businessId: string) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(accountId, businessId))) return yield* Effect.fail(new AgentNotInScope())
})

export const readCampaignBundle = (
  accountId: string,
  businessId: string,
  campaignId: string,
) => Effect.gen(function*() {
  yield* scoped(accountId, businessId)
  const sql = yield* SqlClient.SqlClient
  const campaign = (yield* sql`SELECT id FROM marketing_campaigns WHERE id = ${campaignId} AND business_id = ${businessId}`)[0]
  if (!campaign) return yield* Effect.fail(new AgentNotInScope())

  const run = (yield* sql`SELECT r.id, r.snapshot FROM marketing_campaign_runs r
    JOIN marketing_campaigns c ON c.id = r.campaign_id AND c.business_id = r.business_id
    WHERE r.business_id = ${businessId} AND r.campaign_id = ${campaignId}
      AND r.cancelled_at IS NULL AND r.campaign_revision = c.revision
    ORDER BY r.campaign_revision DESC LIMIT 1`)[0]

  if (!run) {
    return {
      campaignId,
      runId: null,
      pendingCount: 0,
      items: [],
      attributionSnippet: attributionSnippet(businessId),
    } satisfies CampaignBundle
  }
  const runId = String(run["id"])
  const tasks = ((run["snapshot"] as { tasks?: Array<{ id: string; title: string }> })?.tasks ?? [])
  const taskTitle = (id: string) => tasks.find(t => t.id === id)?.title ?? "Deliverable"

  const [ghRows, wpRows, liRows, emailRows] = yield* Effect.all([
    sql`SELECT d.task_id, o.id, o.file_path, o.action_kind, growth_execution_state(o.id) AS state
      FROM marketing_campaign_github_deliveries d
      JOIN growth_execution_operations o ON o.id = d.github_operation_id AND o.business_id = d.business_id
      WHERE d.business_id = ${businessId} AND d.run_id = ${runId} AND growth_execution_state(o.id) = 'PREPARED'`,
    sql`SELECT d.task_id, w.id, w.target_title, w.kind, w.status
      FROM marketing_campaign_deliveries d
      JOIN wordpress_changes w ON w.id = d.wordpress_change_id AND w.business_id = d.business_id
      WHERE d.business_id = ${businessId} AND d.run_id = ${runId} AND w.status = 'PROPOSED'`,
    sql`SELECT d.task_id, a.id, a.status, a.after_values->>'text' AS text
      FROM marketing_campaign_social_deliveries d
      JOIN account_actions a ON a.id = d.account_action_id AND a.business_id = d.business_id
      WHERE d.business_id = ${businessId} AND d.run_id = ${runId} AND a.status = 'PROPOSED'`,
    sql`SELECT d.task_id, m.id, m.recipient, m.subject, m.status
      FROM marketing_campaign_email_deliveries d
      JOIN outreach_messages m ON m.id = d.outreach_message_id AND m.business_id = d.business_id
      WHERE d.business_id = ${businessId} AND d.run_id = ${runId} AND m.status = 'DRAFT'`,
  ])

  const items: BundleItem[] = [
    ...ghRows.map((r): BundleItem => ({
      kind: "GITHUB_PR",
      id: String(r["id"]),
      taskId: String(r["task_id"]),
      title: taskTitle(String(r["task_id"])),
      status: String(r["state"]),
      summary: `GitHub ${String(r["action_kind"])}: ${String(r["file_path"])}`,
    })),
    ...wpRows.map((r): BundleItem => ({
      kind: "WORDPRESS_CHANGE",
      id: String(r["id"]),
      taskId: String(r["task_id"]),
      title: taskTitle(String(r["task_id"])),
      status: String(r["status"]),
      summary: `WordPress ${String(r["kind"])}: ${String(r["target_title"])}`,
    })),
    ...liRows.map((r): BundleItem => ({
      kind: "LINKEDIN_POST",
      id: String(r["id"]),
      taskId: String(r["task_id"]),
      title: taskTitle(String(r["task_id"])),
      status: String(r["status"]),
      summary: `LinkedIn post: ${String(r["text"] ?? "").slice(0, 120)}`,
    })),
    ...emailRows.map((r): BundleItem => ({
      kind: "EMAIL_DRAFT",
      id: String(r["id"]),
      taskId: String(r["task_id"]),
      title: taskTitle(String(r["task_id"])),
      status: String(r["status"]),
      summary: `Email to ${String(r["recipient"])}: ${String(r["subject"])}`,
    })),
  ]

  return {
    campaignId,
    runId,
    pendingCount: items.length,
    items,
    attributionSnippet: attributionSnippet(businessId),
  } satisfies CampaignBundle
})

const authorizeGithubOp = (session: Session, businessId: string, operationId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.withTransaction(Effect.gen(function*() {
    const op = (yield* sql`SELECT id, patch_sha256,
        (SELECT max(revision) FROM growth_execution_events WHERE operation_id = growth_execution_operations.id) AS rev
      FROM growth_execution_operations
      WHERE id = ${operationId} AND business_id = ${businessId} FOR UPDATE`)[0]
    if (!op) return yield* Effect.fail("OperationNotFound")
    const nextRev = Number(op["rev"] ?? 0) + 1
    const expiresAt = new Date(Date.now() + 24 * 3600_000).toISOString()
    yield* sql`INSERT INTO growth_execution_events(operation_id, business_id, revision, state, actor, user_id, reason, detail)
      VALUES (${operationId}, ${businessId}, ${nextRev}, 'AUTHORIZED', 'OPERATOR', ${session.userId}, 'Approved via campaign bundle',
        ${JSON.stringify({ approvedPatchSha256: String(op["patch_sha256"]), expiresAt })}::jsonb)`
  }))
})

export const approveCampaignBundle = (session: Session, businessId: string, campaignId: string) => Effect.gen(function*() {
  const bundle = yield* readCampaignBundle(session.accountId, businessId, campaignId)
  const approved: Array<{ kind: BundleItem["kind"]; id: string; title: string }> = []
  const skipped: Array<{ kind: BundleItem["kind"]; id: string; title: string; reason: string }> = []

  const errReason = (e: unknown) =>
    typeof e === "object" && e !== null && "reason" in e ? String((e as { reason: unknown }).reason)
    : e instanceof Error ? e.message
    : String(e)

  for (const item of bundle.items) {
    if (item.kind === "GITHUB_PR") {
      const res = yield* authorizeGithubOp(session, businessId, item.id).pipe(Effect.either)
      if (res._tag === "Right") approved.push({ kind: item.kind, id: item.id, title: item.title })
      else skipped.push({ kind: item.kind, id: item.id, title: item.title, reason: errReason(res.left) })
    } else if (item.kind === "WORDPRESS_CHANGE") {
      const res = yield* approveChange(session, businessId, item.id).pipe(Effect.either)
      if (res._tag === "Right") approved.push({ kind: item.kind, id: item.id, title: item.title })
      else skipped.push({ kind: item.kind, id: item.id, title: item.title, reason: errReason(res.left) })
    } else if (item.kind === "LINKEDIN_POST") {
      const res = yield* approveAction(session, businessId, item.id).pipe(Effect.either)
      if (res._tag === "Right") approved.push({ kind: item.kind, id: item.id, title: item.title })
      else skipped.push({ kind: item.kind, id: item.id, title: item.title, reason: errReason(res.left) })
    } else if (item.kind === "EMAIL_DRAFT") {
      const res = yield* approveOutreach({ accountId: session.accountId, userId: session.userId, businessId }, item.id).pipe(Effect.either)
      if (res._tag === "Right") approved.push({ kind: item.kind, id: item.id, title: item.title })
      else skipped.push({ kind: item.kind, id: item.id, title: item.title, reason: errReason(res.left) })
    }
  }

  return { campaignId, runId: bundle.runId, approved, skipped }
})

export const campaignBundleDeclarations: ReadonlyArray<ToolDeclaration> = [{
  name: "read_campaign_bundle",
  description: "Read all pending deliverables for a campaign's current run in one bundle (GitHub PRs, WordPress changes, LinkedIn posts, Resend email drafts) plus the 1-line attribution script snippet. The operator can approve and ship the entire bundle in one click in the Campaigns view. Read-only.",
  parametersJsonSchema: JSONSchema.make(BundleInput),
}]

export const dispatchCampaignBundle = (ctx: ToolContext, raw: unknown) => Effect.gen(function*() {
  const input = yield* Schema.decodeUnknown(BundleInput, { onExcessProperty: "error" })(raw)
  const bundle = yield* readCampaignBundle(ctx.accountId, ctx.businessId, input.campaignId)
  return {
    summary: bundle.pendingCount === 0
      ? "No pending deliverables in this campaign bundle"
      : `${bundle.pendingCount} deliverable${bundle.pendingCount === 1 ? "" : "s"} ready for 1-click bundle approval`,
    citations: [],
    data: bundle,
  }
})

export const campaignBundleApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  const handleErr = (e: unknown) => {
    if (typeof e === "object" && e !== null && "_tag" in e && e._tag === "NotAuthenticated") return json(401, { _tag: "NotAuthenticated" }, PRIVATE)
    if (e instanceof AgentNotInScope) return json(404, { _tag: "NotFound" }, PRIVATE)
    return json(503, { _tag: "CampaignBundleUnavailable" }, PRIVATE)
  }
  return HttpRouter.empty.pipe(
    HttpRouter.get("/api/businesses/:id/campaigns/:campaignId/bundle", operator(session => Effect.gen(function*() {
      const { params } = yield* HttpRouter.RouteContext
      const businessId = params["id"] ?? "", campaignId = params["campaignId"] ?? ""
      if (decodeRouteId(businessId)._tag === "Left" || decodeRouteId(campaignId)._tag === "Left") return yield* json(404, { _tag: "NotFound" }, PRIVATE)
      const bundle = yield* readCampaignBundle(session.accountId, businessId, campaignId)
      return yield* json(200, bundle, PRIVATE)
    })).pipe(Effect.catchAll(handleErr))),
    HttpRouter.post("/api/businesses/:id/campaigns/:campaignId/bundle/approve", operator(session => Effect.gen(function*() {
      const { params } = yield* HttpRouter.RouteContext
      const businessId = params["id"] ?? "", campaignId = params["campaignId"] ?? ""
      if (decodeRouteId(businessId)._tag === "Left" || decodeRouteId(campaignId)._tag === "Left") return yield* json(404, { _tag: "NotFound" }, PRIVATE)
      const result = yield* approveCampaignBundle(session, businessId, campaignId)
      return yield* json(200, result, PRIVATE)
    })).pipe(Effect.catchAll(handleErr))),
  )
}
