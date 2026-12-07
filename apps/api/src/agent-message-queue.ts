// Messages queued behind the turn under way, kept on the server (migration
// 0128) so they survive the app quitting and show on every device. The person
// adds, edits, reorders and removes them; the worker sends the first one when
// the turn completes (startQueuedMessages). Stopping a turn, or a turn
// failing, holds the queue until the person resumes it; "send now" moves a
// message to the front and stops the turn without holding.
import { SqlClient } from "@effect/sql"
import { AgentReference, HarnessSelection, MAX_AGENT_REFERENCES } from "@openrecord/contracts"
import { Effect, Schema } from "effect"
import { AgentRequestRefused, cancelAgentRequest, startQueuedMessages } from "./agent-request-queue.js"
import { resolveComposerReferences } from "./composer-references.js"

import { MAX_QUEUED } from "./agent-queue-limits.js"

const refuse = (reason: AgentRequestRefused["reason"]) => Effect.fail(new AgentRequestRefused({ reason }))
const Text = Schema.String.pipe(Schema.minLength(1), Schema.maxLength(4000))
const trimText = (raw: unknown) => typeof raw === "object" && raw !== null && typeof (raw as { text?: unknown }).text === "string"
  ? { ...raw, text: (raw as { text: string }).text.trim() } : raw
const QueueInput = Schema.Struct({ text: Text, selection: Schema.optional(HarnessSelection), style: Schema.optional(Schema.Literal("friendly", "concise", "detailed")),
  surfaces: Schema.optional(Schema.Array(Schema.Literal("ui")).pipe(Schema.maxItems(4))),
  helpers: Schema.optional(Schema.Union(Schema.Literal("chat", "hosted"), HarnessSelection)),
  references: Schema.optional(Schema.Array(AgentReference).pipe(Schema.maxItems(MAX_AGENT_REFERENCES),
    Schema.filter(refs => new Set(refs.map(r => `${r.kind}:${r.id.toLowerCase()}`)).size === refs.length))),
  /** Goes before the others: a note the run never read is the person's next message. */
  first: Schema.optional(Schema.Boolean) })
const EditInput = Schema.Struct({ text: Text })
const MoveInput = Schema.Struct({ before: Schema.NullOr(Schema.UUID) })

type Member = { readonly accountId: string; readonly userId: string }
export interface QueuedMessage { readonly id: string; readonly text: string; readonly createdAt: string; readonly updatedAt: string }
export interface MessageQueue { readonly conversationId: string; readonly held: boolean; readonly items: ReadonlyArray<QueuedMessage> }

/** Locks the member's own live chat, or refuses. */
const lockConversation = (member: Member, conversationId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const row = (yield* sql`SELECT id,business_id,queue_held_at FROM agent_conversations WHERE id=${conversationId} AND account_id=${member.accountId}
    AND user_id=${member.userId} AND expires_at>now() FOR UPDATE`)[0]
  if (!row) return yield* refuse("NOT_FOUND")
  return row
})
/** Locks one of the member's queued messages, or refuses. */
const lockItem = (member: Member, id: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const row = (yield* sql`SELECT id,conversation_id FROM agent_queued_messages WHERE id=${id} AND account_id=${member.accountId} AND user_id=${member.userId} FOR UPDATE`)[0]
  if (!row) return yield* refuse("NOT_FOUND")
  return { id: String(row["id"]), conversationId: String(row["conversation_id"]) }
})

/** The chat's queue, first message first. */
export const readQueue = (member: Member, conversationId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const conversation = (yield* sql`SELECT queue_held_at FROM agent_conversations WHERE id=${conversationId} AND account_id=${member.accountId} AND user_id=${member.userId}`)[0]
  if (!conversation) return yield* refuse("NOT_FOUND")
  const rows = yield* sql`SELECT id,payload->>'message' AS text,created_at,updated_at FROM agent_queued_messages WHERE conversation_id=${conversationId}
    AND account_id=${member.accountId} AND user_id=${member.userId} ORDER BY sort`
  return {
    conversationId, held: conversation["queue_held_at"] !== null,
    items: rows.map(r => ({ id: String(r["id"]), text: String(r["text"]), createdAt: new Date(String(r["created_at"])).toISOString(), updatedAt: new Date(String(r["updated_at"])).toISOString() })),
  } satisfies MessageQueue
})

/** Queues a message behind the chat's turn; an idle chat sends it at once. */
export const queueMessage = (member: Member, conversationId: string, raw: unknown) => Effect.gen(function*() {
  const input = yield* Schema.decodeUnknown(QueueInput, { onExcessProperty: "error" })(trimText(raw))
  const sql = yield* SqlClient.SqlClient
  const id = yield* sql.withTransaction(Effect.gen(function*() {
    const conv = yield* lockConversation(member, conversationId)
    if (input.references?.length) {
      const checked = yield* resolveComposerReferences({ accountId: member.accountId, userId: member.userId, businessId: conv["business_id"] === null ? null : String(conv["business_id"]) }, input.references)
      if (!checked) return yield* refuse("NOT_FOUND")
    }
    const stats = (yield* sql`SELECT count(*)::int AS n, coalesce(max(sort),0) AS last, coalesce(min(sort),1) AS head FROM agent_queued_messages WHERE conversation_id=${conversationId}`)[0]
    if (Number(stats?.["n"] ?? 0) >= MAX_QUEUED) return yield* refuse("QUEUE_FULL")
    const payload = { message: input.text, ...(input.selection ? { selection: input.selection } : {}), ...(input.style ? { style: input.style } : {}), ...(input.surfaces ? { surfaces: input.surfaces } : {}), ...(input.helpers ? { helpers: input.helpers } : {}), ...(input.references?.length ? { references: input.references } : {}) }
    const row = (yield* sql`INSERT INTO agent_queued_messages(account_id,user_id,conversation_id,sort,payload)
      VALUES (${member.accountId},${member.userId},${conversationId},${input.first ? Number(stats?.["head"] ?? 1) - 1 : Number(stats?.["last"] ?? 0) + 1},${JSON.stringify(payload)}::jsonb) RETURNING id`)[0]
    return String(row!["id"])
  }))
  const started = yield* startQueuedMessages(conversationId)
  return { id, started: started[0] ?? null, queue: yield* readQueue(member, conversationId) }
})

/** Rewrites a queued message's text. */
export const editQueued = (member: Member, id: string, raw: unknown) => Effect.gen(function*() {
  const input = yield* Schema.decodeUnknown(EditInput, { onExcessProperty: "error" })(trimText(raw))
  const sql = yield* SqlClient.SqlClient
  const item = yield* sql.withTransaction(Effect.gen(function*() {
    const item = yield* lockItem(member, id)
    yield* sql`UPDATE agent_queued_messages SET payload=jsonb_set(payload,'{message}',to_jsonb(${input.text}::text)),updated_at=now() WHERE id=${id}`
    return item
  }))
  return yield* readQueue(member, item.conversationId)
})

/** Moves a queued message before another (null: to the end). */
export const moveQueued = (member: Member, id: string, raw: unknown) => Effect.gen(function*() {
  const input = yield* Schema.decodeUnknown(MoveInput, { onExcessProperty: "error" })(raw)
  const sql = yield* SqlClient.SqlClient
  const item = yield* sql.withTransaction(Effect.gen(function*() {
    const item = yield* lockItem(member, id)
    yield* lockConversation(member, item.conversationId)
    const order = (yield* sql`SELECT id FROM agent_queued_messages WHERE conversation_id=${item.conversationId} ORDER BY sort`).map(r => String(r["id"])).filter(x => x !== id)
    const at = input.before === null ? order.length : order.indexOf(input.before)
    if (at < 0) return yield* refuse("CONFLICT")
    order.splice(at, 0, id)
    for (const [i, x] of order.entries()) yield* sql`UPDATE agent_queued_messages SET sort=${i + 1} WHERE id=${x}`
    return item
  }))
  return yield* readQueue(member, item.conversationId)
})

/** Takes a message out of the queue. */
export const removeQueued = (member: Member, id: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const item = yield* sql.withTransaction(Effect.gen(function*() {
    const item = yield* lockItem(member, id)
    yield* sql`DELETE FROM agent_queued_messages WHERE id=${id}`
    return item
  }))
  return yield* readQueue(member, item.conversationId)
})

/** Lets a held queue run again: its first message goes as soon as the chat is idle. */
export const resumeQueue = (member: Member, conversationId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql.withTransaction(Effect.gen(function*() {
    yield* lockConversation(member, conversationId)
    yield* sql`UPDATE agent_conversations SET queue_held_at=NULL WHERE id=${conversationId}`
  }))
  const started = yield* startQueuedMessages(conversationId)
  return { started: started[0] ?? null, queue: yield* readQueue(member, conversationId) }
})

/** Sends a queued message next: it moves to the front, the queue is released, and the turn under way stops. */
export const sendQueuedNow = (member: Member, id: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const { conversationId, active } = yield* sql.withTransaction(Effect.gen(function*() {
    const item = yield* lockItem(member, id)
    yield* lockConversation(member, item.conversationId)
    const first = (yield* sql`SELECT coalesce(min(sort),1) AS s FROM agent_queued_messages WHERE conversation_id=${item.conversationId}`)[0]
    yield* sql`UPDATE agent_queued_messages SET sort=${Number(first?.["s"] ?? 1) - 1} WHERE id=${id}`
    yield* sql`UPDATE agent_conversations SET queue_held_at=NULL WHERE id=${item.conversationId}`
    const active = (yield* sql`SELECT request_id FROM agent_request_jobs WHERE conversation_id=${item.conversationId} AND status IN ('QUEUED','RUNNING') LIMIT 1`)[0]
    return { conversationId: item.conversationId, active: active ? String(active["request_id"]) : null }
  }))
  if (active) yield* cancelAgentRequest(member.accountId, member.userId, active, false)
  // A stopped run releases the chat within a few seconds; the worker's next pass sends the message if it is not free yet.
  const started = yield* startQueuedMessages(conversationId)
  return { started: started[0] ?? null, stopped: active, queue: yield* readQueue(member, conversationId) }
})
