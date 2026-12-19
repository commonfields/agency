import { HttpIncomingMessage, HttpRouter, HttpServerRequest } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { Effect, Option, Schema } from "effect"
import { authorizeWorkflow, commandWorkflow, commandWorkflowRun, createWorkflow, triggerWorkflowHook, WorkflowRefused } from "./agent-workflows.js"
import { WorkflowCommand, WorkflowDefinition, WorkflowRunCommand, type WorkflowScope } from "./workflow-contracts.js"
import { decode, json, operatorSessionFor, readJson, type WithSession } from "./record-routes.js"

const answerError = (error: unknown) => json(error instanceof WorkflowRefused
  ? error.code === "PAYLOAD_TOO_LARGE" ? 413 : error.code === "NOT_FOUND" ? 404 : error.code === "BUSY" || error.code === "LIMIT" ? 429 : 409
  : typeof error === "object" && error !== null && "_tag" in error && error._tag === "NotAuthenticated" ? 401 : 503,
{ _tag: error instanceof WorkflowRefused ? "WorkflowRefused" : "WorkflowUnavailable", ...(error instanceof WorkflowRefused ? { code: error.code } : {}) }, { "cache-control": "no-store" })

export const workflowsApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  const scoped = <E, R>(run: (s: WorkflowScope, params: Readonly<Record<string, string | undefined>>) => Effect.Effect<import("@effect/platform").HttpServerResponse.HttpServerResponse, E, R>) =>
    operator(session => Effect.gen(function* () {
      const { params } = yield* HttpRouter.RouteContext
      const businessId = decode(Schema.UUID, params["id"])
      if (!businessId) return yield* json(422, { _tag: "InvalidRequest" })
      const scope = { accountId: session.accountId, userId: session.userId, businessId }
      yield* authorizeWorkflow(scope)
      return yield* run(scope, params)
    })).pipe(Effect.catchAll(answerError))
  const base = "/api/businesses/:id/workflows"
  return HttpRouter.empty.pipe(
    HttpRouter.get(base, scoped(s => Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const workflows = yield* sql`SELECT id,definition->>'title' AS title,definition->'trigger'->>'kind' AS trigger,
        definition->>'mode' AS mode,jsonb_array_length(definition->'steps') AS steps,enabled,remaining_runs AS "remainingRuns",next_run_at AS "nextRunAt"
        FROM agent_workflows WHERE account_id=${s.accountId} AND user_id=${s.userId} AND business_id=${s.businessId} AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 25`
      const runs = yield* sql`SELECT r.id,r.workflow_id AS "workflowId",w.definition->>'title' AS title,r.status,r.version,r.position,r.reason,r.created_at AS "createdAt",
        jsonb_array_length(w.definition->'steps') AS "stepCount",w.definition->'steps'->r.position AS step,
        (SELECT conversation_id FROM agent_workflow_steps WHERE run_id=r.id AND conversation_id IS NOT NULL ORDER BY position DESC LIMIT 1) AS "conversationId",
        (SELECT output_text FROM agent_workflow_steps WHERE run_id=r.id AND output_text IS NOT NULL ORDER BY position DESC LIMIT 1) AS "lastOutput"
        FROM agent_workflow_runs r JOIN agent_workflows w ON w.id=r.workflow_id
        WHERE w.account_id=${s.accountId} AND w.user_id=${s.userId} AND w.business_id=${s.businessId}
        ORDER BY r.created_at DESC,r.id DESC LIMIT 20`
      return yield* json(200, { workflows, runs }, { "cache-control": "no-store" })
    }))),
    HttpRouter.get(`${base}/runs/:run`, scoped((s, p) => Effect.gen(function* () {
      const id = decode(Schema.UUID, p["run"])
      if (!id) return yield* json(422, { _tag: "InvalidRequest" })
      const sql = yield* SqlClient.SqlClient
      const run = (yield* sql`SELECT r.*,w.definition FROM agent_workflow_runs r JOIN agent_workflows w ON w.id=r.workflow_id
        WHERE r.id=${id} AND w.account_id=${s.accountId} AND w.user_id=${s.userId} AND w.business_id=${s.businessId}`)[0]
      if (!run) return yield* json(404, { _tag: "NotFound" })
      const steps = yield* sql`SELECT position,status,request_id,conversation_id,output_text,decided_by,decided_at FROM agent_workflow_steps WHERE run_id=${id} ORDER BY position`
      const events = yield* sql`SELECT kind,actor_id,created_at FROM agent_workflow_events WHERE run_id=${id} ORDER BY id LIMIT 100`
      return yield* json(200, { run, steps, events }, { "cache-control": "no-store" })
    }))),
    HttpRouter.post(base, scoped(s => Effect.gen(function* () {
      const input = decode(WorkflowDefinition, yield* readJson)
      if (!input) return yield* json(422, { _tag: "InvalidWorkflow" })
      const result = yield* createWorkflow(s, input)
      return yield* json(result.created ? 201 : 200, result, { "cache-control": "no-store" })
    })).pipe(HttpIncomingMessage.withMaxBodySize(Option.some(64 * 1024)))),
    HttpRouter.post(`${base}/:workflow/commands`, scoped((s, p) => Effect.gen(function* () {
      const id = decode(Schema.UUID, p["workflow"]), input = decode(WorkflowCommand, yield* readJson)
      if (!id || !input) return yield* json(422, { _tag: "InvalidRequest" })
      return yield* json(200, yield* commandWorkflow(s, id, input), { "cache-control": "no-store" })
    }))),
    HttpRouter.post(`${base}/runs/:run/commands`, scoped((s, p) => Effect.gen(function* () {
      const id = decode(Schema.UUID, p["run"]), input = decode(WorkflowRunCommand, yield* readJson)
      if (!id || !input) return yield* json(422, { _tag: "InvalidRequest" })
      return yield* json(200, yield* commandWorkflowRun(s, id, input), { "cache-control": "no-store" })
    }))),
  )
}

/** A narrowly scoped incoming trigger capability, never an account session or approval capability. */
export const workflowHooksApi = HttpRouter.empty.pipe(HttpRouter.post("/api/workflow-hooks/:workflow", Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest, { params } = yield* HttpRouter.RouteContext
  const id = decode(Schema.UUID, params["workflow"]), authorization = request.headers["authorization"] ?? "", key = request.headers["idempotency-key"] ?? ""
  if (!id || !/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) return yield* json(404, { _tag: "NotFound" })
  if (!/^[A-Za-z0-9_.:-]{8,80}$/.test(key)) return yield* json(422, { _tag: "IdempotencyKeyRequired" })
  const input = yield* request.text.pipe(Effect.mapError(() => new WorkflowRefused({code:"PAYLOAD_TOO_LARGE"})))
  if (input.length > 8000) return yield* json(413, { _tag: "PayloadTooLarge" })
  const result = yield* triggerWorkflowHook(id, authorization.slice(7), key, input)
  return yield* json(202, result, { "cache-control": "no-store" })
}).pipe(HttpIncomingMessage.withMaxBodySize(Option.some(16 * 1024)), Effect.catchAll(answerError))))
