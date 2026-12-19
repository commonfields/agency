import { SqlClient } from "@effect/sql"
import { Effect, Layer, Schedule, Schema } from "effect"
import { MAX_QUEUED } from "./agent-queue-limits.js"
import { BrowserPrepared } from "./browser-protocol.js"
import {
  browserBinding,
  browserCipher,
  browserHash,
  BrowserQueueError,
} from "./browser-queue.js"
import type { ToolContext } from "./agent-registry.js"

export const browserContinuationMessage = (id: string) =>
  `OpenRecord follow-up requested by the person after browser approval (${id}): Call browser_status to check this saved browser action's status, then inspect a fresh page snapshot before continuing the original request in this chat. Approval is not proof that the action completed. Do not repeat an approved or uncertain action. Every further change still needs a new exact approval. If its outcome cannot be verified, explain what is unknown.`

const readPrepared = (
  s: ToolContext,
  id: string,
  encrypted: string,
  hash: string,
) =>
  Effect.gen(function* () {
    const cipher = yield* browserCipher
    const raw = yield* Effect.try({
      try: () => cipher.decrypt(encrypted, browserBinding(s, id)),
      catch: () => new BrowserQueueError("CONFLICT"),
    })
    if (browserHash(raw) !== hash)
      return yield* Effect.fail(new BrowserQueueError("CONFLICT"))
    return yield* Schema.decodeUnknown(BrowserPrepared)(raw).pipe(
      Effect.mapError(() => new BrowserQueueError("CONFLICT")),
    )
  })
/** Called only inside the transaction claiming the owner's exact approval. */
export const createBrowserContinuation = (
  s: ToolContext,
  id: string,
  encrypted: string,
  hash: string,
) =>
  Effect.gen(function* () {
    const prepared = yield* readPrepared(s, id, encrypted, hash),
      meta = prepared.continuation,
      sql = yield* SqlClient.SqlClient
    if (!meta) return yield* Effect.fail(new BrowserQueueError("CONFLICT"))
    const source =
      (yield* sql`SELECT 1 FROM agent_conversations c JOIN agent_request_jobs j ON j.conversation_id=c.id
    WHERE c.id=${meta.conversationId} AND c.account_id=${s.accountId} AND c.user_id=${s.userId} AND c.business_id=${s.businessId}
      AND c.depth=0 AND c.expires_at>now() AND c.user_archived_at IS NULL AND j.request_id=${meta.requestId}
      AND j.account_id=${s.accountId} AND j.user_id=${s.userId} AND j.business_id=${s.businessId} AND j.continuation_policy='AUTO' AND j.status IN ('RUNNING','COMPLETED')`)[0]
    if (!source) return yield* Effect.fail(new BrowserQueueError("CONFLICT"))
    const count = Number(
      (yield* sql`SELECT count(*)::int AS n FROM browser_chat_continuations WHERE account_id=${s.accountId} AND user_id=${s.userId} AND status='WAITING'`)[0]?.[
        "n"
      ] ?? 0,
    )
    if (count >= 20) return yield* Effect.fail(new BrowserQueueError("BUSY"))
    yield* sql`INSERT INTO browser_chat_continuations(id,account_id,user_id,business_id,conversation_id,source_request_id,request_hash)
    VALUES(${id},${s.accountId},${s.userId},${s.businessId},${meta.conversationId},${meta.requestId},${hash})`
  })
export const cancelBrowserContinuation = (s: ToolContext, id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return (
      (yield* sql`UPDATE browser_chat_continuations SET status='CANCELLED',finished_at=now() WHERE id=${id}
    AND account_id=${s.accountId} AND user_id=${s.userId} AND business_id=${s.businessId} AND status='WAITING' RETURNING id`)
        .length > 0
    )
  })

/** A stopped host gives no authority to repeat its input; resume only to inspect. */
const reconcileBrowserAttempts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`WITH expired AS (UPDATE browser_commands c SET status='EXPIRED',finished_at=now()
    WHERE c.status='QUEUED' AND c.start_before<=now() AND EXISTS(SELECT 1 FROM browser_chat_continuations i WHERE i.id=c.id AND i.status='WAITING') RETURNING c.id)
    UPDATE browser_actions SET status='EXPIRED',finished_at=now() WHERE id IN(SELECT id FROM expired) AND status='QUEUED'`
  yield* sql`UPDATE browser_actions a SET status='UNKNOWN',finished_at=now() FROM browser_commands c
    WHERE a.id=c.id AND a.status IN ('QUEUED','RUNNING') AND EXISTS(SELECT 1 FROM browser_chat_continuations i WHERE i.id=a.id AND i.status='WAITING')
      AND (c.status IN ('FAILED','INTERRUPTED','CANCELLED','EXPIRED') OR (c.status='RUNNING' AND NOT EXISTS(SELECT 1 FROM browser_host h WHERE h.owner=c.host_id AND h.lease_until>now())))`
})
export const dispatchBrowserContinuations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* reconcileBrowserAttempts
  const candidates =
    yield* sql`SELECT i.id,i.account_id,i.user_id,i.business_id FROM browser_chat_continuations i JOIN browser_actions a ON a.id=i.id
    JOIN agent_request_jobs j ON j.request_id=i.source_request_id JOIN agent_conversations c ON c.id=i.conversation_id JOIN businesses b ON b.id=i.business_id AND b.account_id=i.account_id
    WHERE i.status='WAITING' AND (a.status NOT IN ('PENDING','QUEUED','RUNNING') OR i.expires_at<=now() OR j.status NOT IN ('RUNNING','COMPLETED')
      OR j.continuation_policy<>'AUTO' OR c.user_archived_at IS NOT NULL OR c.expires_at<=now() OR b.archived_at IS NOT NULL) ORDER BY i.checked_at,i.created_at LIMIT 20`
  let queued = 0
  for (const candidate of candidates) {
    const s = {
        accountId: String(candidate["account_id"]),
        userId: String(candidate["user_id"]),
        businessId: String(candidate["business_id"]),
      },
      id = String(candidate["id"])
    const inserted = yield* sql.withTransaction(
      Effect.gen(function* () {
        if (
          !(yield* sql`SELECT 1 FROM account_users WHERE account_id=${s.accountId} AND user_id=${s.userId} FOR UPDATE`)[0]
        )
          return false
        const action =
          (yield* sql`SELECT status,payload_ciphertext,request_hash FROM browser_actions WHERE id=${id} AND account_id=${s.accountId} AND user_id=${s.userId} AND business_id=${s.businessId} FOR UPDATE`)[0]
        const intent =
          (yield* sql`SELECT conversation_id,source_request_id,expires_at<=now() AS expired FROM browser_chat_continuations WHERE id=${id} AND account_id=${s.accountId} AND user_id=${s.userId} AND business_id=${s.businessId} AND status='WAITING' FOR UPDATE`)[0]
        if (!action || !intent) return false
        const skip = (
          reason: "EXPIRED" | "SOURCE_UNAVAILABLE" | "REQUEST_UNREADABLE",
        ) =>
          sql`UPDATE browser_chat_continuations SET status='SKIPPED',reason=${reason},finished_at=now() WHERE id=${id}`
        if (intent["expired"] === true) {
          yield* skip("EXPIRED")
          return false
        }
        const source =
          (yield* sql`SELECT c.id FROM agent_conversations c JOIN agent_request_jobs j ON j.conversation_id=c.id
        JOIN businesses b ON b.id=c.business_id AND b.account_id=c.account_id
        WHERE c.id=${String(intent["conversation_id"])} AND c.account_id=${s.accountId} AND c.user_id=${s.userId} AND c.business_id=${s.businessId}
          AND c.depth=0 AND c.user_archived_at IS NULL AND c.expires_at>now() AND b.archived_at IS NULL AND j.request_id=${String(intent["source_request_id"])}
          AND j.account_id=${s.accountId} AND j.user_id=${s.userId} AND j.business_id=${s.businessId} AND j.continuation_policy='AUTO' AND j.status IN ('RUNNING','COMPLETED') FOR UPDATE OF c`)[0]
        if (!source) {
          yield* skip("SOURCE_UNAVAILABLE")
          return false
        }
        if (["PENDING", "QUEUED", "RUNNING"].includes(String(action["status"])))
          return false
        yield* sql`UPDATE browser_chat_continuations SET checked_at=now() WHERE id=${id}`
        const stats =
          (yield* sql`SELECT count(*)::int AS n,coalesce(max(sort),0) AS last FROM agent_queued_messages WHERE conversation_id=${String(intent["conversation_id"])}`)[0]
        if (Number(stats?.["n"] ?? 0) >= MAX_QUEUED) return false
        const decoded = yield* readPrepared(
          s,
          id,
          String(action["payload_ciphertext"]),
          String(action["request_hash"]),
        ).pipe(Effect.option)
        const meta =
          decoded._tag === "Some" ? decoded.value.continuation : undefined
        if (
          !meta ||
          meta.conversationId !== intent["conversation_id"] ||
          meta.requestId !== intent["source_request_id"]
        ) {
          yield* skip("REQUEST_UNREADABLE")
          return false
        }
        const payload = {
          message: browserContinuationMessage(id),
          ...(meta.selection ? { selection: meta.selection } : {}),
          ...(meta.style ? { style: meta.style } : {}),
          ...(meta.surfaces ? { surfaces: meta.surfaces } : {}),
        }
        yield* sql`INSERT INTO agent_queued_messages(id,account_id,user_id,conversation_id,sort,payload)
        VALUES(${id},${s.accountId},${s.userId},${String(intent["conversation_id"])},${Number(stats?.["last"] ?? 0) + 1},${JSON.stringify(payload)}::jsonb)`
        yield* sql`UPDATE browser_chat_continuations SET status='QUEUED',queued_message_id=${id},finished_at=now() WHERE id=${id} AND status='WAITING'`
        return true
      }),
    )
    if (inserted) queued++
  }
  return queued
})
export const browserContinuationWorker = Layer.scopedDiscard(
  Effect.forkScoped(
    dispatchBrowserContinuations.pipe(
      Effect.catchAllCause(() =>
        Effect.logWarning("Browser continuation dispatcher unavailable"),
      ),
      Effect.repeat(Schedule.spaced("1 second")),
    ),
  ),
)
