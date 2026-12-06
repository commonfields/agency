import { randomUUID } from "node:crypto"
import { HttpApp, HttpRouter } from "@effect/platform"
import { PgClient } from "@effect/sql-pg"
import { AuthRepositoryLive, BusinessRepositoryLive } from "@openrecord/db"
import { Effect, Layer, Redacted } from "effect"
import pg from "pg"
import { afterAll, describe, expect, it } from "vitest"
import type { WithSession } from "../record-routes.js"
import { requireSession } from "../router.js"
import { ugcApi, ugcCatalogApi } from "./ugc-routes.js"

const testDb = process.env["TEST_DATABASE_URL"] ?? ""

describe.skipIf(!testDb)("GET /api/businesses/:id/ugc", () => {
  const db = new pg.Pool({ connectionString: testDb })
  const layer = Layer.mergeAll(AuthRepositoryLive, BusinessRepositoryLive, PgClient.layer({ url: Redacted.make(testDb) }))
    .pipe(Layer.provide(PgClient.layer({ url: Redacted.make(testDb) })))
  const withSession: WithSession = run => Effect.flatMap(requireSession, ({ session }) => run(session))
  const web = HttpApp.toWebHandlerLayer(HttpRouter.concat(ugcApi(withSession), ugcCatalogApi(withSession)), layer as never)
  afterAll(async () => { await web.dispose(); await db.end() })

  const scope = async () => {
    const account = randomUUID(), user = randomUUID(), business = randomUUID(), token = randomUUID()
    await db.query("INSERT INTO accounts (id, name) VALUES ($1, 'TEST')", [account])
    await db.query("INSERT INTO users (id, email, password_hash) VALUES ($1, $2, 'TEST')", [user, `${user}@example.test`])
    await db.query("INSERT INTO account_users (account_id, user_id) VALUES ($1, $2)", [account, user])
    await db.query("INSERT INTO businesses (id, account_id, name) VALUES ($1, $2, 'TEST')", [business, account])
    await db.query(`INSERT INTO sessions (id, account_id, user_id, expires_at, token_digest)
      VALUES ($1::uuid, $2, $3, now() + interval '1 hour', encode(sha256(convert_to($1::uuid::text, 'UTF8')), 'hex'))`, [token, account, user])
    return { account, user, business, token }
  }

  it("returns only the selected business's observed UGC and preserves example positions", async () => {
    const owner = await scope()
    const other = await scope()
    const call = (business: string, token?: string) => web.handler(new Request(`http://localhost/api/businesses/${business}/ugc`,
      { headers: token ? { cookie: `or_session=${token}` } : {} }))
    const insert = (operation: string, status: string, findings: unknown, day: string, business = owner.business) => db.query(`
      INSERT INTO research_observations (account_id, business_id, request_key, source, operation,
        subject, question, params, status, findings, coverage, requested_by_user_id, observed_at)
      VALUES ($1, $2, encode(sha256(convert_to($3, 'UTF8')), 'hex'), 'PUBLIC_WEB', $4,
        'tiktok.com', 'Which UGC hooks should we test?', '{}', $5, $6, '{"note":"Small sample."}', $7, $8)
      RETURNING id`, [owner.account, business, randomUUID(), operation, status, findings, owner.user, day])
    expect((await call(owner.business)).status).toBe(401)
    expect((await call(owner.business, other.token)).status).toBe(404)
    expect((await call("invalid", owner.token)).status).toBe(422)
    expect(await (await call(owner.business, owner.token)).json()).toEqual({ reports: [] })

    const save = (token?: string, business = owner.business) => web.handler(new Request(`http://localhost/api/businesses/${business}/ugc/posts/sample/save`,
      { method: "POST", headers: token ? { cookie: `or_session=${token}` } : {} }))
    expect((await save()).status).toBe(401)
    expect((await save(other.token)).status).toBe(404)

    for (const path of ["catalog", "brands", "creators", "posts/sample"]) {
      const request = (token?: string) => web.handler(new Request(`http://localhost/api/businesses/${owner.business}/ugc/${path}`, { headers: token ? { cookie: `or_session=${token}` } : {} }))
      expect((await request()).status).toBe(401)
      expect((await request(other.token)).status).toBe(404)
    }

    const url = "https://www.tiktok.com/@example/video/1234567890123456789"
    const single = await insert("social.tiktok_post", "OBSERVED", {
      post: { url, account: "example", views: 100 }, metrics: { viewsPerFollower: 2 }, format: { hook: "TUTORIAL" },
    }, "2026-11-01")
    const comparison = await insert("formats.compare", "OBSERVED", {
      posts: 15, topPosts: [{ url, style: "PHOTO_CAROUSEL" }, { url: "file:///private/data" }],
    }, "2026-11-02")
    await insert("formats.compare", "NO_DATA", {}, "2026-11-03")
    await insert("site.profile", "OBSERVED", { posts: 99 }, "2026-11-04")
    const sibling = randomUUID()
    await db.query("INSERT INTO businesses (id, account_id, name) VALUES ($1, $2, 'TEST sibling')", [sibling, owner.account])
    await insert("formats.compare", "OBSERVED", { posts: 99, topPosts: [{ url }] }, "2026-11-05", sibling)

    const response = await call(owner.business, owner.token)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toMatchObject({ reports: [
      { id: comparison.rows[0].id, sampleSize: 15, note: "Small sample.", examples: [
        { position: 1, url, style: "PHOTO_CAROUSEL" }, { position: 2, url: null },
      ] },
      { id: single.rows[0].id, sampleSize: 1, examples: [{ position: 1, url, views: 100, viewsPerFollower: 2, hook: "TUTORIAL" }] },
    ] })
  })
  it("keeps the collected library and watch controls scoped to their business", async () => {
    const owner = await scope(), other = await scope(), sibling = randomUUID()
    await db.query("INSERT INTO businesses(id,account_id,name) VALUES($1,$2,'TEST sibling library')", [sibling, owner.account])
    for (const business of [owner.business, sibling, other.business]) {
      await db.query(`INSERT INTO creator_posts(business_id,slug,platform,source_url,account,brand,caption,kind,views)
        VALUES($1,'sample','TikTok','https://www.tiktok.com/@example/video/123','example','Example','How to pack','video',100)`, [business])
    }
    const call = (path: string, options: { business?: string; token?: string; body?: unknown } = {}) => web.handler(new Request(
      `http://localhost/api/businesses/${options.business ?? owner.business}/ugc/${path}`, {
        method: options.body === undefined ? "GET" : "POST",
        headers: { cookie: `or_session=${options.token ?? owner.token}`, "Content-Type": "application/json" },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      }))
    expect(await (await call("catalog")).json()).toMatchObject({ count: 1, posts: [{ slug: "sample", views: 100 }] })
    expect(await (await call("posts/sample")).json()).toMatchObject({ post: { slug: "sample" }, related: [] })
    expect((await call("catalog", { token: other.token })).status).toBe(404)
    expect((await call("watches", { token: other.token, body: { kind: "tiktok_account", target: "example" } })).status).toBe(404)
    expect((await call("watches", { body: { kind: "tiktok_account", target: "example" } })).status).toBe(200)
    const watch = (await db.query("SELECT id,enabled,enabled_by FROM creator_watches WHERE business_id=$1", [owner.business])).rows[0]
    expect(watch).toMatchObject({ enabled: false, enabled_by: null })
    expect((await call(`watches/${watch.id}/enabled`, { business: sibling, body: { enabled: true } })).status).toBe(404)
    expect((await call(`watches/${watch.id}/enabled`, { body: { enabled: true } })).status).toBe(200)
    expect((await db.query("SELECT enabled,enabled_by FROM creator_watches WHERE id=$1", [watch.id])).rows[0])
      .toEqual({ enabled: true, enabled_by: owner.user })
    expect((await call(`watches/${watch.id}/enabled`, { body: { enabled: false } })).status).toBe(200)
    expect((await db.query("SELECT enabled,enabled_by FROM creator_watches WHERE id=$1", [watch.id])).rows[0])
      .toEqual({ enabled: false, enabled_by: null })
  })

})
