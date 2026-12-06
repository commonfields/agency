import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto"
import { SqlClient } from "@effect/sql"
import { Config, Effect, Redacted, Schedule, Schema } from "effect"
import type { ToolContext } from "./agent-registry.js"

export const BrowserPayload = Schema.Record({
  key: Schema.String,
  value: Schema.Unknown,
})
export type BrowserPayload = typeof BrowserPayload.Type
export class BrowserQueueError extends Error {
  constructor(
    readonly code:
      | "NOT_CONFIGURED"
      | "INVALID_REQUEST"
      | "NOT_FOUND"
      | "CONFLICT"
      | "BUSY"
      | "UNAVAILABLE"
      | "INTERRUPTED"
      | "CANCELLED"
      | "EXPIRED",
  ) {
    super(code)
  }
}
const secret = Config.redacted("SESSION_SECRET").pipe(
  Config.validate({
    message: "browser secret must have at least 32 characters",
    validation: (value) => Redacted.value(value).length >= 32,
  }),
)
export const browserCipher = Effect.map(secret, (value) => {
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(Redacted.value(value)),
      Buffer.from("openrecord-browser-v1"),
      Buffer.from("private-commands"),
      32,
    ),
  )
  const encrypt = (value: unknown, binding: string) => {
    const bytes = Buffer.from(JSON.stringify(value))
    if (bytes.length > 2_000_000) throw new BrowserQueueError("INVALID_REQUEST")
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key, iv)
    cipher.setAAD(Buffer.from(binding))
    return Buffer.concat([
      iv,
      cipher.update(bytes),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString("base64")
  }
  const decrypt = (value: string, binding: string): unknown => {
    const data = Buffer.from(value, "base64")
    if (data.length < 28 || data.length > 2_000_028)
      throw new BrowserQueueError("UNAVAILABLE")
    const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12))
    decipher.setAAD(Buffer.from(binding))
    decipher.setAuthTag(data.subarray(-16))
    try {
      return JSON.parse(
        Buffer.concat([
          decipher.update(data.subarray(12, -16)),
          decipher.final(),
        ]).toString("utf8"),
      )
    } catch {
      throw new BrowserQueueError("UNAVAILABLE")
    }
  }
  return { encrypt, decrypt }
}).pipe(Effect.mapError(() => new BrowserQueueError("NOT_CONFIGURED")))
export const browserBinding = (
  scope: Pick<ToolContext, "accountId" | "userId" | "businessId">,
  id: string,
) => `browser:${scope.accountId}:${scope.userId}:${scope.businessId}:${id}`
export const browserHash = (payload: unknown) =>
  createHash("sha256").update(JSON.stringify(payload)).digest("hex")

/** Queued messages expire before starting; ids are stable across client retries.
 * The command body and replies never appear as plaintext in SQL or logs. */
export const enqueueBrowser = (
  scope: ToolContext,
  payload: BrowserPayload,
  id: string = randomUUID(),
) =>
  Effect.gen(function* () {
    if (
      Schema.decodeUnknownEither(Schema.UUID)(id)._tag === "Left" ||
      Buffer.byteLength(JSON.stringify(payload)) > 25_000
    )
      return yield* Effect.fail(new BrowserQueueError("INVALID_REQUEST"))
    const cipher = yield* browserCipher,
      sql = yield* SqlClient.SqlClient
    const hash = browserHash(payload),
      binding = browserBinding(scope, id)
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const owner =
          (yield* sql`SELECT u.account_id FROM account_users u JOIN businesses b ON b.account_id=u.account_id
   WHERE u.account_id=${scope.accountId} AND u.user_id=${scope.userId} AND b.id=${scope.businessId} AND b.archived_at IS NULL FOR UPDATE OF u`)[0]
        if (!owner)
          return yield* Effect.fail(new BrowserQueueError("NOT_FOUND"))
        const previous =
          (yield* sql`SELECT account_id,user_id,business_id,request_hash,false AS retired FROM browser_commands WHERE id=${id}
            UNION ALL SELECT account_id,user_id,business_id,request_hash,true AS retired FROM browser_command_receipts WHERE id=${id}`)[0]
        if (previous) {
          if (
            previous["account_id"] !== scope.accountId ||
            previous["user_id"] !== scope.userId ||
            previous["business_id"] !== scope.businessId
          )
            return yield* Effect.fail(new BrowserQueueError("NOT_FOUND"))
          if (previous["request_hash"] !== hash)
            return yield* Effect.fail(new BrowserQueueError("CONFLICT"))
          if (previous["retired"] === true)
            return yield* Effect.fail(new BrowserQueueError("EXPIRED"))
          return id
        }
        const count = Number(
          (yield* sql`SELECT count(*)::int AS n FROM browser_commands WHERE account_id=${scope.accountId} AND user_id=${scope.userId} AND status IN ('QUEUED','RUNNING')`)[0]?.[
            "n"
          ] ?? 0,
        )
        if (count >= 12)
          return yield* Effect.fail(new BrowserQueueError("BUSY"))
        const readOnly =
          payload["kind"] === "FRAME" ||
          payload["kind"] === "STATUS" ||
          (payload["kind"] === "TOOL" &&
            ["browser_status", "browser_snapshot", "browser_wait_for"].includes(
              String(payload["name"]),
            ))
        yield* sql`INSERT INTO browser_commands(id,account_id,user_id,business_id,request_hash,payload_ciphertext,replay_sensitive)
   VALUES(${id},${scope.accountId},${scope.userId},${scope.businessId},${hash},${cipher.encrypt(payload, binding)},${!readOnly})`
        return id
      }),
    )
  })
export const readBrowserResult = (scope: ToolContext, id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    // The broker can expire work even when the standalone host is offline.
    yield* sql`WITH expired AS (
      UPDATE browser_commands SET status='EXPIRED',finished_at=now()
      WHERE id=${id} AND account_id=${scope.accountId} AND user_id=${scope.userId} AND business_id=${scope.businessId}
        AND status='QUEUED' AND start_before<=now() RETURNING id
    ) UPDATE browser_actions SET status='EXPIRED',finished_at=now()
      WHERE id IN(SELECT id FROM expired) AND status='QUEUED'`
    const row =
      (yield* sql`SELECT status,result_ciphertext FROM browser_commands WHERE id=${id} AND account_id=${scope.accountId} AND user_id=${scope.userId} AND business_id=${scope.businessId}`)[0]
    if (!row) return yield* Effect.fail(new BrowserQueueError("NOT_FOUND"))
    const status = String(row["status"])
    if (status === "QUEUED" || status === "RUNNING")
      return { ready: false } satisfies { ready: false }
    if (status !== "DONE")
      return yield* Effect.fail(
        new BrowserQueueError(
          status === "INTERRUPTED"
            ? "INTERRUPTED"
            : status === "EXPIRED"
              ? "EXPIRED"
              : status === "CANCELLED"
                ? "CANCELLED"
                : "UNAVAILABLE",
        ),
      )
    const cipher = yield* browserCipher
    const result = yield* Effect.try(() =>
      Schema.decodeUnknownEither(BrowserPayload)(
        cipher.decrypt(
          String(row["result_ciphertext"]),
          browserBinding(scope, id),
        ),
      ),
    ).pipe(Effect.mapError(() => new BrowserQueueError("UNAVAILABLE")))
    if (result._tag === "Left")
      return yield* Effect.fail(new BrowserQueueError("UNAVAILABLE"))
    return { ready: true, value: result.right } satisfies {
      ready: true
      value: BrowserPayload
    }
  })
export const awaitBrowserResult = (scope: ToolContext, id: string) =>
  Effect.gen(function* () {
    const started = Date.now()
    for (;;) {
      const result = yield* readBrowserResult(scope, id)
      if (result.ready) return result.value
      if (Date.now() - started > 50_000)
        return yield* Effect.fail(new BrowserQueueError("UNAVAILABLE"))
      yield* Effect.sleep("100 millis")
    }
  }).pipe(
    Effect.onInterrupt(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`UPDATE browser_commands SET status='CANCELLED',finished_at=now() WHERE id=${id} AND account_id=${scope.accountId} AND user_id=${scope.userId} AND status='QUEUED'`
      }).pipe(Effect.ignore),
    ),
  )
export const browserCommand = (
  scope: ToolContext,
  payload: BrowserPayload,
  id?: string,
) =>
  Effect.flatMap(enqueueBrowser(scope, payload, id), (command) =>
    awaitBrowserResult(scope, command).pipe(
      Effect.ensuring(
        payload["kind"] === "FRAME"
          ? Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient
              yield* sql`DELETE FROM browser_commands WHERE id=${command} AND account_id=${scope.accountId} AND user_id=${scope.userId} AND status NOT IN ('QUEUED','RUNNING')`
            }).pipe(Effect.ignore)
          : Effect.void,
      ),
    ),
  )

export type BrowserExecutor = (
  scope: ToolContext,
  payload: BrowserPayload,
  commandId: string,
) => Effect.Effect<BrowserPayload, unknown, SqlClient.SqlClient>
/** Only one standalone process owns browsers. A new host interrupts abandoned work;
 * it never runs a command that had already started on a previous host. */
export const browserHostTick = (hostId: string, execute: BrowserExecutor) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const pending =
      (yield* sql`SELECT 1 FROM browser_commands WHERE status='QUEUED' OR (status='RUNNING' AND (host_id<>${hostId} OR created_at<now()-interval '60 seconds')) LIMIT 1`)[0]
    if (!pending) return false
    const lease =
      (yield* sql`INSERT INTO browser_host(id,owner,lease_until) VALUES(1,${hostId},now()+interval '15 seconds')
  ON CONFLICT(id) DO UPDATE SET owner=EXCLUDED.owner,lease_until=EXCLUDED.lease_until
  WHERE browser_host.lease_until<now() OR browser_host.owner=EXCLUDED.owner RETURNING owner`)[0]
    if (!lease) return false
    yield* sql`UPDATE browser_commands SET status='INTERRUPTED',finished_at=now() WHERE status='RUNNING' AND (host_id<>${hostId} OR created_at<now()-interval '60 seconds')`
    yield* sql`UPDATE browser_commands SET status='EXPIRED',finished_at=now() WHERE status='QUEUED' AND start_before<=now()`
    yield* sql`UPDATE browser_actions SET status='UNKNOWN',finished_at=now() WHERE status IN ('QUEUED','RUNNING') AND id IN
  (SELECT id FROM browser_commands WHERE status IN ('INTERRUPTED','FAILED','CANCELLED','EXPIRED'))`
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`INSERT INTO browser_command_receipts(id,account_id,user_id,business_id,request_hash)
        SELECT id,account_id,user_id,business_id,request_hash FROM browser_commands
        WHERE replay_sensitive AND finished_at<now()-interval '5 minutes' AND status NOT IN ('QUEUED','RUNNING') ON CONFLICT DO NOTHING`
        yield* sql`DELETE FROM browser_commands WHERE finished_at<now()-interval '5 minutes' AND status NOT IN ('QUEUED','RUNNING')`
        yield* sql`DELETE FROM agent_browser_recordings WHERE expires_at<=now()`
      }),
    )
    const command = yield* sql.withTransaction(
      Effect.gen(function* () {
        const row =
          (yield* sql`SELECT id,account_id,user_id,business_id,payload_ciphertext FROM browser_commands
   WHERE status='QUEUED' AND start_before>now() ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1`)[0]
        if (!row) return null
        yield* sql`UPDATE browser_commands SET status='RUNNING',host_id=${hostId} WHERE id=${row["id"]}`
        return row
      }),
    )
    if (!command) return true
    const scope = {
      accountId: String(command["account_id"]),
      userId: String(command["user_id"]),
      businessId: String(command["business_id"]),
    }
    const id = String(command["id"]),
      cipher = yield* browserCipher,
      binding = browserBinding(scope, id)
    const result = yield* Effect.gen(function* () {
      const valid =
        (yield* sql`SELECT 1 FROM account_users u JOIN businesses b ON b.account_id=u.account_id WHERE u.account_id=${scope.accountId} AND u.user_id=${scope.userId} AND b.id=${scope.businessId} AND b.archived_at IS NULL`)[0]
      if (!valid) return yield* Effect.fail(new BrowserQueueError("NOT_FOUND"))
      const payload = yield* Effect.try(() =>
        Schema.decodeUnknownSync(BrowserPayload)(
          cipher.decrypt(String(command["payload_ciphertext"]), binding),
        ),
      )
      return yield* execute(scope, payload, id)
    }).pipe(Effect.timeout("35 seconds"), Effect.either)
    const encoded =
      result._tag === "Right"
        ? yield* Effect.try(() => cipher.encrypt(result.right, binding)).pipe(
            Effect.orElseSucceed(() => null),
          )
        : null
    yield* sql`UPDATE browser_commands SET status=${encoded !== null ? "DONE" : "FAILED"},result_ciphertext=${encoded},finished_at=now()
  WHERE id=${id} AND host_id=${hostId} AND status='RUNNING' AND EXISTS(SELECT 1 FROM browser_host WHERE owner=${hostId} AND lease_until>now())`
    if (encoded === null)
      yield* sql`UPDATE browser_actions SET status='UNKNOWN',finished_at=now() WHERE id=${id} AND status IN ('QUEUED','RUNNING')`
    return true
  })
/** Heartbeats run separately from commands, including slow page navigations. */
export const browserHostService = (
  execute: BrowserExecutor,
  onLost: () => Promise<void>,
) =>
  Effect.gen(function* () {
    const hostId = randomUUID(),
      sql = yield* SqlClient.SqlClient
    yield* Effect.addFinalizer(() =>
      Effect.promise(onLost).pipe(
        Effect.andThen(
          sql`UPDATE browser_host SET lease_until=now()-interval '1 second' WHERE owner=${hostId}`.pipe(
            Effect.ignore,
          ),
        ),
      ),
    )
    const pulse = Effect.gen(function* () {
      const rows =
        yield* sql`UPDATE browser_host SET lease_until=now()+interval '15 seconds' WHERE owner=${hostId} AND lease_until>now() RETURNING owner`
      if (!rows.length) yield* Effect.promise(onLost)
    }).pipe(
      Effect.catchAll(() => Effect.promise(onLost)),
      Effect.repeat(Schedule.spaced("2 seconds")),
    )
    yield* Effect.forkScoped(pulse)
    for (;;) {
      const worked = yield* browserHostTick(hostId, execute).pipe(
        Effect.catchAll(() =>
          Effect.gen(function* () {
            yield* Effect.logWarning("Browser service unavailable")
            yield* Effect.sleep("5 seconds")
            return false
          }),
        ),
      )
      yield* Effect.sleep(worked ? "20 millis" : "250 millis")
    }
  })
