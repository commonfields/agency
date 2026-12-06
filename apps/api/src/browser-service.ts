import { SqlClient } from "@effect/sql"
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "@effect/platform"
import { Effect, Schema } from "effect"
import { AgentMediaRef } from "@openrecord/contracts"
import {
  BrowserName,
  BrowserPrepared,
  browserDeclarations,
  BROWSER_READS,
  PublicCommand,
} from "./browser-protocol.js"
import {
  BrowserPayload,
  BrowserQueueError,
  browserBinding,
  browserCipher,
  browserCommand,
  enqueueBrowser,
} from "./browser-queue.js"
import {
  decode,
  json,
  operatorSessionFor,
  readJson,
  type WithSession,
} from "./record-routes.js"
import type { AgentToolResult } from "./agent-tools.js"
import type { ToolContext } from "./agent-registry.js"

const Tab = Schema.String.pipe(Schema.pattern(/^[0-9a-f]{8}$/))
const ToolAnswer = Schema.Struct({
  summary: Schema.String,
  citations: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      id: Schema.String,
      text: Schema.String,
    }),
  ),
  data: Schema.Unknown,
  media: Schema.optional(Schema.Array(AgentMediaRef)),
})

export const pendingBrowserActions = (scope: ToolContext) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient,
      cipher = yield* browserCipher
    yield* sql`UPDATE browser_actions SET status='EXPIRED' WHERE account_id=${scope.accountId} AND user_id=${scope.userId} AND status='PENDING' AND expires_at<=now()`
    const rows =
      yield* sql`SELECT id,request_hash,status,payload_ciphertext,expires_at FROM browser_actions WHERE account_id=${scope.accountId} AND user_id=${scope.userId} AND business_id=${scope.businessId} ORDER BY created_at DESC LIMIT 20`
    return yield* Effect.forEach(rows, (row) =>
      Effect.gen(function* () {
        const action = yield* Effect.try(() =>
          Schema.decodeUnknownSync(BrowserPrepared)(
            cipher.decrypt(
              String(row["payload_ciphertext"]),
              browserBinding(scope, String(row["id"])),
            ),
          ),
        ).pipe(Effect.option)
        return {
          id: String(row["id"]),
          hash: String(row["request_hash"]),
          status: String(row["status"]),
          expiresAt: new Date(String(row["expires_at"])).toISOString(),
          ...(action._tag === "Some"
            ? {
                name: action.value.name,
                input: action.value.input,
                tabId: action.value.binding.tabId,
                url: action.value.binding.url,
              }
            : {}),
          available: action._tag === "Some",
        }
      }),
    )
  })
/** Model workers never own Chromium or receive an approval capability. */
export const dispatchBrowser = (
  scope: ToolContext,
  name: string,
  raw: unknown,
) =>
  Effect.gen(function* () {
    const parsed = yield* Schema.decodeUnknown(BrowserName)(name)
    const input = yield* Schema.decodeUnknown(BrowserPayload)(raw)
    const response = yield* browserCommand(scope, {
      kind: "TOOL",
      name: parsed,
      input,
    })
    return yield* Schema.decodeUnknown(ToolAnswer)(response["tool"])
  }).pipe(
    Effect.catchAll(() =>
      Effect.succeed({
        summary: "The browser is unavailable; no action has been confirmed",
        citations: [],
        data: {
          status: "UNKNOWN",
          recovery:
            "Open Agent browser to check the current page. Do not repeat a pending or uncertain action; review it with the owner.",
        },
      } satisfies AgentToolResult),
    ),
  )
export { browserDeclarations, BROWSER_READS }

export const decideBrowserAction = (
  scope: ToolContext,
  id: string,
  hash: string,
  approve: boolean,
) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const member =
          (yield* sql`SELECT account_id FROM account_users WHERE account_id=${scope.accountId} AND user_id=${scope.userId} FOR UPDATE`)[0]
        if (!member)
          return yield* Effect.fail(new BrowserQueueError("NOT_FOUND"))
        const row =
          (yield* sql`SELECT status,request_hash,expires_at FROM browser_actions WHERE id=${id} AND account_id=${scope.accountId} AND user_id=${scope.userId} AND business_id=${scope.businessId} FOR UPDATE`)[0]
        if (!row) return yield* Effect.fail(new BrowserQueueError("NOT_FOUND"))
        if (row["request_hash"] !== hash)
          return yield* Effect.fail(new BrowserQueueError("CONFLICT"))
        if (row["status"] !== "PENDING")
          return { status: String(row["status"]) }
        if (new Date(String(row["expires_at"])).getTime() <= Date.now()) {
          yield* sql`UPDATE browser_actions SET status='EXPIRED' WHERE id=${id}`
          return { status: "EXPIRED" }
        }
        yield* sql`UPDATE browser_actions SET status=${approve ? "QUEUED" : "DISMISSED"},decided_at=now() WHERE id=${id}`
        if (approve)
          yield* enqueueBrowser(
            scope,
            { kind: "APPROVE", actionId: id, hash },
            id,
          )
        return { status: approve ? "QUEUED" : "DISMISSED" }
      }),
    )
  })
const Status = Schema.Struct({
  sessionId: Schema.NullOr(Schema.UUID),
  current: Schema.NullOr(Tab),
  tabs: Schema.Array(Schema.Struct({ tabId: Tab })),
})
export const browserServiceApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  const scoped = <E, R>(
    run: (
      scope: ToolContext,
    ) => Effect.Effect<
      import("@effect/platform").HttpServerResponse.HttpServerResponse,
      E,
      R
    >,
  ) =>
    operator((session) =>
      Effect.gen(function* () {
        const { params } = yield* HttpRouter.RouteContext,
          businessId = decode(Schema.UUID, params["id"])
        if (!businessId) return yield* json(422, { _tag: "InvalidRequest" })
        const sql = yield* SqlClient.SqlClient
        if (
          !(yield* sql`SELECT 1 FROM businesses WHERE id=${businessId} AND account_id=${session.accountId} AND archived_at IS NULL`)[0]
        )
          return yield* json(404, { _tag: "BusinessNotFound" })
        return yield* run({ ...session, businessId })
      }),
    ).pipe(
      Effect.catchAll((error) => {
        const auth =
          typeof error === "object" &&
          error !== null &&
          "_tag" in error &&
          error._tag === "NotAuthenticated"
        const status = auth
          ? 401
          : error instanceof BrowserQueueError
            ? error.code === "NOT_FOUND"
              ? 404
              : ["BUSY", "CONFLICT"].includes(error.code)
                ? 409
                : 503
            : 503
        return json(
          status,
          { _tag: auth ? "NotAuthenticated" : "BrowserUnavailable" },
          { "cache-control": "no-store" },
        )
      }),
    )
  return HttpRouter.empty.pipe(
    HttpRouter.get(
      "/api/businesses/:id/browser",
      scoped((scope) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest,
            query = new URL(request.url, "http://localhost").searchParams
          const state = yield* browserCommand(scope, { kind: "STATUS" })
          const publicState = yield* Schema.decodeUnknown(BrowserPayload)(
            state["state"],
          )
          const parsed = yield* Schema.decodeUnknown(Status)(publicState)
          const chosen =
            query.get("tab") ?? parsed.current ?? parsed.tabs[0]?.tabId
          let image: BrowserPayload | undefined
          if (
            parsed.sessionId &&
            chosen &&
            parsed.tabs.some((tab) => tab.tabId === chosen) &&
            query.get("image") === "1"
          )
            image = yield* browserCommand(scope, {
              kind: "FRAME",
              sessionId: parsed.sessionId,
              tabId: chosen,
            }).pipe(Effect.orElseSucceed(() => undefined))
          return yield* json(
            200,
            {
              ...publicState,
              actions: yield* pendingBrowserActions(scope),
              recordings: yield* browserRecordings(scope),
              ...(image ?? {}),
            },
            { "cache-control": "no-store" },
          )
        }),
      ),
    ),
    HttpRouter.get(
      "/api/businesses/:id/browser/recordings/:recording",
      scoped((scope) =>
        Effect.gen(function* () {
          const { params } = yield* HttpRouter.RouteContext,
            id = decode(Schema.UUID, params["recording"])
          if (!id) return yield* json(422, { _tag: "InvalidRequest" })
          const sql = yield* SqlClient.SqlClient
          const row =
            (yield* sql`SELECT bytes FROM agent_browser_recordings WHERE id=${id} AND account_id=${scope.accountId} AND user_id=${scope.userId} AND business_id=${scope.businessId} AND expires_at>now()`)[0]
          if (!row) return yield* json(404, { _tag: "RecordingNotFound" })
          const bytes = yield* Schema.decodeUnknown(Schema.Uint8ArrayFromSelf)(
            row["bytes"],
          )
          return HttpServerResponse.uint8Array(bytes, {
            contentType: "video/webm",
            headers: {
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
              "content-disposition":
                "attachment; filename=OpenRecord-browser.webm",
            },
          })
        }),
      ),
    ),
    HttpRouter.post(
      "/api/businesses/:id/browser/commands",
      scoped((scope) =>
        Effect.gen(function* () {
          const body = decode(
            Schema.Struct({ id: Schema.UUID, command: PublicCommand }),
            yield* readJson,
          )
          if (!body) return yield* json(422, { _tag: "InvalidRequest" })
          const command = body.command
          if (command.kind === "REMOVE_RECORDING") {
            const sql = yield* SqlClient.SqlClient
            yield* sql`DELETE FROM agent_browser_recordings WHERE id=${command.recordingId} AND account_id=${scope.accountId} AND user_id=${scope.userId} AND business_id=${scope.businessId}`
            return yield* json(
              200,
              { removed: true },
              { "cache-control": "no-store" },
            )
          }
          if (command.kind === "APPROVE" || command.kind === "DISMISS")
            return yield* json(
              200,
              yield* decideBrowserAction(
                scope,
                command.actionId,
                command.hash,
                command.kind === "APPROVE",
              ),
              { "cache-control": "no-store" },
            )
          return yield* json(
            200,
            yield* browserCommand(scope, command, body.id),
            { "cache-control": "no-store" },
          )
        }),
      ),
    ),
  )
}

const browserRecordings = (scope: ToolContext) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows =
      yield* sql`SELECT id,duration_ms,size_bytes,created_at FROM agent_browser_recordings WHERE account_id=${scope.accountId} AND user_id=${scope.userId} AND business_id=${scope.businessId} AND expires_at>now() ORDER BY created_at DESC LIMIT 10`
    return rows.map((row) => ({
      id: String(row["id"]),
      durationMs: Number(row["duration_ms"]),
      sizeBytes: Number(row["size_bytes"]),
      createdAt: new Date(String(row["created_at"])).toISOString(),
    }))
  })
