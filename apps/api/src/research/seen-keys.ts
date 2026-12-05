// What a repeated research run has already shown a business, per scope (a
// buying-signal list, a followed topic), so later runs can mark what is new.
import { SqlClient } from "@effect/sql"
import { Effect } from "effect"
import type { ToolContext } from "../agent-registry.js"

/** Records every key under a scope; returns the keys never recorded before, and whether the scope was empty. */
export const rememberKeys = (ctx: ToolContext, scope: string, keys: ReadonlyArray<string>) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const before = Number((yield* sql`SELECT count(*)::int AS n FROM research_seen_keys WHERE business_id = ${ctx.businessId} AND scope = ${scope}`)[0]?.["n"] ?? 0)
  const fresh = new Set<string>()
  const unique = [...new Set(keys)]
  for (let k = 0; k < unique.length; k += 200) {
    const chunk = unique.slice(k, k + 200)
    const rows = yield* sql`INSERT INTO research_seen_keys ${sql.insert(chunk.map(key => ({ account_id: ctx.accountId, business_id: ctx.businessId, scope, key })))}
      ON CONFLICT (business_id, scope, key) DO UPDATE SET last_seen_at = now() RETURNING key, (xmax = 0) AS inserted`
    for (const r of rows) if (r["inserted"] === true) fresh.add(String(r["key"]))
  }
  return { fresh, baseline: before === 0 }
})

/** Keys already recorded under a scope, among the given ones. */
export const seenKeys = (ctx: ToolContext, scope: string, keys: ReadonlyArray<string>) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  if (!keys.length) return new Set<string>()
  const rows = yield* sql`SELECT key FROM research_seen_keys WHERE business_id = ${ctx.businessId} AND scope = ${scope} AND key IN ${sql.in([...new Set(keys)])}`
  return new Set(rows.map(r => String(r["key"])))
})
