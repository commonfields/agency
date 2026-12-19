import { SqlClient } from "@effect/sql"
import { BusinessRepository } from "@openrecord/db"
import { CampaignBrief, campaignTrackedUrl } from "@openrecord/contracts"
import { Data, Effect, JSONSchema, Schema } from "effect"
import { AgentNotInScope } from "./agent-tool-errors.js"
import { linkedinPosts, Prepare, prepareAction } from "./account-actions.js"
import { prepareOutreach } from "./prospecting.js"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"

export class DistributionRefused extends Data.TaggedError("DistributionRefused")<{ reason: string }> {}
const refuse = (reason: string) => Effect.fail(new DistributionRefused({ reason }))
const Input = Schema.Struct({
  runId: Schema.UUID, taskId: Schema.UUID, websiteTaskId: Schema.UUID, bindingId: Schema.UUID,
  author: Schema.optional(Schema.String.pipe(Schema.pattern(/^urn:li:(organization|person):[A-Za-z0-9_-]+$/))),
  scheduleAt: Schema.optional(Schema.String.pipe(Schema.maxLength(40))),
  rationale: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(1800)),
})
const EmailInput = Schema.Struct({
  runId: Schema.UUID,
  taskId: Schema.UUID,
  websiteTaskId: Schema.UUID,
  bindingId: Schema.UUID,
  prospectIds: Schema.Array(Schema.UUID).pipe(Schema.minItems(1), Schema.maxItems(20)),
  subject: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(200)),
})
const Read = Schema.Struct({ campaignId: Schema.UUID })
const scoped = (ctx: Pick<ToolContext, "accountId" | "businessId">) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(ctx.accountId, ctx.businessId))) return yield* Effect.fail(new AgentNotInScope())
})

export const prepareCampaignDistribution = (ctx: ToolContext, raw: unknown) => Effect.gen(function*() {
  const input = yield* Schema.decodeUnknown(Input, { onExcessProperty: "error" })(raw)
  if (input.scheduleAt && !Number.isFinite(Date.parse(input.scheduleAt))) return yield* refuse("ScheduleInvalid")
  yield* scoped(ctx)
  const sql = yield* SqlClient.SqlClient
  const saved = yield* sql.withTransaction(Effect.gen(function*() {
    const run = (yield* sql`SELECT r.campaign_id,r.campaign_revision,r.snapshot,r.cancelled_at,c.revision,c.objective_goal_id
      FROM marketing_campaign_runs r JOIN marketing_campaigns c ON c.id=r.campaign_id AND c.business_id=r.business_id
      WHERE r.id=${input.runId} AND r.business_id=${ctx.businessId} FOR UPDATE OF c,r`)[0]
    if (!run) return yield* Effect.fail(new AgentNotInScope())
    const existing = (yield* sql`SELECT d.*,a.status,a.scheduled_for,a.target->>'author' AS author FROM marketing_campaign_social_deliveries d
      JOIN account_actions a ON a.id=d.account_action_id WHERE d.run_id=${input.runId} AND d.task_id=${input.taskId} AND d.business_id=${ctx.businessId}`)[0]
    if (existing) {
      if (existing["artifact_binding_id"] !== input.bindingId || existing["website_task_id"] !== input.websiteTaskId ||
        (input.author && existing["author"] !== input.author) ||
        ((input.scheduleAt ? new Date(input.scheduleAt).toISOString() : null) !== (existing["scheduled_for"] ? new Date(String(existing["scheduled_for"])).toISOString() : null))) return yield* refuse("DeliverableAlreadyLinked")
      return { status: String(existing["status"]), accountActionId: String(existing["account_action_id"]), trackedUrl: String(existing["tracked_url"]), reused: true }
    }
    if (run["cancelled_at"] || Number(run["revision"]) !== Number(run["campaign_revision"])) return yield* refuse("StaleCampaignRun")
    const brief = yield* Schema.decodeUnknown(CampaignBrief)(run["snapshot"])
    if (brief.status === "CLOSED") return yield* refuse("CampaignClosed")
    const task = brief.tasks.find(t => t.id === input.taskId)
    if (!task || task.channel !== "SOCIAL" || !brief.tasks.some(t => t.id === input.websiteTaskId && t.channel === "WEBSITE")) return yield* refuse("UnsupportedDeliverable")
    const binding = (yield* sql`SELECT b.artifact_id,b.artifact_version,b.content_digest,a.version,a.kind,a.format,a.archived_at,v.content
      FROM campaign_artifact_bindings b JOIN agent_artifacts a ON a.id=b.artifact_id AND a.business_id=b.business_id
      JOIN agent_artifact_versions v ON v.artifact_id=b.artifact_id AND v.version=b.artifact_version
      WHERE b.id=${input.bindingId} AND b.business_id=${ctx.businessId} AND b.campaign_id=${run["campaign_id"] as string}
        AND b.campaign_revision=${Number(run["campaign_revision"])} AND b.task_id=${input.taskId} FOR UPDATE OF a`)[0]
    if (!binding) return yield* Effect.fail(new AgentNotInScope())
    if (binding["archived_at"] || binding["version"] !== binding["artifact_version"]) return yield* refuse("StaleArtifact")
    if (binding["kind"] !== "SOCIAL_POST" || binding["format"] !== "MARKDOWN") return yield* refuse("PlainSocialPostRequired")
    const destinations = yield* sql`SELECT campaign_live_destinations(${ctx.businessId}::uuid,${input.runId}::uuid,${input.websiteTaskId}::uuid) AS url`
    const urls = [...new Set(destinations.flatMap(d => typeof d["url"] === "string" ? [d["url"]] : []))]
    if (urls.length !== 1) return yield* refuse(urls.length ? "DestinationAmbiguous" : "LandingPageNotObserved")
    const tracked = campaignTrackedUrl(urls[0]!, String(run["campaign_id"]), { title: "LinkedIn post", channel: "SOCIAL" })
    if (!tracked) return yield* refuse("InvalidDestination")
    const url = new URL(tracked)
    if (url.protocol !== "https:" || url.username || url.password) return yield* refuse("InvalidDestination")
    url.searchParams.set("utm_content", input.taskId)
    const trackedUrl = url.href, text = String(binding["content"]).trim()
    if (!text.split(/\s+/).includes(trackedUrl)) return { status: "NEEDS_TRACKING_LINK", trackedUrl, reused: false }
    const parameters = yield* Schema.decodeUnknown(Prepare)({ kind: "PUBLISH_POST", post: text, author: input.author,
      scheduleAt: input.scheduleAt, rationale: input.rationale })
    const action = yield* prepareAction(ctx, parameters, "ASSISTANT", `campaign:${input.runId}:${input.taskId}:${input.bindingId}`)
    yield* sql`INSERT INTO marketing_campaign_social_deliveries(business_id,run_id,task_id,website_task_id,artifact_binding_id,account_action_id,destination,tracked_url,linked_by_user_id)
      VALUES(${ctx.businessId},${input.runId},${input.taskId},${input.websiteTaskId},${input.bindingId},${action.id},${urls[0]!},${trackedUrl},${ctx.userId})`
    return { status: action.status, accountActionId: action.id, trackedUrl, reused: false }
  }))
  return { summary: saved.status === "NEEDS_TRACKING_LINK" ? "Add the exact tracked link to the saved post, bind its new revision, then prepare again"
    : saved.reused ? "Existing campaign distribution returned; no new post was prepared" : "Campaign LinkedIn post prepared for operator approval; nothing published",
    citations: [], data: { ...saved, accountActionId: "accountActionId" in saved ? saved.accountActionId : null, executed: false, approval: "OPERATOR_REQUIRED", nextAction: saved.status === "NEEDS_TRACKING_LINK"
      ? "Edit the SOCIAL_POST artifact with this exact URL as a standalone word. Bind the new version to the same deliverable, then call prepare_campaign_distribution with the new binding id."
      : "Review the exact post and author in Needs you. After approval, the existing executor publishes and reads the post back. Read campaign distribution and campaign results before proposing a review." } }
})

export const prepareCampaignEmailDistribution = (ctx: ToolContext, raw: unknown) => Effect.gen(function*() {
  const input = yield* Schema.decodeUnknown(EmailInput, { onExcessProperty: "error" })(raw)
  yield* scoped(ctx)
  const sql = yield* SqlClient.SqlClient
  const prep = yield* sql.withTransaction(Effect.gen(function*() {
    const run = (yield* sql`SELECT r.campaign_id,r.campaign_revision,r.snapshot,r.cancelled_at,c.revision
      FROM marketing_campaign_runs r JOIN marketing_campaigns c ON c.id=r.campaign_id AND c.business_id=r.business_id
      WHERE r.id=${input.runId} AND r.business_id=${ctx.businessId} FOR UPDATE OF c,r`)[0]
    if (!run) return yield* Effect.fail(new AgentNotInScope())
    if (run["cancelled_at"] || Number(run["revision"]) !== Number(run["campaign_revision"])) return yield* refuse("StaleCampaignRun")
    const brief = yield* Schema.decodeUnknown(CampaignBrief)(run["snapshot"])
    if (brief.status === "CLOSED") return yield* refuse("CampaignClosed")
    const task = brief.tasks.find(t => t.id === input.taskId)
    if (!task || task.channel !== "EMAIL" || !brief.tasks.some(t => t.id === input.websiteTaskId && t.channel === "WEBSITE")) return yield* refuse("UnsupportedDeliverable")
    const binding = (yield* sql`SELECT b.artifact_id,b.artifact_version,a.version,a.kind,a.format,a.archived_at,v.content
      FROM campaign_artifact_bindings b JOIN agent_artifacts a ON a.id=b.artifact_id AND a.business_id=b.business_id
      JOIN agent_artifact_versions v ON v.artifact_id=b.artifact_id AND v.version=b.artifact_version
      WHERE b.id=${input.bindingId} AND b.business_id=${ctx.businessId} AND b.campaign_id=${run["campaign_id"] as string}
        AND b.campaign_revision=${Number(run["campaign_revision"])} AND b.task_id=${input.taskId} FOR UPDATE OF a`)[0]
    if (!binding) return yield* Effect.fail(new AgentNotInScope())
    if (binding["archived_at"] || binding["version"] !== binding["artifact_version"]) return yield* refuse("StaleArtifact")
    if (binding["kind"] !== "EMAIL") return yield* refuse("EmailArtifactRequired")
    const destinations = yield* sql`SELECT campaign_live_destinations(${ctx.businessId}::uuid,${input.runId}::uuid,${input.websiteTaskId}::uuid) AS url`
    const urls = [...new Set(destinations.flatMap(d => typeof d["url"] === "string" ? [d["url"]] : []))]
    if (urls.length !== 1) return yield* refuse(urls.length ? "DestinationAmbiguous" : "LandingPageNotObserved")
    const tracked = campaignTrackedUrl(urls[0]!, String(run["campaign_id"]), { title: "Email campaign", channel: "EMAIL" })
    if (!tracked) return yield* refuse("InvalidDestination")
    const url = new URL(tracked)
    if (url.protocol !== "https:" || url.username || url.password) return yield* refuse("InvalidDestination")
    url.searchParams.set("utm_content", input.taskId)
    const trackedUrl = url.href, body = String(binding["content"]).trim()
    if (!body.includes(trackedUrl)) return { needsTrackingLink: true as const, trackedUrl, destination: urls[0]!, body }
    return { needsTrackingLink: false as const, trackedUrl, destination: urls[0]!, body }
  }))
  if (prep.needsTrackingLink) {
    return {
      summary: "Add the exact tracked link to the saved email artifact, bind its new revision, then prepare again",
      citations: [],
      data: {
        status: "NEEDS_TRACKING_LINK",
        trackedUrl: prep.trackedUrl,
        drafts: [],
        executed: false,
        approval: "OPERATOR_REQUIRED",
        nextAction: "Edit the EMAIL artifact to include this exact tracked URL, bind the new revision to the EMAIL deliverable, then call prepare_campaign_email_distribution again.",
      },
    }
  }
  const drafts: Array<{ prospectId: string; messageId: string; status: string }> = []
  for (const prospectId of [...new Set(input.prospectIds)]) {
    const msg = yield* prepareOutreach(ctx, { prospectId, subject: input.subject, body: prep.body })
    const messageId = String(msg["id"])
    yield* sql`INSERT INTO marketing_campaign_email_deliveries(business_id,run_id,task_id,website_task_id,artifact_binding_id,outreach_message_id,destination,tracked_url,linked_by_user_id)
      VALUES(${ctx.businessId},${input.runId},${input.taskId},${input.websiteTaskId},${input.bindingId},${messageId},${prep.destination},${prep.trackedUrl},${ctx.userId})
      ON CONFLICT (outreach_message_id) DO NOTHING`
    drafts.push({ prospectId, messageId, status: String(msg["status"]) })
  }
  return {
    summary: `Prepared ${drafts.length} campaign email draft${drafts.length === 1 ? "" : "s"} for operator approval; nothing sent`,
    citations: [],
    data: {
      status: "DRAFT",
      trackedUrl: prep.trackedUrl,
      drafts,
      executed: false,
      approval: "OPERATOR_REQUIRED",
      nextAction: "Review and approve each exact email draft in Prospects / Needs you. Only opted-in contacts with a verified Resend sender can be sent.",
    },
  }
})

export const readCampaignDistribution = (ctx: Pick<ToolContext, "accountId" | "businessId">, campaignId: string) => Effect.gen(function*() {
  yield* scoped(ctx)
  const sql = yield* SqlClient.SqlClient
  if (!(yield* sql`SELECT id FROM marketing_campaigns WHERE id=${campaignId} AND business_id=${ctx.businessId}`)[0]) return yield* Effect.fail(new AgentNotInScope())
  const rows = yield* sql`SELECT d.task_id,d.run_id,d.tracked_url,d.artifact_binding_id,a.id,a.status,a.failure,a.result,a.target,a.scheduled_for,a.decided_at,
      r.campaign_revision,r.cancelled_at,c.revision,campaign_social_delivery_current(a.id) AS current
    FROM marketing_campaign_social_deliveries d JOIN marketing_campaign_runs r ON r.id=d.run_id AND r.business_id=d.business_id
    JOIN marketing_campaigns c ON c.id=r.campaign_id AND c.business_id=r.business_id
    JOIN account_actions a ON a.id=d.account_action_id AND a.account_id=${ctx.accountId}
    WHERE d.business_id=${ctx.businessId} AND r.campaign_id=${campaignId} ORDER BY d.created_at DESC LIMIT 30`
  const emailRows = yield* sql`SELECT d.task_id,d.run_id,d.tracked_url,d.artifact_binding_id,m.id,m.prospect_id,m.recipient,m.sender,m.subject,m.status,m.approved_at,m.attempted_at,m.last_checked_at,m.failure
    FROM marketing_campaign_email_deliveries d JOIN marketing_campaign_runs r ON r.id=d.run_id AND r.business_id=d.business_id
    JOIN outreach_messages m ON m.id=d.outreach_message_id AND m.business_id=d.business_id
    WHERE d.business_id=${ctx.businessId} AND r.campaign_id=${campaignId} ORDER BY d.created_at DESC LIMIT 50`
  const posts = yield* linkedinPosts(ctx.accountId, ctx.businessId, 50).pipe(Effect.map(p => ({ status: "READ", posts: p.posts })),
    Effect.orElseSucceed(() => ({ status: "UNAVAILABLE", posts: [] })))
  return { campaignId, observedAt: new Date().toISOString(), coverage: "At most 30 LinkedIn and 50 email distribution records, newest first. LinkedIn statistics cover at most 50 recent account posts.",
    deliveries: rows.map(r => ({ runId: String(r["run_id"]), taskId: String(r["task_id"]), accountActionId: String(r["id"]),
      bindingId: String(r["artifact_binding_id"]), status: String(r["status"]), current: r["current"] === true, campaignRevision: Number(r["campaign_revision"]),
      trackedUrl: String(r["tracked_url"]), scheduledFor: r["scheduled_for"], decidedAt: r["decided_at"], failure: r["failure"], receipt: r["result"],
      metrics: posts.posts.find(p => p.accountActionId === r["id"]) ?? null })),
    emailDeliveries: emailRows.map(r => ({ runId: String(r["run_id"]), taskId: String(r["task_id"]), messageId: String(r["id"]),
      prospectId: String(r["prospect_id"]), bindingId: String(r["artifact_binding_id"]), recipient: String(r["recipient"]), sender: String(r["sender"]),
      subject: String(r["subject"]), status: String(r["status"]), trackedUrl: String(r["tracked_url"]), approvedAt: r["approved_at"],
      // Attempt and check times do not establish when a provider sent or delivered the email.
      attemptedAt: r["attempted_at"], lastCheckedAt: r["last_checked_at"], sentAt: null, deliveredAt: null, failure: r["failure"] })),
    statisticsStatus: posts.status, note: "Delivery is provider read-back, not business impact. LinkedIn company pages have lifetime organic statistics; member profiles do not. Read read_campaign_results for tagged GA4 sessions, key events and Stripe revenue. Platform attribution is descriptive, never causal lift or qualified customers." }
})

export const distributionDeclarations: ReadonlyArray<ToolDeclaration> = [
  { name: "prepare_campaign_distribution", description: "Prepare campaign-bound LinkedIn publishing from an exact SOCIAL_POST artifact binding. Requires a current run, SOCIAL task and a WEBSITE task with an observed live landing page. Returns NEEDS_TRACKING_LINK until the artifact contains the exact generated URL; edit and rebind it, then retry. Optional author comes from read_linkedin_posts; scheduleAt follows prepare_account_action. A successful preparation creates one existing account-action approval card. Never approves, publishes or spends. Retries return the original action; new copy requires a new campaign run.", parametersJsonSchema: JSONSchema.make(Input) },
  { name: "prepare_campaign_email_distribution", description: "Prepare campaign-bound Resend email drafts from an exact EMAIL artifact binding for up to 20 opted-in contacts. Requires a current run, EMAIL task, a WEBSITE task with an observed live landing page, and a configured verified Resend sender. Returns NEEDS_TRACKING_LINK until the EMAIL artifact contains the exact generated UTM URL; edit and rebind it, then retry. Saves exact drafts for operator approval; never approves or sends.", parametersJsonSchema: JSONSchema.make(EmailInput) },
  { name: "read_campaign_distribution", description: "Read campaign-bound LinkedIn and Resend email delivery states, exact artifact bindings, tracked URLs, read-back receipts and company-page organic statistics. Missing statistics and profile statistics remain unknown. Read campaign results separately for GA4 conversions and Stripe revenue, and use propose_campaign_review for the next experiment.", parametersJsonSchema: JSONSchema.make(Read) },
]
export const dispatchDistribution = (ctx: ToolContext, name: string, raw: unknown) =>
  name === "prepare_campaign_distribution" ? prepareCampaignDistribution(ctx, raw)
  : name === "prepare_campaign_email_distribution" ? prepareCampaignEmailDistribution(ctx, raw)
  : Effect.gen(function*() { const input = yield* Schema.decodeUnknown(Read, { onExcessProperty: "error" })(raw)
    return { summary: "Campaign distribution receipts and available statistics read", citations: [], data: yield* readCampaignDistribution(ctx, input.campaignId) } })
