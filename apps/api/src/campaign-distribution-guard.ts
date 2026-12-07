import { SqlClient } from "@effect/sql"
import { Effect } from "effect"

/** Called inside the approval/write-claim transaction. Edits serialize on these same rows. */
export const campaignDistributionCurrent = (accountId: string, businessId: string, actionId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  yield* sql`SELECT c.id FROM marketing_campaign_social_deliveries d
    JOIN marketing_campaign_runs r ON r.id=d.run_id AND r.business_id=d.business_id
    JOIN marketing_campaigns c ON c.id=r.campaign_id AND c.business_id=r.business_id
    JOIN campaign_artifact_bindings b ON b.id=d.artifact_binding_id
    JOIN agent_artifacts a ON a.id=b.artifact_id
    JOIN account_actions act ON act.id=d.account_action_id
    WHERE d.account_action_id=${actionId} AND d.business_id=${businessId} AND act.account_id=${accountId}
    FOR UPDATE OF c,r,a`
  return (yield* sql`SELECT campaign_social_delivery_current(${actionId}::uuid) AS current`)[0]?.["current"] === true
})
