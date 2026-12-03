import { HttpRouter, HttpServerRequest } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { decodeRouteId } from "@openrecord/contracts"
import { BusinessRepository } from "@openrecord/db"
import { Effect } from "effect"
import { decode, json, operatorSessionFor, PublicUrl, type WithSession } from "../record-routes.js"

import { readUgcCatalog, readUgcPost, readUgcBrands, UgcBrands, PostInput, UgcSearch } from "./ugc-catalog.js"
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

export const ugcCatalogApi = (withSession: WithSession) => HttpRouter.empty.pipe(
  HttpRouter.get("/api/businesses/:id/ugc/catalog", operatorSessionFor(withSession)(session => Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    const id = decodeRouteId(params["id"])
    if (id._tag === "Left") return yield* json(422, { _tag: "InvalidRequest" })
    if (!(yield* (yield* BusinessRepository).getScoped(session.accountId, id.right))) return yield* json(404, { _tag: "BusinessNotFound" })
    const url = new URL((yield* HttpServerRequest.HttpServerRequest).url, "http://localhost")
    const raw = Object.fromEntries(url.searchParams)
    const input = decode(UgcSearch, { ...raw, ...(raw["offset"] !== undefined ? { offset: Number(raw["offset"]) } : {}) })
    if (!input) return yield* json(422, { _tag: "InvalidRequest" })
    const net = yield* researchNet
    const page = yield* Effect.promise(() => readUgcCatalog(net, input, 18))
    return page ? yield* json(200, page, { "cache-control": "no-store" }) : yield* json(502, { _tag: "UgcCatalogUnavailable" })
  })).pipe(Effect.catchAll(e => e._tag === "NotAuthenticated"
    ? json(401, { _tag: "NotAuthenticated" })
    : json(500, { _tag: "UgcUnavailable" })))),
  HttpRouter.get("/api/businesses/:id/ugc/posts/:slug", operatorSessionFor(withSession)(session => Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    const id = decodeRouteId(params["id"])
    const input = decode(PostInput, { slug: params["slug"] })
    if (id._tag === "Left" || !input) return yield* json(422, { _tag: "InvalidRequest" })
    if (!(yield* (yield* BusinessRepository).getScoped(session.accountId, id.right))) return yield* json(404, { _tag: "BusinessNotFound" })
    const net = yield* researchNet
    const post = yield* Effect.promise(() => readUgcPost(net, input.slug))
    if (!post) return yield* json(502, { _tag: "UgcPostUnavailable" })
    const related = yield* Effect.promise(() => readUgcCatalog(net, { hookType: post.hook ?? undefined }, 8))
    return yield* json(200, { post, related: (related?.posts ?? []).filter(p => p.slug !== post.slug) }, { "cache-control": "no-store" })
  })).pipe(Effect.catchAll(e => e._tag === "NotAuthenticated" ? json(401, { _tag: "NotAuthenticated" }) : json(500, { _tag: "UgcUnavailable" })))),
  HttpRouter.get("/api/businesses/:id/ugc/brands", operatorSessionFor(withSession)(session => Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    const id = decodeRouteId(params["id"])
    if (id._tag === "Left") return yield* json(422, { _tag: "InvalidRequest" })
    if (!(yield* (yield* BusinessRepository).getScoped(session.accountId, id.right))) return yield* json(404, { _tag: "BusinessNotFound" })
    const url = new URL((yield* HttpServerRequest.HttpServerRequest).url, "http://localhost")
    const input = decode(UgcBrands, Object.fromEntries(url.searchParams))
    if (!input) return yield* json(422, { _tag: "InvalidRequest" })
    const net = yield* researchNet
    const page = yield* Effect.promise(() => readUgcBrands(net, input))
    return page ? yield* json(200, page, { "cache-control": "no-store" }) : yield* json(502, { _tag: "UgcBrandsUnavailable" })
  })).pipe(Effect.catchAll(e => e._tag === "NotAuthenticated" ? json(401, { _tag: "NotAuthenticated" }) : json(500, { _tag: "UgcUnavailable" })))),

)
