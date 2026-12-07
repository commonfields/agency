import { MAX_QUEUED } from "./agent-queue-limits.js"
// Messages queued behind a chat's turn, on the server: kept in order, edited,
// reordered and removed by their owner only; the next one starts when a turn
// completes; stopping or failing holds the queue until it is resumed; "send
// now" jumps the queue and stops the turn without holding it.
import { randomUUID } from "node:crypto"
import { afterAll, afterEach, describe, expect, it } from "vitest"
import { HttpApp } from "@effect/platform"
import { Effect, Layer, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import { AuthRepositoryLive } from "@openrecord/db"
import pg from "pg"
import { agentRequestApi } from "./agent-request-routes.js"
import { cancelAgentRequest, enqueueAgentRequest, executeAgentRequest } from "./agent-request-queue.js"
import { editQueued, moveQueued, queueMessage, readQueue, removeQueued, resumeQueue, sendQueuedNow } from "./agent-message-queue.js"
import { AgentModelError } from "./agent-model.js"
import type { Responder } from "./agent-conversations.js"
import { requireSession } from "./router.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip
suite("message queue (disposable PostgreSQL, no live model)", () => {
  const pool = new pg.Pool({ connectionString: url })
  const repos = AuthRepositoryLive.pipe(Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })))
  const web = HttpApp.toWebHandlerLayer(agentRequestApi(run => Effect.flatMap(requireSession, ({ session }) => run(session))), repos)
  const run = <A, E>(fx: Effect.Effect<A, E, SqlClient.SqlClient>) => Effect.runPromise(fx.pipe(Effect.provide(repos)))
  const accounts: string[] = []
  // Leave no queued request behind: other suites' workers claim the oldest queued request in the shared database.
  afterEach(async () => { if (accounts.length) await pool.query("DELETE FROM agent_request_jobs WHERE account_id=ANY($1::uuid[])", [accounts.splice(0)]) })
  afterAll(async () => { await web.dispose(); await pool.end() })

  const fixture = async () => {
    const accountId = (await pool.query("INSERT INTO accounts(name) VALUES('TEST message queue') RETURNING id")).rows[0].id as string
    accounts.push(accountId)
    const userId = (await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id", [`mq-${randomUUID()}@example.test`])).rows[0].id as string
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    const businessId = (await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST message queue') RETURNING id", [accountId])).rows[0].id as string
    const conversationId = (await pool.query("INSERT INTO agent_conversations(account_id,user_id,business_id) VALUES($1,$2,$3) RETURNING id", [accountId, userId, businessId])).rows[0].id as string
    const cookie = (await pool.query("INSERT INTO sessions(id,account_id,user_id,expires_at,token_digest) SELECT u,$1::uuid,$2::uuid,now()+interval '1 hour',encode(sha256(convert_to(u::text,'UTF8')),'hex') FROM gen_random_uuid() u RETURNING id", [accountId, userId])).rows[0].id as string
    return { accountId, userId, businessId, conversationId, cookie }
  }
  type F = Awaited<ReturnType<typeof fixture>>
  const member = (f: F) => ({ accountId: f.accountId, userId: f.userId })
  /** Sends a turn and leaves it queued, so later messages wait behind it. */
  const busy = async (f: F) => {
    const revision = Number((await pool.query("SELECT revision FROM agent_conversations WHERE id=$1", [f.conversationId])).rows[0].revision)
    const requestId = randomUUID()
    await run(enqueueAgentRequest(f, { conversationId: f.conversationId, requestId, revision, message: "Read saved campaign status" }))
    return requestId
  }
  /** Claims this test's own request, as a worker would, without touching other tests' work. */
  const claim = async (requestId: string) => {
    const claimId = randomUUID()
    const row = (await pool.query("UPDATE agent_request_jobs SET status='RUNNING',claim_id=$2,lease_until=now()+interval '30 seconds',started_at=now() WHERE request_id=$1 AND status='QUEUED' RETURNING *", [requestId, claimId])).rows[0]
    return { ...row, claim_id: claimId }
  }
  const jobs = async (f: F) => (await pool.query("SELECT request_id,status,payload FROM agent_request_jobs WHERE conversation_id=$1 ORDER BY created_at", [f.conversationId])).rows as Array<{ request_id: string; status: string; payload: { message: string; selection?: unknown } }>
  const answered: Responder<never> = (_a, _u, _b, _m, _h, _s, assertActive) => assertActive.pipe(Effect.provide(repos),
    Effect.as({ reply: "Done", citations: [], toolCalls: [], usage: [], provider: "fixture", requestedModel: "fixture", outcome: "ANSWERED" as const }))
  const failing: Responder<never> = () => Effect.fail(new AgentModelError({ reason: "UNAVAILABLE" }))

  it("sends a message at once when the chat is idle", async () => {
    const f = await fixture()
    const out = await run(queueMessage(member(f), f.conversationId, { text: "  What changed this week?  " }))
    expect(out.started).not.toBeNull()
    expect(out.queue.items).toEqual([])
    expect((await jobs(f)).map(j => j.payload.message)).toEqual(["What changed this week?"])
  })

  it("keeps messages in order behind a turn, editable and movable, and starts the first when the turn completes", async () => {
    const f = await fixture(), m = member(f)
    const turn = await busy(f)
    const selection = { instanceId: randomUUID(), model: "gpt-6-luna" }
    const a = await run(queueMessage(m, f.conversationId, { text: "First", selection }))
    const b = await run(queueMessage(m, f.conversationId, { text: "Second" }))
    const c = await run(queueMessage(m, f.conversationId, { text: "Third" }))
    expect(a.started).toBeNull()
    expect((await run(readQueue(m, f.conversationId))).items.map(i => i.text)).toEqual(["First", "Second", "Third"])
    await run(editQueued(m, b.id, { text: "Second, edited" }))
    await run(moveQueued(m, c.id, { before: a.id }))
    await run(removeQueued(m, b.id))
    expect((await run(readQueue(m, f.conversationId))).items.map(i => i.text)).toEqual(["Third", "First"])
    await run(moveQueued(m, c.id, { before: null }))
    expect((await run(readQueue(m, f.conversationId))).items.map(i => i.text)).toEqual(["First", "Third"])
    const unread = await run(queueMessage(m, f.conversationId, { text: "Unread note", first: true }))
    expect((await run(readQueue(m, f.conversationId))).items.map(i => i.text)).toEqual(["Unread note", "First", "Third"])
    await run(removeQueued(m, unread.id))

    await run(executeAgentRequest(await claim(turn), answered))
    const after = await jobs(f)
    expect(after.map(j => [j.payload.message, j.status])).toEqual([["Read saved campaign status", "COMPLETED"], ["First", "QUEUED"]])
    expect(after[1]!.payload.selection).toEqual(selection)
    expect((await run(readQueue(m, f.conversationId))).items.map(i => i.text)).toEqual(["Third"])
  })

  it("holds the queue when the person stops the turn or it fails, until they resume it", async () => {
    const f = await fixture(), m = member(f)
    const stopped = await busy(f)
    await run(queueMessage(m, f.conversationId, { text: "Next" }))
    await run(cancelAgentRequest(f.accountId, f.userId, stopped))
    expect(await run(readQueue(m, f.conversationId))).toMatchObject({ held: true, items: [{ text: "Next" }] })
    expect((await jobs(f)).filter(j => j.status === "QUEUED")).toEqual([])
    const resumed = await run(resumeQueue(m, f.conversationId))
    expect(resumed).toMatchObject({ queue: { held: false, items: [] } })
    expect(resumed.started).not.toBeNull()

    const g = await fixture(), n = member(g)
    const broken = await busy(g)
    await run(queueMessage(n, g.conversationId, { text: "After the failure" }))
    await run(executeAgentRequest(await claim(broken), failing))
    expect(await run(readQueue(n, g.conversationId))).toMatchObject({ held: true, items: [{ text: "After the failure" }] })
  })

  it("sends a queued message now: to the front, stopping the turn without holding the queue", async () => {
    const f = await fixture(), m = member(f)
    const turn = await busy(f)
    await run(queueMessage(m, f.conversationId, { text: "Later" }))
    const urgent = await run(queueMessage(m, f.conversationId, { text: "Urgent" }))
    const out = await run(sendQueuedNow(m, urgent.id))
    expect(out.stopped).toBe(turn)
    expect(out.started).not.toBeNull()
    expect(out.queue).toMatchObject({ held: false, items: [{ text: "Later" }] })
    expect((await jobs(f)).map(j => [j.payload.message, j.status])).toEqual([["Read saved campaign status", "CANCELLED"], ["Urgent", "QUEUED"]])
  })

  it("lets only the owner read or change a queue over HTTP, from the app's own origin, and caps its length", async () => {
    const f = await fixture(), other = await fixture()
    await busy(f)
    const call = (method: string, path: string, cookie: string, payload?: unknown, origin?: string) => web.handler(new Request(`http://localhost${path}`, {
      method, headers: { "content-type": "application/json", cookie: `or_session=${cookie}`, ...(origin ? { origin } : {}) }, ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}) }))
    const queuePath = `/api/agent/conversations/${f.conversationId}/queue`
    const added = await call("POST", queuePath, f.cookie, { text: "Hello" })
    expect(added.status).toBe(201)
    const { id } = await added.json() as { id: string }
    expect((await call("POST", queuePath, f.cookie, { text: "Hi" }, "https://hostile.test")).status).toBe(403)
    expect((await call("GET", queuePath, other.cookie)).status).toBe(404)
    expect((await call("POST", queuePath, other.cookie, { text: "Hijack" })).status).toBe(404)
    expect((await call("PATCH", `/api/agent/queue/${id}`, other.cookie, { text: "Hijack" })).status).toBe(404)
    expect((await call("DELETE", `/api/agent/queue/${id}`, other.cookie)).status).toBe(404)
    expect((await call("POST", `/api/agent/queue/${id}/send-now`, other.cookie, {})).status).toBe(404)
    expect((await call("PATCH", `/api/agent/queue/${id}`, f.cookie, { text: "" })).status).toBe(422)
    expect((await call("PATCH", `/api/agent/queue/${id}`, f.cookie, { text: "Hello again" })).status).toBe(200)
    for (let i = 1; i < MAX_QUEUED; i++) expect((await call("POST", queuePath, f.cookie, { text: `Message ${i}` })).status).toBe(201)
    expect((await call("POST", queuePath, f.cookie, { text: "One too many" })).status).toBe(429)
    const read = await (await call("GET", queuePath, f.cookie)).json() as { items: Array<{ text: string }> }
    expect(read.items).toHaveLength(MAX_QUEUED)
    expect(read.items[0]!.text).toBe("Hello again")
  })
})
