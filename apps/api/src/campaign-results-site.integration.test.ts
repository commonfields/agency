import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Effect, Layer, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { AuthRepositoryLive, RecordRepositoryLive } from "@openrecord/db"
import pg from "pg"
import { RepoLayers } from "./router.js"
import { draftMarketingCampaign } from "./campaign-agent.js"
import { dispatchCampaignResults } from "./campaign-results.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip
suite("campaign results for a site-first campaign (disposable PostgreSQL)", () => {
  let pool: pg.Pool
  const repos = Layer.mergeAll(AuthRepositoryLive, RecordRepositoryLive, RepoLayers.BusinessRepositoryLive)
    .pipe(Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })))
  beforeAll(() => { pool = new pg.Pool({ connectionString: url }) })
  afterAll(async () => { await pool.end() })
  it("reports website deliverables and connection state with no hosted page", async () => {
    const accountId = String((await pool.query("INSERT INTO accounts(name) VALUES('TEST attr') RETURNING id")).rows[0].id)
    const userId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id", [`attr-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    const businessId = String((await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST') RETURNING id", [accountId])).rows[0].id)
    const ctx = { accountId, userId, businessId }
    const campaignId = String((await Effect.runPromise(draftMarketingCampaign(ctx, { title: "Launch", deliverables: [{ title: "Page", channel: "WEBSITE", content: "Draft" }, { title: "LinkedIn post", channel: "SOCIAL", content: "Draft" }] }).pipe(Effect.provide(repos)))).data.campaignId)
    const out = (await Effect.runPromise(dispatchCampaignResults(ctx as never, "read_campaign_results", { campaignId }).pipe(Effect.provide(repos)))).data as Record<string, any>
    expect(out["pages"]).toEqual([])
    expect(out["site"]).toMatchObject({ runStatus: null, deliverables: [] })
    // No destination yet, so no tagged links; with one, each post or email gets its own.
    expect(out["tracking"]).toMatchObject({ destination: null, links: [] })
    expect(out["traffic"]).toMatchObject({ status: "NOT_CONNECTED" })
    await pool.query(`UPDATE marketing_campaigns SET brief=jsonb_set(brief,'{distribution}',$2::jsonb) WHERE id=$1`, [campaignId, JSON.stringify({ primaryChannel: "LinkedIn", rationale: "", motion: "OWNED", funnelStage: "CONVERSION", destination: "https://launch.test/offer", cadence: "", budget: "", trackingPlan: "", conversionEvent: "" })])
    const tagged = (await Effect.runPromise(dispatchCampaignResults(ctx as never, "read_campaign_results", { campaignId }).pipe(Effect.provide(repos)))).data as Record<string, any>
    expect(tagged["tracking"]["links"]).toEqual([expect.objectContaining({ channel: "SOCIAL", url: expect.stringContaining("https://launch.test/offer?utm_source=linkedin&utm_medium=social&utm_campaign=or-") })])
    expect(out["connections"]).toMatchObject({ ga4: "NOT_CONNECTED", stripe: "NOT_CONNECTED" })
    expect(out["limitations"].length).toBeGreaterThan(0)
  })
})