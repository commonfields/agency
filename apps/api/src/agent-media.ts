// The bytes behind uploaded files, for a model called directly or the bridge.
// Kept apart from the upload routes so the job store can use it without a cycle.
import { SqlClient } from "@effect/sql"
import { Effect, Schema } from "effect"
import { AgentMediaRef as MediaReference } from "@openrecord/contracts"
import type { AgentMediaData, AgentMediaRef, MediaType } from "@openrecord/contracts"

/** The bytes behind references, for the hosted model or the bridge; bounded by the message limit. */
export const mediaBytes = (scope: { accountId: string; businessId: string; userId: string }, uploads: ReadonlyArray<string>) => Effect.gen(function*() {
  if (!uploads.length) return new Map<string, AgentMediaData>()
  const sql = yield* SqlClient.SqlClient
  if(new Set(uploads).size>20)return yield* Effect.fail(new Error("Too many media references"))
  const rows = yield* sql`SELECT id, mime_type, bytes FROM agent_uploads WHERE id IN ${sql.in([...new Set(uploads)])} AND account_id = ${scope.accountId} AND business_id = ${scope.businessId} AND user_id=${scope.userId} AND expires_at>now()`
  if(rows.reduce((sum,row)=>sum+Buffer.byteLength(row["bytes"] as Uint8Array),0)>20*1024*1024)return yield* Effect.fail(new Error("Media exceeds the message limit"))
  return new Map(rows.map(r => [String(r["id"]), { mimeType: String(r["mime_type"]) as MediaType, data: Buffer.from(r["bytes"] as Uint8Array).toString("base64") }]))
})

/** Model input with each file reference replaced by its bytes, for a model called directly. */
export const inlineMedia = <C extends { readonly parts: ReadonlyArray<unknown> }>(contents: ReadonlyArray<C>, bytes: ReadonlyMap<string, AgentMediaData>): C[] =>
  contents.map(c => ({ ...c, parts: c.parts.map(p => {
    const ref = typeof p === "object" && p !== null && "media" in p ? (p as { media: AgentMediaRef }).media : null
    const data = ref ? bytes.get(ref.upload) : undefined
    return ref ? data ? { inlineData: { ...data, name: ref.name } } : { text: `[${ref.name} could not be loaded for this step]` } : p
  }) }))

/** Only top-level, schema-validated native parts can request private bytes.
 * A reference buried in third-party tool JSON never becomes an attachment. */
export const inputMedia=(contents:ReadonlyArray<{readonly parts:ReadonlyArray<unknown>}>)=>contents.flatMap(content=>content.parts.flatMap(part=>{
 if(typeof part!=="object" || part===null || !("media" in part))return []
 const decoded=Schema.decodeUnknownEither(MediaReference)(part.media)
 return decoded._tag==="Right" ? [decoded.right] : []
}))
