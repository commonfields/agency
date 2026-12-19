// The content calendar against a scripted LinkedIn: posts planned for a time,
// approved ahead and held until then, moved, cancelled, approved as a week,
// carried out by the worker when due, and listed with campaign dates.
// Passing here is a stand-in result, never a live platform result.
import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { HttpApp, HttpRouter } from "@effect/platform"
import { Effect, Either, Exit, Layer, Redacted, Scope } from "effect"
import { PgClient } from "@effect/sql-pg"
import pg from "pg"
import { AuthRepositoryLive, RecordRepositoryLive } from "@openrecord/db"
import { AdsProvider, adsConfigFromEnv } from "@openrecord/ads"
import { accountActionsApi, carryOutAction, dispatchAccountAction } from "./account-actions.js"
import { contentCalendarApi, dispatchCalendar } from "./content-calendar.js"
import { claimAgentWorkById, executeAgentWorkWith } from "./agent-work-queue.js"
import { requireSession, RepoLayers } from "./router.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip
const PAGE = "urn:li:organization:4242"
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()

suite("content calendar (scripted LinkedIn)", () => {
  let pool: pg.Pool, scope: Scope.CloseableScope
  const repos = Layer.mergeAll(RepoLayers.GrowthRepositoriesLive, RepoLayers.BusinessRepositoryLive, AuthRepositoryLive, RecordRepositoryLive).pipe(Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })))
  const handlers: Array<{ dispose: () => Promise<void> }> = []
  beforeAll(async () => { pool = new pg.Pool({ connectionString: url }); scope = await Effect.runPromise(Scope.make()); await Effect.runPromise(Layer.buildWithScope(repos, scope)) })
  afterAll(async () => { for (const h of handlers) await h.dispose(); await Effect.runPromise(Scope.close(scope, Exit.void)); await pool.end() })

  it("plans, holds, moves, cancels, approves a week and publishes when due", async () => {
    const posts = new Map<string, string>()
    let next = 9000
    const linkedin = async (input: string, init: RequestInit) => {
      const u = new URL(input), method = init.method ?? "GET"
      const one = /^\/linkedin\/rest\/posts\/(.+)$/.exec(u.pathname)
      if (u.pathname === "/linkedin/rest/posts" && method === "POST") {
        const urn = `urn:li:share:${next++}`
        posts.set(urn, (JSON.parse(String(init.body)) as { commentary: string }).commentary)
        return new Response(null, { status: 201, headers: { "x-restli-id": urn } })
      }
      if (one && method === "GET") {
        const c = posts.get(decodeURIComponent(one[1]!))
        return c === undefined ? new Response("{}", { status: 404 }) : new Response(JSON.stringify({ author: PAGE, commentary: c, lifecycleState: "PUBLISHED" }), { status: 200 })
      }
      return new Response("{}", { status: 404 })
    }
    const config = adsConfigFromEnv({
      ADS_OAUTH_REDIRECT_URI: "https://api.example.test/api/ads/oauth/callback", APP_BASE_URL: "https://app.example.test", ADS_PROVIDER_STAND_IN_URL: "http://127.0.0.1:9/",
      GA4_TOKEN_ENCRYPTION_KEYS: `k1:${Buffer.alloc(32, 8).toString("base64")}`, LINKEDIN_CLIENT_ID: "lclient", LINKEDIN_CLIENT_SECRET: "LCLIENT-SECRET", LINKEDIN_ORGANIZATIONS: "1",
    }, linkedin as typeof fetch)
    const layer = Layer.provideMerge(Layer.succeed(AdsProvider, config), repos)
    const withSession = (r: Parameters<Parameters<typeof accountActionsApi>[0]>[0]) => Effect.flatMap(requireSession, ({ session }) => r(session))
    const web = HttpApp.toWebHandlerLayer(HttpRouter.concat(accountActionsApi(withSession as never), contentCalendarApi(withSession as never)), layer)
    handlers.push(web)
    const run = <A, E>(fx: Effect.Effect<A, E, unknown>) => Effect.runPromise((fx as Effect.Effect<A, E, never>).pipe(Effect.provide(layer)))

    const accountId = String((await pool.query("INSERT INTO accounts(name) VALUES('TEST calendar') RETURNING id")).rows[0].id)
    const userId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST-only') RETURNING id", [`calendar-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    const cookie = String((await pool.query("INSERT INTO sessions(id,account_id,user_id,expires_at,token_digest) SELECT u,$1::uuid,$2::uuid,now()+interval '1 hour',encode(sha256(convert_to(u::text,'UTF8')),'hex') FROM gen_random_uuid() u RETURNING id", [accountId, userId])).rows[0].id)
    const business = String((await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST Calendar Co') RETURNING id", [accountId])).rows[0].id)
    const connection = String((await pool.query(`INSERT INTO ad_connections(account_id, provider, subject, display_name, granted_scopes, connected_by_user_id)
      VALUES ($1,'linkedin','aB3','Sam',$2,$3) RETURNING id`, [accountId, ["openid", "profile", "w_member_social", "w_organization_social", "r_organization_social", "rw_organization_admin"], userId])).rows[0].id)
    await pool.query("UPDATE ad_connections SET access_ciphertext=$1, access_expires_at=now()+interval '50 days' WHERE id=$2", [config.cipher!.encrypt("ACCESS", `ads:${connection}:access`), connection])
    await pool.query("INSERT INTO ad_account_bindings(account_id, business_id, connection_id, provider, external_id, name, bound_by_user_id) VALUES ($1,$2,$3,'linkedin',$4,'Calendar Co',$5)",
      [accountId, business, connection, PAGE, userId])
    const ctx = { accountId, userId, businessId: business }
    const agent = (name: string, args: unknown) => Effect.runPromise(Effect.either(dispatchAccountAction(ctx, name, args)).pipe(Effect.provide(layer)))
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await web.handler(new Request(`http://localhost${path}`, { method, headers: { "content-type": "application/json", cookie: `or_session=${cookie}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
      return { status: r.status, json: await r.json() as Record<string, any> }
    }
    const plan = async (post: string, scheduleAt?: string) => {
      const r = Either.getOrThrow(await agent("prepare_account_action", { kind: "PUBLISH_POST", post, rationale: "Weekly cadence.", ...(scheduleAt ? { scheduleAt } : {}) }))
      return String((r.data as { accountActionId: string }).accountActionId)
    }
    const status = async (id: string) => (await pool.query("SELECT status, scheduled_for FROM account_actions WHERE id=$1", [id])).rows[0] as { status: string; scheduled_for: Date | null }
    const job = async (id: string) => (await pool.query("SELECT job_id, status, available_at FROM agent_work_jobs WHERE kind='CHANGE_PUBLISH_WRITE' AND ref_id=$1 ORDER BY created_at DESC LIMIT 1", [id])).rows[0] as { job_id: string; status: string; available_at: Date }

    // A time without an offset, in the past, or too far ahead is refused.
    for (const [scheduleAt, reason] of [["2030-01-01T09:00", "ScheduleInvalid"], [at(-5), "ScheduleInPast"], [at(60 * 24 * 100), "ScheduleTooFar"]] as const) {
      const r = await agent("prepare_account_action", { kind: "PUBLISH_POST", post: "x", rationale: "x", scheduleAt })
      expect(Either.isLeft(r) && r.left).toMatchObject({ reason })
    }

    // Planned for an hour from now, approved now: held, nothing posted.
    const monday = await plan("Monday tip: answer the price question on your homepage.", at(60))
    expect((await status(monday)).status).toBe("PROPOSED")
    const approved = await call("POST", `/api/businesses/${business}/account-actions/${monday}/approve`, {})
    expect(approved.status).toBe(200)
    expect(approved.json["action"]).toMatchObject({ status: "SCHEDULED" })
    expect(posts.size).toBe(0)
    expect((await job(monday)).status).toBe("QUEUED")
    // Its job cannot be claimed before its time, and running the action early changes nothing.
    expect(await run(claimAgentWorkById((await job(monday)).job_id))).toBeNull()
    await run(carryOutAction(accountId, business, monday))
    expect((await status(monday)).status).toBe("SCHEDULED")
    expect(posts.size).toBe(0)

    // Moved two hours later: the waiting job moves with it. A scheduled post cannot lose its time.
    const later = at(120)
    expect((await call("POST", `/api/businesses/${business}/account-actions/${monday}/schedule`, { scheduleAt: later })).status).toBe(200)
    expect(Math.abs(new Date((await job(monday)).available_at).getTime() - new Date(later).getTime())).toBeLessThan(1000)
    expect((await call("POST", `/api/businesses/${business}/account-actions/${monday}/schedule`, { scheduleAt: null })).json).toMatchObject({ reason: "ScheduleRequired" })

    // Its time comes: the worker posts it and reads it back.
    await pool.query("UPDATE account_actions SET scheduled_for=now()-interval '1 second' WHERE id=$1", [monday])
    await pool.query("UPDATE agent_work_jobs SET available_at=now()-interval '1 second' WHERE job_id=$1", [(await job(monday)).job_id])
    const claimed = (await run(claimAgentWorkById((await job(monday)).job_id)))!
    await run(executeAgentWorkWith(claimed, () => carryOutAction(accountId, business, monday)))
    expect((await status(monday)).status).toBe("DONE")
    expect([...posts.values()]).toEqual(["Monday tip: answer the price question on your homepage."])

    // A scheduled post cancelled before its time never goes out.
    const cancelled = await plan("Cancelled post.", at(90))
    await call("POST", `/api/businesses/${business}/account-actions/${cancelled}/approve`, {})
    expect((await call("POST", `/api/businesses/${business}/account-actions/${cancelled}/reject`, {})).status).toBe(200)
    expect((await status(cancelled)).status).toBe("REJECTED")
    expect((await job(cancelled)).status).toBe("CANCELLED")

    // Approving the week: only items planned for later; an unplanned one is skipped, never sent now.
    const tue = await plan("Tuesday: a customer story.", at(60 * 24))
    const wed = await plan("Wednesday: what changed in the product.", at(60 * 48))
    const loose = await plan("No time yet.")
    const week = await call("POST", `/api/businesses/${business}/calendar/approve`, { actionIds: [tue, wed, loose, monday] })
    expect(week.status).toBe(200)
    expect(week.json["approved"]).toEqual([tue, wed])
    expect(week.json["skipped"]).toEqual([{ id: loose, reason: "NotPlannedForLater" }, { id: monday, reason: "ActionNotPending" }])
    expect([(await status(tue)).status, (await status(wed)).status, (await status(loose)).status]).toEqual(["SCHEDULED", "SCHEDULED", "PROPOSED"])
    expect(posts.size).toBe(1)

    // A campaign with dates in the window.
    const today = new Date().toISOString().slice(0, 10), tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
    await pool.query("INSERT INTO marketing_campaigns(business_id, created_by_user_id, brief) VALUES ($1,$2,$3)", [business, userId, JSON.stringify({
      title: "TEST Spring launch", status: "ACTIVE", launchDate: today, reviewDate: "2099-01-01",
      tasks: [{ id: randomUUID(), title: "Write the launch post", owner: "Sam", due: tomorrow, channel: "SOCIAL", status: "TODO", note: "" }] })])

    // The calendar: published, scheduled, the campaign's dates, and what has no time yet.
    const from = `${today}T00:00:00Z`, to = `${new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)}T00:00:00Z`
    const cal = await call("GET", `/api/businesses/${business}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
    expect(cal.status).toBe(200)
    const items = cal.json["items"] as Array<{ id: string; status: string; title: string; url: string | null }>
    expect(items.map(i => [i.id, i.status])).toEqual([[monday, "DONE"], [tue, "SCHEDULED"], [wed, "SCHEDULED"]])
    expect(items[0]!.url).toMatch(/^https:\/\/www\.linkedin\.com\/feed\/update\/urn:li:share:/)
    expect(items[0]!.title).toBe("LinkedIn post as Calendar Co")
    expect((cal.json["campaignItems"] as Array<{ kind: string; date: string }>).map(c => [c.kind, c.date])).toEqual([["LAUNCH", today], ["DELIVERABLE", tomorrow]])
    expect((cal.json["unscheduled"] as Array<{ id: string }>).map(u => u.id)).toEqual([loose])
    // A cancelled post is not on the calendar.
    expect(items.some(i => i.id === cancelled)).toBe(false)
    // Bad windows are refused.
    expect((await call("GET", `/api/businesses/${business}/calendar?from=2026-01-01&to=2026-01-08`)).status).toBe(422)
    expect((await call("GET", `/api/businesses/${business}/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent("2099-01-01T00:00:00Z")}`)).status).toBe(422)

    // The agent reads the same week.
    const read = await Effect.runPromise(Effect.either(dispatchCalendar(ctx, "read_content_calendar", {})).pipe(Effect.provide(layer)))
    expect(Either.getOrThrow(read).summary).toMatch(/^\d+ calendar items? from \d{4}-\d{2}-\d{2}, 1 without a time$/)
  })
})
