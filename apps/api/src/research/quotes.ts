import { Effect,Schema } from "effect"
import { SqlClient } from "@effect/sql"
import type { ToolContext } from "../agent-registry.js"
import type { AgentToolResult } from "../agent-tools.js"
import { ENDPOINTS } from "./endpoints/run.js"
import { provider } from "./endpoints/providers.js"
import { platformServes,priceOf,usd } from "./endpoints/metering.js"

export const ResearchQuote = Schema.Struct({ calls: Schema.Array(Schema.Struct({ capability: Schema.String.pipe(Schema.minLength(3),Schema.maxLength(100)),count: Schema.Int.pipe(Schema.between(1,10000)) })).pipe(Schema.minItems(1),Schema.maxItems(40),Schema.filter(xs => xs.reduce((s,x) => s+x.count,0) <= 10000)) })
export const quoteResearch = (ctx: ToolContext,input: typeof ResearchQuote.Type) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const connections = yield* sql`SELECT provider FROM research_connections WHERE account_id=${ctx.accountId} AND business_id=${ctx.businessId} AND status='ACTIVE'
    UNION SELECT g.provider FROM research_credential_grants g JOIN shared_research_credentials c ON c.id=g.credential_id AND c.account_id=g.account_id AND c.status='ACTIVE' WHERE g.account_id=${ctx.accountId} AND g.business_id=${ctx.businessId}`
  const connected = new Set(connections.map(r => String(r["provider"])))
  const calls = input.calls.map(call => {
    const endpoint = ENDPOINTS.find(e => e.id === call.capability),p = endpoint ? provider(endpoint.provider) : null
    if (!endpoint || !p) return { ...call,billing: "UNKNOWN_CAPABILITY",unitMicro: null,totalMicro: null }
    if (connected.has(p.id) || ["google_connection","meta_connection"].includes(p.auth.kind)) return { ...call,provider: p.name,billing: "DIRECT_PROVIDER",unitMicro: null,totalMicro: null }
    if (p.auth.kind === "none" || ("optional" in p.auth && p.auth.optional)) return { ...call,provider: p.name,billing: "PUBLIC",unitMicro: 0,totalMicro: 0 }
    const price = platformServes(endpoint,p) ? priceOf(endpoint) : null
    return { ...call,provider: p.name,billing: price === null ? "NOT_AVAILABLE" : "OPENRECORD_CREDIT",unitMicro: price,totalMicro: price === null || !Number.isSafeInteger(price*call.count) ? null : price*call.count }
  })
  const subtotal = calls.filter(c => c.billing === "OPENRECORD_CREDIT").reduce((s,c) => s+BigInt(c.totalMicro ?? 0),0n)
  const unknown = calls.some(c => c.totalMicro === null),safe = calls.filter(c => c.billing === "OPENRECORD_CREDIT").every(c => c.totalMicro !== null) && subtotal <= BigInt(Number.MAX_SAFE_INTEGER)
  return { summary: unknown ? "Partial research quote; direct-provider costs or unavailable routes remain unknown" : "Configured research-credit quote",citations: [],data: { calls,knownPlatformSubtotalMicro: safe ? Number(subtotal) : null,knownPlatformSubtotal: safe ? usd(Number(subtotal)) : null,completeTotalMicro: unknown || !safe ? null : Number(subtotal),quotedAt: new Date().toISOString(),note: "Planning snapshot only; no calls or payments performed. Direct accounts retain their own subscriptions, credit units and terms. Unknown prices are never zero. Configured OpenRecord prices can differ from vendor fees; no universal price or zero-markup claim is made. Recheck current rates and business budget before execution." } } satisfies AgentToolResult
})
