// Drop-in 1-line first-party attribution script & event ingestion.
//
// Any business drops one tag on their site:
//   <script defer src="https://<api>/api/t/<businessId>.js"></script>
//
// It automatically:
//   1. Captures utm_campaign / utm_source / utm_medium / utm_content into
//      localStorage + first-party cookie (30-day TTL).
//   2. Sends lightweight page_view and form conversion beacons to POST /api/t/event.
//   3. Injects hidden utm_campaign / or_campaign inputs into every <form>.
//   4. Appends client_reference_id=<campaignTag> to Stripe Payment Links
//      (buy.stripe.com) so Stripe orders attribute back to the campaign with
//      zero custom engineering work.
import { createHash } from "node:crypto"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { decodeRouteId } from "@openrecord/contracts"
import { Effect, Schema } from "effect"
import { json, readJson } from "./record-routes.js"

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "cache-control": "no-store",
}

const EventInput = Schema.Struct({
  businessId: Schema.UUID,
  campaignTag: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(80)),
  eventKind: Schema.Literal("PAGE_VIEW", "CONVERSION"),
  utmSource: Schema.optional(Schema.String.pipe(Schema.maxLength(100))),
  utmMedium: Schema.optional(Schema.String.pipe(Schema.maxLength(100))),
  utmContent: Schema.optional(Schema.String.pipe(Schema.maxLength(120))),
  pageUrl: Schema.optional(Schema.String.pipe(Schema.maxLength(2000))),
  visitorId: Schema.optional(Schema.String.pipe(Schema.maxLength(80))),
})

export interface ScriptAttributionSummary {
  readonly campaignTag: string
  readonly snippet: string
  readonly pageViews: number
  readonly uniqueVisitors: number
  readonly conversions: number
  readonly firstSeenAt: string | null
  readonly daysActive: number
  readonly bySource: ReadonlyArray<{ readonly source: string; readonly pageViews: number; readonly conversions: number }>
}

export const attributionSnippet = (businessId: string, apiOrigin?: string): string => {
  const base = (apiOrigin ?? process.env["PUBLIC_API_BASE_URL"] ?? process.env["APP_BASE_URL"] ?? "http://localhost:3001").replace(/\/+$/, "")
  return `<script defer src="${base}/api/t/${businessId}.js"></script>`
}

/** Generates the tiny (<3 KB) zero-dependency first-party attribution script for one business. */
export const renderAttributionScript = (businessId: string, apiOrigin: string): string => {
  const endpoint = `${apiOrigin.replace(/\/+$/, "")}/api/t/event`
  return `(function(){
var B=${JSON.stringify(businessId)},E=${JSON.stringify(endpoint)},K="or_attr_v1",V="or_vid_v1";
function uid(){try{var v=localStorage.getItem(V);if(v)return v;v="v"+Math.random().toString(36).slice(2)+Date.now().toString(36);localStorage.setItem(V,v);return v}catch(e){return"anon"}}
function read(){try{var s=localStorage.getItem(K);if(!s)return null;var o=JSON.parse(s);if(o&&o.exp>Date.now())return o}catch(e){}return null}
function save(o){o.exp=Date.now()+30*864e5;try{localStorage.setItem(K,JSON.stringify(o));document.cookie="or_campaign="+encodeURIComponent(o.c)+";path=/;max-age=2592000;SameSite=Lax"}catch(e){}}
function capture(){var q=new URLSearchParams(location.search),c=q.get("utm_campaign")||q.get("or_campaign");if(c){var o={c:c.slice(0,80),s:(q.get("utm_source")||"").slice(0,100),m:(q.get("utm_medium")||"").slice(0,100),t:(q.get("utm_content")||"").slice(0,120)};save(o);return o}return read()}
function send(kind,a){if(!a||!a.c)return;var p=JSON.stringify({businessId:B,campaignTag:a.c,eventKind:kind,utmSource:a.s||"",utmMedium:a.m||"",utmContent:a.t||"",pageUrl:location.href.slice(0,2000),visitorId:uid()});if(navigator.sendBeacon){navigator.sendBeacon(E,new Blob([p],{type:"application/json"}))}else{fetch(E,{method:"POST",headers:{"content-type":"application/json"},body:p,keepalive:true}).catch(function(){})}}
function tagForms(a){if(!a||!a.c)return;document.querySelectorAll("form").forEach(function(f){[["or_campaign",a.c],["utm_campaign",a.c],["utm_source",a.s||""],["utm_medium",a.m||""]].forEach(function(kv){if(!kv[1]||f.querySelector('input[name="'+kv[0]+'"]'))return;var i=document.createElement("input");i.type="hidden";i.name=kv[0];i.value=kv[1];f.appendChild(i)});if(!f.__orBound){f.__orBound=1;f.addEventListener("submit",function(){send("CONVERSION",a)})}})}
function tagStripe(a){if(!a||!a.c)return;document.querySelectorAll('a[href*="buy.stripe.com"]').forEach(function(el){try{var u=new URL(el.href);if(!u.searchParams.get("client_reference_id")){u.searchParams.set("client_reference_id",a.c);el.href=u.toString()}}catch(e){}})}
var a=capture();
window.openrecord={campaignTag:function(){var x=read();return x?x.c:null},stripeMetadata:function(){var x=read();return x?{utm_campaign:x.c,utm_source:x.s||"",utm_medium:x.m||""}:{}},trackConversion:function(){send("CONVERSION",read())}};
if(a){send("PAGE_VIEW",a);var wire=function(){tagForms(a);tagStripe(a)};if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",wire)}else{wire()}}
})();\n`
}

export const readScriptAttribution = (
  businessId: string,
  campaignTag: string,
): Effect.Effect<ScriptAttributionSummary, never, SqlClient.SqlClient> => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const agg = (yield* sql`SELECT
      count(*) FILTER (WHERE event_kind = 'PAGE_VIEW')::int AS page_views,
      count(DISTINCT visitor_hash) FILTER (WHERE event_kind = 'PAGE_VIEW')::int AS unique_visitors,
      count(*) FILTER (WHERE event_kind = 'CONVERSION')::int AS conversions,
      min(created_at) AS first_seen_at
    FROM campaign_attribution_events
    WHERE business_id = ${businessId} AND campaign_tag = ${campaignTag}`)[0]
  const sources = yield* sql`SELECT
      CASE WHEN utm_source = '' THEN 'direct' ELSE utm_source END AS source,
      count(*) FILTER (WHERE event_kind = 'PAGE_VIEW')::int AS page_views,
      count(*) FILTER (WHERE event_kind = 'CONVERSION')::int AS conversions
    FROM campaign_attribution_events
    WHERE business_id = ${businessId} AND campaign_tag = ${campaignTag}
    GROUP BY 1 ORDER BY page_views DESC LIMIT 12`
  const firstSeen = agg?.["first_seen_at"] ? new Date(agg["first_seen_at"] as string | Date) : null
  const daysActive = firstSeen ? Math.max(1, Math.floor((Date.now() - firstSeen.getTime()) / 86_400_000) + 1) : 0
  return {
    campaignTag,
    snippet: attributionSnippet(businessId),
    pageViews: Number(agg?.["page_views"] ?? 0),
    uniqueVisitors: Number(agg?.["unique_visitors"] ?? 0),
    conversions: Number(agg?.["conversions"] ?? 0),
    firstSeenAt: firstSeen ? firstSeen.toISOString() : null,
    daysActive,
    bySource: sources.map(r => ({
      source: String(r["source"]),
      pageViews: Number(r["page_views"]),
      conversions: Number(r["conversions"]),
    })),
  }
}).pipe(Effect.catchAll(() => Effect.succeed({
  campaignTag,
  snippet: attributionSnippet(businessId),
  pageViews: 0,
  uniqueVisitors: 0,
  conversions: 0,
  firstSeenAt: null,
  daysActive: 0,
  bySource: [],
})))

export const campaignAttributionApi = () => HttpRouter.empty.pipe(
  HttpRouter.get("/api/t/:script", Effect.gen(function*() {
    const { params } = yield* HttpRouter.RouteContext
    const req = yield* HttpServerRequest.HttpServerRequest
    const raw = (params["script"] ?? "").replace(/\.js$/, "")
    if (decodeRouteId(raw)._tag === "Left") return yield* json(404, { _tag: "NotFound" }, CORS)
    const host = req.headers["host"] ?? "localhost:3001"
    const proto = req.headers["x-forwarded-proto"] ?? "http"
    const origin = process.env["PUBLIC_API_BASE_URL"] ?? `${proto}://${host}`
    return yield* HttpServerResponse.text(renderAttributionScript(raw, origin), {
      status: 200,
      headers: { ...CORS, "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=300" },
    })
  })),
  HttpRouter.options("/api/t/event", Effect.succeed(HttpServerResponse.empty({ status: 204, headers: CORS }))),
  HttpRouter.post("/api/t/event", Effect.gen(function*() {
    const body = yield* readJson
    const parsed = Schema.decodeUnknownEither(EventInput)(body)
    if (parsed._tag === "Left") return yield* json(422, { _tag: "InvalidRequest" }, CORS)
    const input = parsed.right
    const sql = yield* SqlClient.SqlClient
    const exists = (yield* sql`SELECT 1 FROM businesses WHERE id = ${input.businessId}`)[0]
    if (!exists) return yield* json(404, { _tag: "NotFound" }, CORS)
    const visitorHash = createHash("sha256").update(`${input.businessId}:${input.visitorId ?? "anon"}`).digest("hex").slice(0, 32)
    yield* sql`INSERT INTO campaign_attribution_events(business_id, campaign_tag, event_kind, utm_source, utm_medium, utm_content, page_url, visitor_hash)
      VALUES (${input.businessId}, ${input.campaignTag.trim()}, ${input.eventKind}, ${(input.utmSource ?? "").trim()}, ${(input.utmMedium ?? "").trim()}, ${(input.utmContent ?? "").trim()}, ${(input.pageUrl ?? "").trim()}, ${visitorHash})`
    return yield* json(202, { ok: true }, CORS)
  }).pipe(Effect.catchAll(() => json(503, { _tag: "AttributionUnavailable" }, CORS)))),
)
