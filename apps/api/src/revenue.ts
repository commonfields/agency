// Revenue, server side: a business's Stripe account connected with a
// restricted read-only key the business pastes in. The key is checked before
// it is stored (it must be restricted, valid, and allowed to read charges),
// kept only as ciphertext, and never returned, logged or redirected. Revenue
// is read live for a window and the window before it.
import { randomUUID } from "node:crypto"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { Effect } from "effect"
import { BusinessRepository, type Session } from "@openrecord/db"
import { AD_PERFORMANCE_DAYS, ConnectStripe, adWindows, decodeRouteId, type AdPerformanceDays, type RevenueConnection, type RevenuePerformance } from "@openrecord/contracts"
import { stripeAccount, stripeCampaignRevenue, stripeKeyKind, stripeProbe, stripeRevenue } from "@openrecord/ads"
import { AdsRefused, adsConfig, call } from "./ads.js"
import { decode, json, operatorSessionFor, readJson, type WithSession } from "./record-routes.js"
import { demoRevenue, isDemoBusiness } from "./demo-data.js"

const PRIVATE = { "cache-control": "no-store" }
const refuse = (reason: string) => Effect.fail(new AdsRefused({ reason }))
const stripeOf = Effect.flatMap(adsConfig, c => c.stripe.configured && c.cipher ? Effect.succeed({ stripe: c.stripe.config, cipher: c.cipher }) : refuse("RevenueNotConfigured"))

type Row = RevenueConnection & { readonly ciphertext: string | null }
const toRow = (r: Record<string, unknown>): Row => ({
  id: String(r["id"]), provider: "stripe", displayName: String(r["display_name"]), livemode: r["livemode"] === true, last4: String(r["key_last4"]),
  status: r["status"] === "REVOKED" ? "REVOKED" : "ACTIVE", connectedAt: new Date(r["connected_at"] as string).toISOString(), ciphertext: (r["key_ciphertext"] as string | null) ?? null,
})
const active = (accountId: string, businessId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const row = (yield* sql`SELECT * FROM revenue_connections WHERE account_id = ${accountId} AND business_id = ${businessId} AND provider = 'stripe' AND status <> 'DISCONNECTED'`)[0]
  return row ? toRow(row) : null
})

/** Live revenue for the business's Stripe account, or null when none is connected. A refused key is marked so the person reconnects. */
export const revenuePerformance = (accountId: string, businessId: string, days: AdPerformanceDays) => Effect.gen(function*() {
  if (isDemoBusiness(businessId)) return demoRevenue(days)
  const c = yield* active(accountId, businessId)
  if (!c) return null
  if (c.status !== "ACTIVE" || !c.ciphertext) return yield* refuse("RevenueKeyRefused")
  const { stripe, cipher } = yield* stripeOf
  const key = cipher.decrypt(c.ciphertext, `revenue:${c.id}:key`)
  if (!key) return yield* refuse("RevenueKeyRefused")
  const windows = adWindows(Date.now(), days)
  const read = yield* call(() => Promise.all([stripeRevenue(stripe, key, windows.current), stripeRevenue(stripe, key, windows.previous)])).pipe(Effect.either)
  if (read._tag === "Left") {
    if (read.left.kind === "AUTH" || read.left.kind === "FORBIDDEN") {
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE revenue_connections SET status = 'REVOKED' WHERE id = ${c.id} AND status = 'ACTIVE'`
      return yield* refuse("RevenueKeyRefused")
    }
    return yield* refuse(read.left.kind === "QUOTA" ? "ProviderQuota" : "ProviderUnavailable")
  }
  const [current, previous] = read.right
  return { provider: "stripe", accountName: c.displayName, livemode: c.livemode, days, current: { ...windows.current, totals: current },
    previous: { ...windows.previous, totals: previous }, collectedAt: new Date().toISOString() } satisfies RevenuePerformance
})

export type CampaignRevenueReading =
  | { readonly status: "NOT_CONNECTED" | "NOT_STARTED"; readonly campaignTag?: string | undefined }
  | { readonly status: "UNAVAILABLE"; readonly reason: string; readonly campaignTag?: string | undefined }
  | {
      readonly status: "READ"
      readonly provider: "stripe"
      readonly accountName: string
      readonly livemode: boolean
      readonly campaignTag?: string | undefined
      readonly attributionSetup?: string | undefined
      readonly attributed?: { readonly start: string; readonly end: string; readonly totals: import("@openrecord/contracts").RevenueTotals } | undefined
      readonly current: { readonly start: string; readonly end: string; readonly totals: import("@openrecord/contracts").RevenueTotals }
      readonly previous: { readonly start: string; readonly end: string; readonly totals: import("@openrecord/contracts").RevenueTotals }
    }

const shiftIsoDay = (day: string, deltaDays: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + deltaDays * 86_400_000).toISOString().slice(0, 10)

/** Live Stripe revenue for a campaign's active window and the equal-length baseline window before it, plus exact metadata-tagged campaign attribution when `campaignTag` is supplied. */
export const revenueForCampaignWindow = (
  accountId: string,
  businessId: string,
  start: string,
  end: string,
  campaignTag?: string,
): Effect.Effect<CampaignRevenueReading, never, SqlClient.SqlClient> => Effect.gen(function*() {
  if (start > end) return { status: "NOT_STARTED", campaignTag } as const
  const days = Math.max(1, Math.min(90, Math.floor((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1))
  const prevEnd = shiftIsoDay(start, -1)
  const prevStart = shiftIsoDay(start, -days)
  const setup = campaignTag
    ? `Pass metadata[utm_campaign]=${campaignTag} on Stripe Checkout or PaymentIntent to attribute exact orders and revenue to this campaign.`
    : undefined
  if (isDemoBusiness(businessId)) {
    const demo = demoRevenue(days <= 7 ? 7 : days <= 28 ? 28 : 90)
    return {
      status: "READ",
      provider: "stripe",
      accountName: demo.accountName,
      livemode: demo.livemode,
      campaignTag,
      attributionSetup: setup,
      attributed: campaignTag ? { start, end, totals: { daily: [], byCurrency: [], payingCustomers: 0, newCustomers: null, truncated: false } } : undefined,
      current: { start, end, totals: demo.current.totals },
      previous: { start: prevStart, end: prevEnd, totals: demo.previous.totals },
    } as const
  }
  const c = yield* active(accountId, businessId)
  if (!c) return { status: "NOT_CONNECTED", campaignTag } as const
  if (c.status !== "ACTIVE" || !c.ciphertext) return { status: "UNAVAILABLE", reason: "RevenueKeyRefused", campaignTag } as const
  const { stripe, cipher } = yield* stripeOf
  const key = cipher.decrypt(c.ciphertext, `revenue:${c.id}:key`)
  if (!key) return { status: "UNAVAILABLE", reason: "RevenueKeyRefused", campaignTag } as const
  const read = yield* call(() => Promise.all([
    campaignTag
      ? stripeCampaignRevenue(stripe, key, { start, end }, campaignTag)
      : stripeRevenue(stripe, key, { start, end }).then(totals => ({ totals, attributed: undefined })),
    stripeRevenue(stripe, key, { start: prevStart, end: prevEnd }),
  ])).pipe(Effect.either)
  if (read._tag === "Left") {
    if (read.left.kind === "AUTH" || read.left.kind === "FORBIDDEN") {
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE revenue_connections SET status = 'REVOKED' WHERE id = ${c.id} AND status = 'ACTIVE'`
      return { status: "UNAVAILABLE", reason: "RevenueKeyRefused", campaignTag } as const
    }
    return { status: "UNAVAILABLE", reason: read.left.kind === "QUOTA" ? "ProviderQuota" : "ProviderUnavailable", campaignTag } as const
  }
  const [cur, previous] = read.right
  return {
    status: "READ",
    provider: "stripe",
    accountName: c.displayName,
    livemode: c.livemode,
    campaignTag,
    attributionSetup: setup,
    ...(cur.attributed ? { attributed: { start, end, totals: cur.attributed } } : {}),
    current: { start, end, totals: cur.totals },
    previous: { start: prevStart, end: prevEnd, totals: previous },
  } as const
}).pipe(
  Effect.catchAll(e => Effect.succeed({ status: "UNAVAILABLE", reason: e instanceof AdsRefused ? e.reason : "ProviderUnavailable", campaignTag } as const)),
  Effect.catchAllDefect(() => Effect.succeed({ status: "NOT_CONNECTED", campaignTag } as const)),
)

/** A health check of the business's Stripe key; a refused key is marked so the person reconnects. */
export const checkStripe = (accountId: string, businessId: string) => Effect.gen(function*() {
  const c = yield* active(accountId, businessId)
  if (!c) return yield* refuse("RevenueNotConnected")
  if (c.status !== "ACTIVE" || !c.ciphertext) return yield* refuse("RevenueKeyRefused")
  const { stripe, cipher } = yield* stripeOf
  const key = cipher.decrypt(c.ciphertext, `revenue:${c.id}:key`)
  if (!key) return yield* refuse("RevenueKeyRefused")
  const probe = yield* call(() => stripeProbe(stripe, key)).pipe(Effect.either)
  if (probe._tag === "Right") return
  if (probe.left.kind === "AUTH" || probe.left.kind === "FORBIDDEN") {
    const sql = yield* SqlClient.SqlClient
    yield* sql`UPDATE revenue_connections SET status = 'REVOKED' WHERE id = ${c.id} AND status = 'ACTIVE'`
    return yield* refuse("RevenueKeyRefused")
  }
  return yield* refuse(probe.left.kind === "QUOTA" ? "ProviderQuota" : "ProviderUnavailable")
})

const STATUS: Readonly<Record<string, number>> = { InvalidRequest: 422, RevenueNotConfigured: 503, ProviderUnavailable: 503, ProviderQuota: 503 }
const failure = (e: unknown) => {
  if (e instanceof AdsRefused) return json(STATUS[e.reason] ?? (e.reason.endsWith("NotFound") ? 404 : 409), { _tag: "RevenueRefused", reason: e.reason }, PRIVATE)
  if (typeof e === "object" && e !== null && "_tag" in e && e._tag === "NotAuthenticated") return json(401, { _tag: "NotAuthenticated" }, PRIVATE)
  return json(500, { _tag: "RevenueRequestFailed" }, PRIVATE)
}

export const revenueApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  const business = <E, R>(run: (session: Session, businessId: string) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    operator(session => Effect.gen(function*() {
      const { params } = yield* HttpRouter.RouteContext
      const businessId = params["id"] ?? ""
      if (decodeRouteId(businessId)._tag === "Left") return yield* refuse("InvalidRequest")
      if (!(yield* (yield* BusinessRepository).getScoped(session.accountId, businessId))) return yield* refuse("BusinessNotFound")
      return yield* run(session, businessId)
    })).pipe(Effect.catchAll(failure))
  const base = "/api/revenue/clients/:id"
  return HttpRouter.empty.pipe(
    HttpRouter.get(base, business((session, businessId) => Effect.gen(function*() {
      const config = yield* adsConfig
      const c = yield* active(session.accountId, businessId)
      const { ciphertext: _c, ...connection } = c ?? { ciphertext: null }
      return yield* json(200, { configured: config.stripe.configured, connection: c ? connection : null }, PRIVATE)
    }))),
    HttpRouter.post(`${base}/stripe`, business((session, businessId) => Effect.gen(function*() {
      const input = decode(ConnectStripe, yield* readJson)
      if (!input) return yield* refuse("InvalidRequest")
      const kind = stripeKeyKind(input.key)
      // A full secret key could charge and refund: never kept, never used.
      if (!kind.ok) return yield* refuse(kind.reason === "SECRET_KEY" ? "SecretKeyRefused" : "NotARestrictedKey")
      const { stripe, cipher } = yield* stripeOf
      const key = input.key.trim()
      // The key must work and be allowed to read charges before it is kept.
      const probe = yield* call(() => stripeRevenue(stripe, key, adWindows(Date.now(), 7).current)).pipe(Effect.either)
      if (probe._tag === "Left") return yield* refuse(probe.left.kind === "AUTH" ? "KeyInvalid" : probe.left.kind === "FORBIDDEN" ? "KeyCannotReadCharges" : "ProviderUnavailable")
      const account = yield* call(() => stripeAccount(stripe, key)).pipe(Effect.orElseSucceed(() => ({ id: null, name: null })))
      const id = randomUUID()
      const sql = yield* SqlClient.SqlClient
      yield* sql.withTransaction(Effect.gen(function*() {
        yield* sql`UPDATE revenue_connections SET status = 'DISCONNECTED', key_ciphertext = NULL, disconnected_at = now()
          WHERE account_id = ${session.accountId} AND business_id = ${businessId} AND provider = 'stripe' AND status <> 'DISCONNECTED'`
        yield* sql`INSERT INTO revenue_connections(id, account_id, business_id, provider, external_account, display_name, livemode, key_ciphertext, key_last4, connected_by_user_id)
          VALUES (${id}, ${session.accountId}, ${businessId}, 'stripe', ${account.id}, ${(account.name ?? "Stripe account").slice(0, 200)}, ${kind.livemode},
            ${cipher.encrypt(key, `revenue:${id}:key`)}, ${kind.last4}, ${session.userId})`
      }))
      const { ciphertext: _c, ...connection } = (yield* active(session.accountId, businessId))!
      return yield* json(200, { connection }, PRIVATE)
    }))),
    HttpRouter.post(`${base}/stripe/disconnect`, business((session, businessId) => Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE revenue_connections SET status = 'DISCONNECTED', key_ciphertext = NULL, disconnected_at = now()
        WHERE account_id = ${session.accountId} AND business_id = ${businessId} AND provider = 'stripe' AND status <> 'DISCONNECTED'`
      return yield* json(200, { disconnected: true }, PRIVATE)
    }))),
    HttpRouter.get(`${base}/performance`, business((session, businessId) => Effect.gen(function*() {
      const request = yield* HttpServerRequest.HttpServerRequest
      const raw = Number(new URL(request.url, "http://localhost").searchParams.get("days") ?? 28)
      const days = AD_PERFORMANCE_DAYS.find(d => d === raw)
      if (!days) return yield* refuse("InvalidRequest")
      return yield* json(200, { revenue: yield* revenuePerformance(session.accountId, businessId, days) }, PRIVATE)
    }))),
  )
}
