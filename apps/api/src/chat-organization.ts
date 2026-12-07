import { SqlClient } from "@effect/sql"
import { HttpRouter, HttpServerRequest } from "@effect/platform"
import { Effect, Schema } from "effect"
import { listConversations } from "./agent-conversations.js"
import {
  decode,
  json,
  operatorSessionFor,
  readJson,
  type WithSession,
} from "./record-routes.js"

export const ChatListStatus = Schema.Literal(
  "ACTIVE",
  "UNREAD",
  "SNOOZED",
  "ALL",
)
export type ChatListStatus = typeof ChatListStatus.Type
const Revision = Schema.Int.pipe(Schema.between(0, 2147483647))
const Ids = Schema.Array(Schema.UUID).pipe(
  Schema.maxItems(500),
  Schema.filter((ids) => new Set(ids).size === ids.length),
)
const Presets = Schema.Array(Schema.Int.pipe(Schema.between(5, 43200))).pipe(
  Schema.minItems(1),
  Schema.maxItems(4),
  Schema.filter((values) => new Set(values).size === values.length),
)
const Chat = { id: Schema.UUID, expectedRevision: Revision }
export const OrganizationCommand = Schema.Union(
  Schema.Struct({
    kind: Schema.Literal("SNOOZE"),
    ...Chat,
    untilMs: Schema.Int.pipe(
      Schema.positive(),
      Schema.lessThan(8640000000000000),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("WAKE"), ...Chat }),
  Schema.Struct({ kind: Schema.Literal("UNREAD"), ...Chat }),
  Schema.Struct({
    kind: Schema.Literal("READ"),
    ...Chat,
    throughRevision: Revision,
  }),
  Schema.Struct({
    kind: Schema.Literal("RESET_ORDER"),
    expectedRevision: Revision,
  }),
  Schema.Struct({
    kind: Schema.Literal("ORDER"),
    expectedRevision: Revision,
    ids: Ids,
  }),
  Schema.Struct({
    kind: Schema.Literal("PRESETS"),
    expectedRevision: Revision,
    minutes: Presets,
  }),
  Schema.Struct({
    kind: Schema.Literal("SAVE_VIEW"),
    expectedRevision: Revision,
    id: Schema.UUID,
    name: Schema.Trim.pipe(Schema.minLength(1), Schema.maxLength(80)),
    status: ChatListStatus,
    businessId: Schema.NullOr(Schema.UUID),
  }),
  Schema.Struct({
    kind: Schema.Literal("DELETE_VIEW"),
    expectedRevision: Revision,
    id: Schema.UUID,
  }),
)
type Member = { readonly accountId: string; readonly userId: string }
export class ChatOrganizationError extends Error {
  constructor(
    readonly reason:
      | "NOT_FOUND"
      | "STALE"
      | "LIMIT"
      | "INVALID_SNOOZE"
      | "NAME_TAKEN",
  ) {
    super(reason)
  }
}
const refuse = (reason: ChatOrganizationError["reason"]) =>
  Effect.fail(new ChatOrganizationError(reason))
export const chatPreferences = (member: Member) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{
      revision: number
      order_initialized: boolean
      ordered_ids: string[]
      snooze_presets: number[]
    }>`SELECT revision,order_initialized,ordered_ids,snooze_presets FROM chat_list_preferences WHERE account_id=${member.accountId} AND user_id=${member.userId}`
    const views =
      yield* sql`SELECT id,name,filter_status,business_id FROM chat_saved_views WHERE account_id=${member.accountId} AND user_id=${member.userId} ORDER BY lower(name),id`
    return {
      revision: rows[0]?.revision ?? 0,
      orderInitialized: rows[0]?.order_initialized ?? false,
      orderedIds: rows[0]?.ordered_ids ?? [],
      snoozePresets: rows[0]?.snooze_presets ?? [60, 1440, 10080],
      views: views.map((v) => ({
        id: String(v["id"]),
        name: String(v["name"]),
        status: String(v["filter_status"]),
        businessId: v["business_id"] === null ? null : String(v["business_id"]),
      })),
    }
  })
export const changeChatOrganization = (
  member: Member,
  command: typeof OrganizationCommand.Type,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        if (
          !(yield* sql`SELECT 1 FROM account_users WHERE account_id=${member.accountId} AND user_id=${member.userId} FOR UPDATE`)[0]
        )
          return yield* refuse("NOT_FOUND")
        if (
          command.kind === "SNOOZE" ||
          command.kind === "WAKE" ||
          command.kind === "READ" ||
          command.kind === "UNREAD"
        ) {
          const chat =
            (yield* sql`SELECT revision,organization_revision,user_archived_at FROM agent_conversations WHERE id=${command.id} AND account_id=${member.accountId} AND user_id=${member.userId} AND depth=0 AND expires_at>now() FOR UPDATE`)[0]
          if (!chat) return yield* refuse("NOT_FOUND")
          if (
            Number(chat["organization_revision"]) !== command.expectedRevision
          )
            return yield* refuse("STALE")
          if (command.kind === "SNOOZE") {
            const updated =
              yield* sql`UPDATE agent_conversations SET snoozed_until=to_timestamp(${command.untilMs}/1000.0),organization_revision=organization_revision+1 WHERE id=${command.id} AND user_archived_at IS NULL AND to_timestamp(${command.untilMs}/1000.0)>now()+interval '30 seconds' AND to_timestamp(${command.untilMs}/1000.0)<=now()+interval '30 days' AND to_timestamp(${command.untilMs}/1000.0)<expires_at RETURNING id`
            if (!updated.length) return yield* refuse("INVALID_SNOOZE")
          } else if (command.kind === "WAKE")
            yield* sql`UPDATE agent_conversations SET snoozed_until=NULL,organization_revision=organization_revision+1 WHERE id=${command.id}`
          else if (command.kind === "UNREAD")
            yield* sql`UPDATE agent_conversations SET manually_unread=true,organization_revision=organization_revision+1 WHERE id=${command.id}`
          else
            yield* sql`UPDATE agent_conversations SET manually_unread=false,read_through_revision=greatest(read_through_revision,least(revision,${command.throughRevision})),organization_revision=organization_revision+1 WHERE id=${command.id}`
          return
        }
        yield* sql`INSERT INTO chat_list_preferences(account_id,user_id) VALUES(${member.accountId},${member.userId}) ON CONFLICT DO NOTHING`
        const pref = (yield* sql<{
          revision: number
          ordered_ids: string[]
        }>`SELECT revision,ordered_ids FROM chat_list_preferences WHERE account_id=${member.accountId} AND user_id=${member.userId} FOR UPDATE`)[0]
        if (!pref || pref.revision !== command.expectedRevision)
          return yield* refuse("STALE")
        switch (command.kind) {
          case "RESET_ORDER":
            yield* sql`UPDATE chat_list_preferences SET order_initialized=true,ordered_ids='{}' WHERE account_id=${member.accountId} AND user_id=${member.userId}`
            break
          case "ORDER": {
            const valid = command.ids.length
              ? yield* sql<{
                  id: string
                }>`SELECT id FROM agent_conversations WHERE account_id=${member.accountId} AND user_id=${member.userId} AND depth=0 AND expires_at>now() AND user_archived_at IS NULL AND id IN ${sql.in(command.ids)}`
              : []
            if (valid.length !== command.ids.length)
              return yield* refuse("NOT_FOUND")
            const live = pref.ordered_ids.length
              ? yield* sql<{
                  id: string
                }>`SELECT id FROM agent_conversations WHERE account_id=${member.accountId} AND user_id=${member.userId} AND depth=0 AND expires_at>now() AND user_archived_at IS NULL AND id IN ${sql.in(pref.ordered_ids)}`
              : []
            const keep = new Set(live.map((v) => v.id)),
              specified = new Set(command.ids.map((id) => id.toLowerCase()))
            const order = [
              ...command.ids.map((id) => id.toLowerCase()),
              ...pref.ordered_ids.filter(
                (id) => keep.has(id) && !specified.has(id),
              ),
            ].slice(0, 500)
            yield* sql`UPDATE chat_list_preferences SET order_initialized=true,ordered_ids=ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(order)}::jsonb)::uuid) WHERE account_id=${member.accountId} AND user_id=${member.userId}`
            break
          }
          case "PRESETS":
            yield* sql`UPDATE chat_list_preferences SET snooze_presets=ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(command.minutes)}::jsonb)::int) WHERE account_id=${member.accountId} AND user_id=${member.userId}`
            break
          case "SAVE_VIEW": {
            if (
              command.businessId &&
              !(yield* sql`SELECT 1 FROM businesses WHERE id=${command.businessId} AND account_id=${member.accountId} AND archived_at IS NULL`)[0]
            )
              return yield* refuse("NOT_FOUND")
            if (
              (yield* sql`SELECT 1 FROM chat_saved_views WHERE account_id=${member.accountId} AND user_id=${member.userId} AND lower(name)=lower(${command.name})`)[0]
            )
              return yield* refuse("NAME_TAKEN")
            const count =
              (yield* sql<{
                n: number
              }>`SELECT count(*)::int AS n FROM chat_saved_views WHERE account_id=${member.accountId} AND user_id=${member.userId}`)[0]
                ?.n ?? 0
            if (count >= 20) return yield* refuse("LIMIT")
            // A caller-chosen id is an idempotency key; collisions outside this scope disclose nothing.
            const inserted =
              yield* sql`INSERT INTO chat_saved_views(id,account_id,user_id,name,filter_status,business_id) VALUES(${command.id},${member.accountId},${member.userId},${command.name},${command.status},${command.businessId}) ON CONFLICT(id) DO NOTHING RETURNING id`
            if (!inserted.length) return yield* refuse("STALE")
            break
          }
          case "DELETE_VIEW": {
            if (
              !(yield* sql`DELETE FROM chat_saved_views WHERE id=${command.id} AND account_id=${member.accountId} AND user_id=${member.userId} RETURNING id`)
                .length
            )
              return yield* refuse("NOT_FOUND")
            break
          }
          default: {
            const _exhaustive: never = command
            return _exhaustive
          }
        }
        yield* sql`UPDATE chat_list_preferences SET revision=revision+1 WHERE account_id=${member.accountId} AND user_id=${member.userId}`
      }),
    )
  })
export const chatOrganizationApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  const failure = (error: unknown) => {
    if (error instanceof ChatOrganizationError)
      return json(
        error.reason === "NOT_FOUND" ? 404 : 409,
        { _tag: "ChatOrganizationRefused", reason: error.reason },
        { "cache-control": "no-store" },
      )
    const auth =
      typeof error === "object" &&
      error !== null &&
      "_tag" in error &&
      error._tag === "NotAuthenticated"
    return json(
      auth ? 401 : 503,
      { _tag: auth ? "NotAuthenticated" : "ChatOrganizationUnavailable" },
      { "cache-control": "no-store" },
    )
  }
  return HttpRouter.empty.pipe(
    HttpRouter.get(
      "/api/chat-workspace",
      operator((member) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest,
            params = new URL(request.url, "http://localhost").searchParams
          const status = decode(
              ChatListStatus,
              params.get("status") ?? "ACTIVE",
            ),
            business = params.get("businessId"),
            businessId =
              business === null ? null : decode(Schema.UUID, business)
          if (!status || (business !== null && !businessId))
            return yield* json(422, { _tag: "InvalidRequest" })
          const sql = yield* SqlClient.SqlClient
          if (
            businessId &&
            !(yield* sql`SELECT 1 FROM businesses WHERE id=${businessId} AND account_id=${member.accountId}`)[0]
          )
            return yield* refuse("NOT_FOUND")
          const list = yield* listConversations(member, false, {
            status,
            businessId,
            limit: 501,
            rootOnly: true,
          })
          const wake =
            (yield* sql`SELECT CASE WHEN min(snoozed_until) IS NULL THEN NULL ELSE greatest(1000,ceil(extract(epoch FROM (min(snoozed_until)-now()))*1000))::bigint END AS ms FROM agent_conversations WHERE account_id=${member.accountId} AND user_id=${member.userId} AND depth=0 AND user_archived_at IS NULL AND expires_at>now() AND snoozed_until>now() AND (${businessId}::uuid IS NULL OR business_id=${businessId}::uuid)`)[0]
          return yield* json(
            200,
            {
              wakeAfterMs: wake?.["ms"] == null ? null : Number(wake["ms"]),
              conversations: list.slice(0, 500),
              hasMore: list.length > 500,
              preferences: yield* chatPreferences(member),
            },
            { "cache-control": "no-store" },
          )
        }),
      ).pipe(Effect.catchAll(failure)),
    ),
    HttpRouter.post(
      "/api/chat-workspace/commands",
      operator((member) =>
        Effect.gen(function* () {
          const command = decode(OrganizationCommand, yield* readJson)
          if (!command) return yield* json(422, { _tag: "InvalidRequest" })
          yield* changeChatOrganization(member, command)
          return yield* json(
            200,
            { changed: true },
            { "cache-control": "no-store" },
          )
        }),
      ).pipe(Effect.catchAll(failure)),
    ),
  )
}
