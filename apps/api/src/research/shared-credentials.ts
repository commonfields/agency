import { SqlClient } from "@effect/sql"
import { Effect } from "effect"
import { adsConfig } from "../ads.js"

export const sharedCredentialContext = (accountId: string, id: string) => `shared-research:${accountId}:${id}`
/** Resolves only an explicit grant whose business and credential share an account. */
export const sharedCredentialFor = (businessId: string, provider: string, accountId?: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const row = (yield* sql`SELECT c.id,c.account_id,c.credential_ciphertext FROM research_credential_grants g
    JOIN businesses b ON b.id=g.business_id AND b.account_id=g.account_id
    JOIN shared_research_credentials c ON c.id=g.credential_id AND c.account_id=g.account_id AND c.provider=g.provider
    WHERE g.business_id=${businessId} AND g.provider=${provider} AND c.status='ACTIVE' AND (${accountId ?? null}::uuid IS NULL OR g.account_id=${accountId ?? null}::uuid)`)[0]
  const cipher = (yield* adsConfig).cipher
  return row && cipher && typeof row["credential_ciphertext"] === "string"
    ? cipher.decrypt(row["credential_ciphertext"], sharedCredentialContext(String(row["account_id"]), String(row["id"]))) : null
})
export const sharedCredentialInfo = (businessId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  return yield* sql`SELECT c.id,c.provider,c.label,c.credential_hint,c.updated_at FROM research_credential_grants g
    JOIN shared_research_credentials c ON c.id=g.credential_id AND c.account_id=g.account_id AND c.provider=g.provider
    JOIN businesses b ON b.id=g.business_id AND b.account_id=g.account_id
    WHERE g.business_id=${businessId} AND c.status='ACTIVE'`
})
