import { HarnessSelection } from "@openrecord/contracts";
import { randomUUID } from "node:crypto";
import { HttpRouter } from "@effect/platform";
import { SqlClient } from "@effect/sql";
import { DateTime, Effect, Schedule, Schema } from "effect";
import {
  decode,
  json,
  operatorSessionFor,
  readJson,
  Text,
  type WithSession,
} from "./record-routes.js";
import {
  enqueueAgentRequest,
  ACCOUNT_REQUEST_CAP,
} from "./agent-request-queue.js";

const Zone = Text(100).pipe(
  Schema.filter((s) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: s });
      return true;
    } catch {
      return false;
    }
  }),
);
export const TaskSchedule = Schema.Union(
  Schema.Struct({
    kind: Schema.Literal("interval"),
    minutes: Schema.Int.pipe(Schema.between(60, 525600)),
  }),
  Schema.Struct({
    kind: Schema.Literal("daily"),
    time: Schema.String.pipe(Schema.pattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
    timeZone: Zone,
    weekdays: Schema.Array(Schema.Int.pipe(Schema.between(0, 6))).pipe(
      Schema.minItems(1),
      Schema.maxItems(7),
    ),
  }),
);
export const TaskInput = Schema.Struct({
  id: Schema.UUID,
  title: Text(100),
  prompt: Text(4000),
  schedule: TaskSchedule,
  mode: Schema.optional(Schema.Literal("READ_ONLY", "ASSISTED")),
  runs: Schema.Int.pipe(Schema.between(1, 10000)),
  selection: Schema.optional(HarnessSelection),
});
/** Fresh wall-clock resolution each day avoids repeated fall-back hours. */
export function nextTaskRun(
  schedule: typeof TaskSchedule.Type,
  after: Date,
): Date {
  if (schedule.kind === "interval")
    return new Date(after.getTime() + schedule.minutes * 60000);
  const [hours, minutes] = schedule.time.split(":").map(Number);
  const local = DateTime.unsafeMakeZoned(after, {
    timeZone: schedule.timeZone,
  });
  for (let day = 0; day <= 7; day++) {
    const date = DateTime.toParts(DateTime.add(local, { days: day }));
    const slot = DateTime.unsafeMakeZoned(
      {
        year: date.year,
        month: date.month,
        day: date.day,
        hours: hours!,
        minutes: minutes!,
        seconds: 0,
        millis: 0,
      },
      { timeZone: schedule.timeZone, adjustForTimeZone: true },
    );
    const parts = DateTime.toParts(slot);
    const epoch = DateTime.toEpochMillis(slot);
    // Skip nonexistent spring-forward wall times rather than moving them silently.
    if (
      parts.hours === hours &&
      parts.minutes === minutes &&
      schedule.weekdays.includes(parts.weekDay) &&
      epoch > after.getTime()
    )
      return new Date(epoch);
  }
  throw new Error("No next schedule slot");
}

/** Atomic dispatch. Late/missed slots are recorded once, never burst-replayed. */
export const dispatchScheduledTasks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const candidates =
    yield* sql`SELECT id FROM agent_schedules WHERE enabled AND remaining_runs>0 AND next_run_at<=now() ORDER BY next_run_at LIMIT 25`;
  for (const candidate of candidates)
    yield* sql.withTransaction(
      Effect.gen(function* () {
        // Same lock order as enqueue: member, account, then task. Every replica uses it.
        const owner =
          (yield* sql`SELECT account_id,user_id FROM agent_schedules WHERE id=${candidate["id"]}`)[0];
        if (!owner) return;
        yield* sql`SELECT account_id FROM account_users WHERE account_id=${owner["account_id"]} AND user_id=${owner["user_id"]} FOR UPDATE`;
        yield* sql`SELECT id FROM accounts WHERE id=${owner["account_id"]} FOR UPDATE`;
        const row =
          (yield* sql`SELECT s.*,now() AS clock FROM agent_schedules s WHERE s.id=${candidate["id"]} AND enabled AND remaining_runs>0 AND next_run_at<=now() FOR UPDATE SKIP LOCKED`)[0];
        if (!row) return;
        const accountId = String(row["account_id"]),
          userId = String(row["user_id"]),
          businessId = String(row["business_id"]);
        const authorized =
          (yield* sql`SELECT 1 FROM account_users u JOIN businesses b ON b.account_id=u.account_id WHERE u.account_id=${accountId} AND u.user_id=${userId} AND b.id=${businessId} AND b.archived_at IS NULL`)[0];
        const schedule = decode(TaskSchedule, row["schedule"]);
        if (!authorized || !schedule) {
          yield* sql`UPDATE agent_schedules SET enabled=false,updated_at=now() WHERE id=${row["id"]}`;
          yield* sql`INSERT INTO agent_schedule_runs(schedule_id,due_at,status,reason) VALUES(${row["id"]},${row["next_run_at"]},'PAUSED','OWNER_OR_BUSINESS_UNAVAILABLE') ON CONFLICT DO NOTHING`;
          return;
        }
        const now = new Date(String(row["clock"])),
          due = new Date(String(row["next_run_at"]));
        const active =
          (yield* sql`SELECT 1 FROM agent_schedule_runs r JOIN agent_request_jobs j ON j.conversation_id=r.conversation_id WHERE r.schedule_id=${row["id"]} AND j.status IN ('QUEUED','RUNNING') LIMIT 1`)[0];
        const failed =
          !active &&
          (yield* sql`SELECT 1 FROM agent_schedule_runs r JOIN LATERAL
      (SELECT status,finished_at FROM agent_request_jobs j WHERE j.conversation_id=r.conversation_id ORDER BY j.created_at DESC LIMIT 1) j ON true
      WHERE r.schedule_id=${row["id"]} AND j.status IN ('FAILED','CANCELLED','INTERRUPTED') AND j.finished_at>${row["updated_at"]} LIMIT 1`)[0];
        if (failed) {
          yield* sql`UPDATE agent_schedules SET enabled=false,updated_at=now() WHERE id=${row["id"]}`;
          yield* sql`INSERT INTO agent_schedule_runs(schedule_id,due_at,status,reason) VALUES(${row["id"]},${row["next_run_at"]},'PAUSED','PREVIOUS_RUN_STOPPED') ON CONFLICT DO NOTHING`;
          return;
        }
        const count = Number(
          (yield* sql`SELECT count(*)::int AS n FROM agent_request_jobs WHERE account_id=${accountId} AND status IN ('QUEUED','RUNNING')`)[0]?.[
            "n"
          ] ?? 0,
        );
        const reason =
          now.getTime() - due.getTime() > 600000
            ? "MISSED"
            : active
              ? "PREVIOUS_RUN_ACTIVE"
              : count >= ACCOUNT_REQUEST_CAP
                ? "ACCOUNT_BUSY"
                : null;
        let requestId: string | null = null,
          conversationId: string | null = null;
        if (!reason) {
          conversationId = randomUUID();
          requestId = randomUUID();
          // Do not change the person's active chat when unattended work starts.
          yield* sql`INSERT INTO agent_conversations(id,account_id,user_id,business_id,permission_mode,archived_at,last_reply) VALUES(${conversationId},${accountId},${userId},${businessId},${row["permission_mode"]},now(),${JSON.stringify({ title: String(row["title"]) })}::jsonb)`;
          yield* enqueueAgentRequest(
            { accountId, userId, businessId },
            {
              message: String(row["prompt"]),
              requestId,
              conversationId,
              revision: 0,
              ...(row["selection"] ? { selection: row["selection"] } : {}),
            },
          );
        }
        yield* sql`INSERT INTO agent_schedule_runs(schedule_id,due_at,status,reason,request_id,conversation_id) VALUES(${row["id"]},${row["next_run_at"]},${reason ? "SKIPPED" : "QUEUED"},${reason},${requestId},${conversationId})`;
        const remaining = Number(row["remaining_runs"]) - (reason ? 0 : 1);
        yield* sql`UPDATE agent_schedules SET next_run_at=${nextTaskRun(schedule, now).toISOString()},remaining_runs=${remaining},enabled=${remaining > 0},updated_at=now() WHERE id=${row["id"]}`;
      }),
    );
});
export const scheduledTaskWorker = dispatchScheduledTasks.pipe(
  Effect.catchAllCause(() =>
    Effect.logWarning("Scheduled task dispatch unavailable"),
  ),
  Effect.repeat(Schedule.spaced("15 seconds")),
);

export const agentSchedulesApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession);
  const scoped = <E, R>(
    run: (
      s: { accountId: string; userId: string },
      business: string,
    ) => Effect.Effect<
      import("@effect/platform").HttpServerResponse.HttpServerResponse,
      E,
      R
    >,
  ) =>
    operator((s) =>
      Effect.gen(function* () {
        const { params } = yield* HttpRouter.RouteContext;
        const business = decode(Schema.UUID, params["id"]);
        if (!business) return yield* json(422, { _tag: "InvalidRequest" });
        const sql = yield* SqlClient.SqlClient;
        if (
          !(yield* sql`SELECT 1 FROM businesses WHERE id=${business} AND account_id=${s.accountId}`)[0]
        )
          return yield* json(404, { _tag: "NotFound" });
        return yield* run(s, business);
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
          { _tag: "TaskUnavailable" },
        ),
      ),
    );
  const base = "/api/businesses/:id/agent/schedules";
  return HttpRouter.empty.pipe(
    HttpRouter.get(
      base,
      scoped((s, b) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const tasks =
            yield* sql`SELECT s.id,s.title,s.prompt,s.schedule,s.permission_mode AS mode,s.enabled,s.remaining_runs AS "remainingRuns",s.next_run_at AS "nextRunAt",
        (SELECT jsonb_agg(r) FROM (SELECT r.id,r.due_at,r.status,r.reason,r.conversation_id,j.status AS request_status FROM agent_schedule_runs r LEFT JOIN agent_request_jobs j ON j.request_id=r.request_id WHERE r.schedule_id=s.id ORDER BY r.due_at DESC LIMIT 5) r) AS runs
        FROM agent_schedules s WHERE account_id=${s.accountId} AND user_id=${s.userId} AND business_id=${b} AND deleted_at IS NULL ORDER BY s.created_at DESC LIMIT 100`;
          return yield* json(200, { tasks }, { "cache-control": "no-store" });
        }),
      ),
    ),
    HttpRouter.post(
      base,
      scoped((s, b) =>
        Effect.gen(function* () {
          const input = decode(TaskInput, yield* readJson);
          if (!input) return yield* json(422, { _tag: "InvalidTask" });
          const sql = yield* SqlClient.SqlClient;
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`SELECT account_id FROM account_users WHERE account_id=${s.accountId} AND user_id=${s.userId} FOR UPDATE`;
              const existing =
                (yield* sql`SELECT * FROM agent_schedules WHERE id=${input.id}`)[0];
              if (existing) {
                if (
                  existing["account_id"] !== s.accountId ||
                  existing["user_id"] !== s.userId ||
                  existing["business_id"] !== b
                )
                  return yield* json(404, { _tag: "NotFound" });
                if (existing["deleted_at"])
                  return yield* json(410, { _tag: "TaskRemoved" });
                const previousSelection = decode(
                  HarnessSelection,
                  existing["selection"],
                );
                const same =
                  existing["title"] === input.title &&
                  existing["prompt"] === input.prompt &&
                  JSON.stringify(decode(TaskSchedule, existing["schedule"])) ===
                    JSON.stringify(input.schedule) &&
                  Number(existing["approved_runs"]) === input.runs &&
                  previousSelection?.instanceId ===
                    input.selection?.instanceId &&
                  previousSelection?.model === input.selection?.model &&
                  previousSelection?.reasoningEffort ===
                    input.selection?.reasoningEffort &&
                  existing["permission_mode"] === (input.mode ?? "READ_ONLY");
                return yield* json(same ? 200 : 409, { id: input.id });
              }
              const n = Number(
                (yield* sql`SELECT count(*)::int AS n FROM agent_schedules WHERE account_id=${s.accountId} AND user_id=${s.userId} AND deleted_at IS NULL`)[0]?.[
                  "n"
                ] ?? 0,
              );
              if (n >= 100) return yield* json(409, { _tag: "TaskLimit" });
              yield* sql`INSERT INTO agent_schedules(id,account_id,user_id,business_id,title,prompt,schedule,permission_mode,remaining_runs,approved_runs,selection,next_run_at) VALUES(${input.id},${s.accountId},${s.userId},${b},${input.title},${input.prompt},${JSON.stringify(input.schedule)}::jsonb,${input.mode ?? "READ_ONLY"},${input.runs},${input.runs},${input.selection ? JSON.stringify(input.selection) : null}::jsonb,${nextTaskRun(input.schedule, new Date()).toISOString()})`;
              return yield* json(201, { id: input.id });
            }),
          );
        }),
      ),
    ),
    HttpRouter.patch(
      `${base}/:task`,
      scoped((s, b) =>
        Effect.gen(function* () {
          const { params } = yield* HttpRouter.RouteContext;
          const id = decode(Schema.UUID, params["task"]),
            body = decode(
              Schema.Struct({ enabled: Schema.Boolean }),
              yield* readJson,
            );
          if (!id || !body) return yield* json(422, { _tag: "InvalidRequest" });
          const sql = yield* SqlClient.SqlClient;
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              const task =
                (yield* sql`SELECT * FROM agent_schedules WHERE id=${id} AND account_id=${s.accountId} AND user_id=${s.userId} AND business_id=${b} AND deleted_at IS NULL FOR UPDATE`)[0];
              if (!task) return yield* json(404, { _tag: "NotFound" });
              if (body.enabled && Number(task["remaining_runs"]) === 0)
                return yield* json(409, { _tag: "RunsExhausted" });
              const schedule = decode(TaskSchedule, task["schedule"]);
              if (!schedule)
                return yield* json(409, { _tag: "InvalidStoredSchedule" });
              yield* sql`UPDATE agent_schedules SET enabled=${body.enabled}, next_run_at=${body.enabled && !task["enabled"] ? nextTaskRun(schedule, new Date()).toISOString() : task["next_run_at"]},updated_at=now() WHERE id=${id}`;
              return yield* json(200, { id, enabled: body.enabled });
            }),
          );
        }),
      ),
    ),
    HttpRouter.del(
      `${base}/:task`,
      scoped((s, b) =>
        Effect.gen(function* () {
          const { params } = yield* HttpRouter.RouteContext;
          const id = decode(Schema.UUID, params["task"]);
          if (!id) return yield* json(422, { _tag: "InvalidRequest" });
          const sql = yield* SqlClient.SqlClient;
          const removed =
            yield* sql`UPDATE agent_schedules SET enabled=false,deleted_at=now(),updated_at=now() WHERE id=${id} AND account_id=${s.accountId} AND user_id=${s.userId} AND business_id=${b} AND deleted_at IS NULL RETURNING id`;
          return yield* json(removed.length ? 200 : 404, {
            removed: removed.length > 0,
          });
        }),
      ),
    ),
  );
};
