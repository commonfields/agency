import { HttpRouter } from "@effect/platform";
import { SqlClient } from "@effect/sql";
import { Effect, Schema } from "effect";
import {
  decode,
  json,
  operatorSessionFor,
  readJson,
  type WithSession,
} from "./record-routes.js";
export const ChatPermission = Schema.Literal("READ_ONLY", "ASSISTED");
/** A helper can only narrow the parent's permissions, never escape them. */
export const chatReadOnly = (
  accountId: string,
  userId: string,
  conversationId: string,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`WITH RECURSIVE parents AS (
    SELECT id,parent_conversation_id,permission_mode,0 AS depth FROM agent_conversations WHERE id=${conversationId} AND account_id=${accountId} AND user_id=${userId}
    UNION ALL SELECT c.id,c.parent_conversation_id,c.permission_mode,p.depth+1 FROM agent_conversations c JOIN parents p ON c.id=p.parent_conversation_id WHERE c.account_id=${accountId} AND c.user_id=${userId} AND p.depth<10
  ) SELECT bool_or(permission_mode='READ_ONLY') AS restricted,count(*)::int AS n FROM parents`;
    // Missing ownership cannot grant mutation access.
    return !Number(rows[0]?.["n"]) || rows[0]?.["restricted"] === true;
  });
export const chatPermissionsApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession);
  const route = (write: boolean) =>
    operator((s) =>
      Effect.gen(function* () {
        const { params } = yield* HttpRouter.RouteContext;
        const id = decode(Schema.UUID, params["conversation"]);
        if (!id) return yield* json(422, { _tag: "InvalidRequest" });
        const input = write
          ? decode(Schema.Struct({ mode: ChatPermission }), yield* readJson)
          : null;
        if (write && !input)
          return yield* json(422, { _tag: "InvalidRequest" });
        const sql = yield* SqlClient.SqlClient;
        return yield* sql.withTransaction(
          Effect.gen(function* () {
            if (input) {
              yield* sql`SELECT account_id FROM account_users WHERE account_id=${s.accountId} AND user_id=${s.userId} FOR UPDATE`;
              yield* sql`SELECT id FROM accounts WHERE id=${s.accountId} FOR UPDATE`;
            }
            const c =
              (yield* sql`SELECT id,permission_mode,lease_until,parent_conversation_id FROM agent_conversations WHERE id=${id} AND account_id=${s.accountId} AND user_id=${s.userId} AND expires_at>now() FOR UPDATE`)[0];
            if (!c) return yield* json(404, { _tag: "NotFound" });
            if (input) {
              // Do not change a live turn's authority halfway through a tool call.
              const active =
                (yield* sql`WITH RECURSIVE children AS (SELECT id FROM agent_conversations WHERE id=${id} UNION ALL SELECT c.id FROM agent_conversations c JOIN children p ON c.parent_conversation_id=p.id)
          SELECT 1 FROM agent_conversations c WHERE c.id IN (SELECT id FROM children) AND (c.lease_until>now() OR EXISTS(SELECT 1 FROM agent_request_jobs j WHERE j.conversation_id=c.id AND j.status IN ('QUEUED','RUNNING'))) LIMIT 1`)[0];
              if (active) return yield* json(409, { _tag: "ConversationBusy" });
              if (input.mode !== c["permission_mode"]) {
                yield* sql`UPDATE agent_conversations SET permission_mode=${input.mode} WHERE id=${id}`;
                yield* sql`INSERT INTO agent_permission_changes(conversation_id,user_id,previous_mode,mode) VALUES(${id},${s.userId},${c["permission_mode"]},${input.mode})`;
              }
            }
            return yield* json(
              200,
              {
                mode: input?.mode ?? c["permission_mode"],
                effectiveMode: (yield* chatReadOnly(s.accountId, s.userId, id))
                  ? "READ_ONLY"
                  : "ASSISTED",
                note: "Read only permits research reads; Assisted can save drafts and propose work. Publishing, sending, and external changes always require the existing exact human approval.",
              },
              { "cache-control": "no-store" },
            );
          }),
        );
      }),
    ).pipe(
      Effect.catchAll((e) =>
        json(
          typeof e === "object" &&
            e !== null &&
            "_tag" in e &&
            e._tag === "NotAuthenticated"
            ? 401
            : 500,
          { _tag: "PermissionsUnavailable" },
        ),
      ),
    );
  return HttpRouter.empty.pipe(
    HttpRouter.get(
      "/api/agent/conversations/:conversation/permissions",
      route(false),
    ),
    HttpRouter.put(
      "/api/agent/conversations/:conversation/permissions",
      route(true),
    ),
  );
};
