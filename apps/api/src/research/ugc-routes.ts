import { createHash } from "node:crypto"
import { HttpRouter, HttpServerRequest } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { decodeRouteId } from "@openrecord/contracts"
import { BusinessRepository } from "@openrecord/db"
import { Effect } from "effect"
import { decode, json, operatorSessionFor, PublicUrl, type WithSession } from "../record-routes.js"

import { readUgcCatalog, readUgcCreators, readUgcPost, readUgcBrands, UgcBrands, UgcCreators, PostInput, UgcSearch } from "./ugc-catalog.js"
import { researchNet } from "./net.js"

const sourceUrl = (raw: unknown) => decode(PublicUrl, raw)

type Example = {
  readonly url?: unknown
  readonly account?: unknown
  readonly caption?: unknown
  readonly views?: unknown
  readonly viewsPerFollower?: unknown
  readonly saveRatePct?: unknown
  readonly hook?: unknown
  readonly style?: unknown
  readonly sourceUrl?: unknown
  readonly title?: unknown
  readonly openingLine?: unknown
  readonly creator?: unknown
}

const example = (post: Example, position: number) => ({
  position, url: sourceUrl(post.url), account: post.account, caption: post.caption,
  views: post.views, viewsPerFollower: post.viewsPerFollower, saveRatePct: post.saveRatePct,
  hook: post.hook, style: post.style,
})

type Observation = {
  readonly id: string
  readonly operation: string
  readonly question: string
  readonly observed_at: Date | string
  readonly coverage: { readonly note?: string } | null
  readonly findings: Example & {
    readonly posts?: number
    readonly topPosts?: ReadonlyArray<Example>
    readonly post?: Example
    readonly metrics?: Pick<Example, "viewsPerFollower" | "saveRatePct">
    readonly format?: Pick<Example, "hook" | "style">
  } | null
}

export const ugcApi = (withSession: WithSession) => HttpRouter.empty.pipe(
  HttpRouter.get("/api/businesses/:id/ugc", operatorSessionFor(withSession)(session => Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    const id = decodeRouteId(params["id"])
    if (id._tag === "Left") return yield* json(422, { _tag: "InvalidRequest" })
    if (!(yield* (yield* BusinessRepository).getScoped(session.accountId, id.right))) return yield* json(404, { _tag: "BusinessNotFound" })
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<Observation>`
      SELECT id, operation, question, observed_at, coverage, findings
      FROM research_observations
      WHERE account_id = ${session.accountId} AND business_id = ${id.right}
        AND operation IN ('social.tiktok_post', 'formats.compare', 'ugc.catalog_post') AND status = 'OBSERVED'
      ORDER BY observed_at DESC NULLS LAST, id DESC
      LIMIT 30
    `
    const reports = rows.flatMap(row => {
      const f = row.findings
      if (!f) return []
      const posts = row.operation === "ugc.catalog_post"
        ? [{ ...f, url: f.sourceUrl ?? f.url, account: f.creator, caption: f.openingLine ?? f.title }]
        : row.operation === "social.tiktok_post" && f.post
        ? [{ ...f.post, ...f.metrics, ...f.format }]
        : f.topPosts ?? []
      if (!posts.length) return []
      return [{
        id: row.id, question: row.question, observedAt: row.observed_at, note: row.coverage?.note,
        sampleSize: f.posts ?? posts.length, examples: posts.map((post, index) => example(post, index + 1)),
      }]
    })
    return yield* json(200, { reports }, { "cache-control": "no-store" })
  })).pipe(Effect.catchAll(e => e._tag === "NotAuthenticated"
    ? json(401, { _tag: "NotAuthenticated" })
    : json(500, { _tag: "UgcUnavailable" })))),
)

const scopedBusiness = (accountId: string, raw: unknown) => Effect.gen(function*() {
  const id = decodeRouteId(raw)
  if (id._tag === "Left") return { error: 422 as const }
  if (!(yield* (yield* BusinessRepository).getScoped(accountId, id.right))) return { error: 404 as const }
  return { id: id.right }
})
const queryOf = Effect.map(HttpServerRequest.HttpServerRequest, req => Object.fromEntries(new URL(req.url, "http://localhost").searchParams))
const failed = (tag: string) => (e: { readonly _tag: string }) => e._tag === "NotAuthenticated" ? json(401, { _tag: "NotAuthenticated" }) : json(500, { _tag: tag })
const NO_STORE = { "cache-control": "no-store" }
/** Waits at most `ms` for a slow promise; it keeps running and fills the cache for next time. */
const within = <A>(p: Promise<A>, ms: number) => Promise.race([p, new Promise<null>(done => setTimeout(() => done(null), ms))])

export const ugcCatalogApi = (withSession: WithSession) => HttpRouter.empty.pipe(
  HttpRouter.get("/api/businesses/:id/ugc/catalog", operatorSessionFor(withSession)(session => Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    const scope = yield* scopedBusiness(session.accountId, params["id"])
    if ("error" in scope) return yield* json(scope.error, { _tag: scope.error === 404 ? "BusinessNotFound" : "InvalidRequest" })
    const { refresh, ...raw } = yield* queryOf
    const input = decode(UgcSearch, raw)
    if (!input) return yield* json(422, { _tag: "InvalidRequest" })
    const net = yield* researchNet
    // A filter the library has not seen can take over a minute. After 20 seconds the page hears "pending"
    // and asks again; the call keeps running and fills the cache.
    const pending = Symbol("pending")
    const page = yield* Effect.promise(() => Promise.race([readUgcCatalog(net, input, refresh === "1"), new Promise<typeof pending>(done => setTimeout(() => done(pending), 20_000))]))
    if (page === pending) return yield* json(200, { pending: true, count: 0, posts: [] }, NO_STORE)
    return page ? yield* json(200, page, NO_STORE) : yield* json(502, { _tag: "UgcCatalogUnavailable" })
  })).pipe(Effect.catchAll(failed("UgcUnavailable")))),
  HttpRouter.get("/api/businesses/:id/ugc/posts/:slug", operatorSessionFor(withSession)(session => Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    const input = decode(PostInput, { slug: params["slug"] })
    const scope = yield* scopedBusiness(session.accountId, params["id"])
    if ("error" in scope || !input) return yield* json("error" in scope ? scope.error : 422, { _tag: "InvalidRequest" })
    const net = yield* researchNet
    const post = yield* Effect.promise(() => readUgcPost(net, input.slug))
    if (!post) return yield* json(502, { _tag: "UgcPostUnavailable" })
    // More with the same hook, if the library answers quickly; otherwise the next open shows them.
    const related = yield* Effect.promise(() => within(readUgcCatalog(net, post.hook ? { hookType: post.hook, sort: "views" } : { sort: "views" }), 4_000))
    return yield* json(200, { post, related: (related?.posts ?? []).filter(p => p.slug !== post.slug).slice(0, 12) }, NO_STORE)
  })).pipe(Effect.catchAll(failed("UgcUnavailable")))),
  // Saving a post keeps its full reading as research evidence for this business: it appears under Saved research and the agent reads it with read_research_evidence.
  HttpRouter.post("/api/businesses/:id/ugc/posts/:slug/save", operatorSessionFor(withSession)(session => Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    const input = decode(PostInput, { slug: params["slug"] })
    const scope = yield* scopedBusiness(session.accountId, params["id"])
    if ("error" in scope || !input) return yield* json("error" in scope ? scope.error : 422, { _tag: "InvalidRequest" })
    const net = yield* researchNet
    const post = yield* Effect.promise(() => readUgcPost(net, input.slug))
    if (!post) return yield* json(502, { _tag: "UgcPostUnavailable" })
    const sql = yield* SqlClient.SqlClient
    const key = createHash("sha256").update(JSON.stringify(["ugc-saved:v1", scope.id, post.slug])).digest("hex")
    const question = `Saved UGC example: ${post.brand ?? "creator post"}, ${post.hook ?? "hook unknown"}, ${post.style ?? "style unknown"}`.slice(0, 600)
    const rows = yield* sql<{ id: string }>`
      INSERT INTO research_observations (account_id, business_id, request_key, source, operation, subject, question, params, status, findings, coverage, requested_by_user_id, observed_at)
      VALUES (${session.accountId}, ${scope.id}, ${key}, 'PUBLIC_API', 'ugc.catalog_post', ${post.slug.slice(0, 300)}, ${question},
        ${JSON.stringify({ capability: "ugc.catalog_post", input: { slug: post.slug }, savedFrom: "ugc-page" })}::jsonb, 'OBSERVED',
        ${JSON.stringify(post)}::jsonb, ${JSON.stringify({ note: "Saved from the UGC page. Figures are the library's at the time of saving." })}::jsonb, ${session.userId}, now())
      ON CONFLICT (business_id, request_key) DO UPDATE SET findings = EXCLUDED.findings, question = EXCLUDED.question, observed_at = now(), updated_at = now()
      RETURNING id`
    return yield* json(200, { observationId: rows[0]!.id }, NO_STORE)
  })).pipe(Effect.catchAll(failed("UgcUnavailable")))),
  HttpRouter.get("/api/businesses/:id/ugc/brands", operatorSessionFor(withSession)(session => Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    const scope = yield* scopedBusiness(session.accountId, params["id"])
    if ("error" in scope) return yield* json(scope.error, { _tag: "InvalidRequest" })
    const { refresh, ...raw } = yield* queryOf
    const input = decode(UgcBrands, raw)
    if (!input) return yield* json(422, { _tag: "InvalidRequest" })
    const net = yield* researchNet
    const page = yield* Effect.promise(() => readUgcBrands(net, input, refresh === "1"))
    return page ? yield* json(200, page, NO_STORE) : yield* json(502, { _tag: "UgcBrandsUnavailable" })
  })).pipe(Effect.catchAll(failed("UgcUnavailable")))),
  HttpRouter.get("/api/businesses/:id/ugc/creators", operatorSessionFor(withSession)(session => Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    const scope = yield* scopedBusiness(session.accountId, params["id"])
    if ("error" in scope) return yield* json(scope.error, { _tag: "InvalidRequest" })
    const { refresh, ...raw } = yield* queryOf
    const input = decode(UgcCreators, { ...raw, ...(raw["offset"] !== undefined ? { offset: Number(raw["offset"]) } : {}) })
    if (!input) return yield* json(422, { _tag: "InvalidRequest" })
    const net = yield* researchNet
    const page = yield* Effect.promise(() => readUgcCreators(net, input, refresh === "1"))
    return page ? yield* json(200, page, NO_STORE) : yield* json(502, { _tag: "UgcCreatorsUnavailable" })
  })).pipe(Effect.catchAll(failed("UgcUnavailable")))),
)
