import { createHash, randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { HttpApp, HttpRouter } from "@effect/platform"
import { Effect, Layer, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import { AcquisitionRepositoryLive, AgentProposalRepositoryLive, AuthRepositoryLive, DiscoveryScopeRepositoryLive, FactRepositoryLive, ProductReadRepositoryLive, QuestionRepositoryLive, RecordRepositoryLive, SetupRepositoryLive } from "@openrecord/db"
import pg from "pg"
import { RepoLayers, requireSession } from "./router.js"
import { growthApi } from "./growth-routes.js"
import { growthMeasurementApi } from "./growth-measurement-routes.js"
import { draftMarketingCampaign } from "./campaign-agent.js"
import { dispatchCampaignRun } from "./campaign-engine.js"
import { dispatchCampaignResults } from "./campaign-results.js"
import { dispatchExperimentLedger, formatExperimentLedger, readExperimentLedger } from "./experiment-ledger.js"
import { readCampaignOutcome } from "./campaign-outcome.js"
import { campaignAttributionApi, readScriptAttribution, renderAttributionScript } from "./campaign-attribution.js"
import { approveCampaignBundle, readCampaignBundle } from "./campaign-bundle.js"
import { buildWeeklyGrowthBrief } from "./weekly-growth-loop.js"
import { stripeCampaignRevenue } from "@openrecord/ads"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip

suite("experiment ledger moat + GitHub campaign outcome + Stripe revenue reading", () => {
  let pool: pg.Pool
  const repos = Layer.mergeAll(
    AuthRepositoryLive, RecordRepositoryLive, AcquisitionRepositoryLive,
    RepoLayers.GrowthRepositoriesLive, RepoLayers.GrowthMeasurementRepositoryLive, RepoLayers.BusinessRepositoryLive,
    AgentProposalRepositoryLive, DiscoveryScopeRepositoryLive, FactRepositoryLive, ProductReadRepositoryLive, QuestionRepositoryLive, SetupRepositoryLive,
  ).pipe(Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })))
  const session = <A, E, R>(run: (s: import("@openrecord/db").Session) => Effect.Effect<A, E, R>) => Effect.flatMap(requireSession, ({ session: s }) => run(s))
  const web = HttpApp.toWebHandlerLayer(HttpRouter.concat(growthApi(session), growthMeasurementApi(session)), repos)

  beforeAll(() => { pool = new pg.Pool({ connectionString: url }) })
  afterAll(async () => { await web.dispose(); await pool.end() })

  it("aggregates decided campaign reviews into a structured Experiment Ledger and formats prompt context", async () => {
    const accountId = String((await pool.query("INSERT INTO accounts(name) VALUES('TEST ledger') RETURNING id")).rows[0].id)
    const userId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id", [`ledger-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    const businessId = String((await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST ledger') RETURNING id", [accountId])).rows[0].id)
    const ctx = { accountId, userId, businessId }

    const c1 = String((await Effect.runPromise(draftMarketingCampaign(ctx, {
      title: "Comparison landing page",
      hypothesis: "Direct comparison page converts evaluators",
      deliverables: [{ title: "Landing page", channel: "WEBSITE", content: "Draft" }],
    }).pipe(Effect.provide(repos)))).data.campaignId)
    await pool.query(`UPDATE marketing_campaigns SET brief=jsonb_set(brief,'{distribution}',$2::jsonb) WHERE id=$1`, [
      c1, JSON.stringify({ primaryChannel: "LinkedIn", rationale: "", motion: "OWNED", funnelStage: "CONVERSION", destination: "https://example.test/compare", cadence: "", budget: "", trackingPlan: "", conversionEvent: "" }),
    ])

    const c2 = String((await Effect.runPromise(draftMarketingCampaign(ctx, {
      title: "Generic newsletter blast",
      hypothesis: "Weekly roundup drives signups",
      deliverables: [{ title: "Email", channel: "EMAIL", content: "Draft" }],
    }).pipe(Effect.provide(repos)))).data.campaignId)

    // Verify campaign results includes revenue status cleanly
    const results = (await Effect.runPromise(dispatchCampaignResults(ctx, "read_campaign_results", { campaignId: c1 }).pipe(Effect.provide(repos)))).data as Record<string, unknown>
    expect(results["revenue"]).toMatchObject({ status: "NOT_CONNECTED" })

    const ev1 = {
      totals: { views: 240, inquiries: 18 },
      traffic: { status: "READ", sessions: 210, keyEvents: 14 },
      revenue: {
        status: "READ",
        attributed: { totals: { byCurrency: [{ currency: "USD", orders: 4, net: 1200 }], payingCustomers: 4 } },
        current: { totals: { byCurrency: [{ currency: "USD", orders: 6, net: 1800 }], payingCustomers: 6 } },
        previous: { totals: { byCurrency: [{ currency: "USD", orders: 2, net: 600 }], payingCustomers: 2 } },
      },
    }
    const ev2 = { totals: { views: 150, inquiries: 1 }, traffic: { status: "NOT_CONNECTED" }, revenue: { status: "NOT_CONNECTED" } }

    await pool.query(`INSERT INTO campaign_reviews(business_id,campaign_id,verdict,summary,next_hypothesis,next_change,evidence,evidence_sufficient,status,proposed_by_user_id,decided_by_user_id,decided_at,request_key)
      VALUES ($1,$2,'KEEP','Strong evaluator conversion from comparison page','Pricing FAQ improves close rate','Add pricing objection block',$3::jsonb,true,'APPROVED',$4,$4,now(),$5)`,
      [businessId, c1, JSON.stringify(ev1), userId, createHash("sha256").update(randomUUID()).digest("hex")])
    await pool.query(`INSERT INTO campaign_reviews(business_id,campaign_id,verdict,summary,next_hypothesis,next_change,evidence,evidence_sufficient,status,proposed_by_user_id,decided_by_user_id,decided_at,request_key)
      VALUES ($1,$2,'STOP','Generic roundup did not convert','','',$3::jsonb,true,'APPROVED',$4,$4,now()-interval '1 day',$5)`,
      [businessId, c2, JSON.stringify(ev2), userId, createHash("sha256").update(randomUUID()).digest("hex")])

    const ledger = await Effect.runPromise(readExperimentLedger(accountId, businessId).pipe(Effect.provide(repos)))
    expect(ledger.summary.totalDecided).toBe(2)
    expect(ledger.summary.kept).toBe(1)
    expect(ledger.summary.stopped).toBe(1)
    expect(ledger.summary.winRate).toBe(0.5)
    expect(ledger.experiments[0]?.evidence).toMatchObject({
      views: 240,
      inquiries: 18,
      ga4Sessions: 210,
      ga4KeyEvents: 14,
      stripeCurrentOrders: 6,
      stripePreviousOrders: 2,
      stripePayingCustomers: 6,
      stripeAttributedOrders: 4,
      stripeAttributedRevenue: "USD 1,200",
    })

    const formatted = formatExperimentLedger(ledger)
    expect(formatted).toContain("Verified Experiment Ledger (2 decided: 1 KEEP, 0 CHANGE, 1 STOP")
    expect(formatted).toContain("210 GA4 sessions")
    expect(formatted).toContain("4 tagged Stripe orders (USD 1,200)")

    const toolRes = await Effect.runPromise(dispatchExperimentLedger(ctx, { verdict: "KEEP" }).pipe(Effect.provide(repos)))
    expect(toolRes.data.experiments).toHaveLength(1)
    expect(toolRes.data.experiments[0]?.verdict).toBe("KEEP")
  })

  it("tracks GitHub campaign deliveries in readCampaignOutcome instead of leaving them AWAITING_DELIVERY", async () => {
    const accountId = String((await pool.query("INSERT INTO accounts(name) VALUES('TEST gh outcome') RETURNING id")).rows[0].id)
    const userId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id", [`gho-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    const cookie = String((await pool.query("INSERT INTO sessions(id,account_id,user_id,expires_at,token_digest) SELECT u,$1::uuid,$2::uuid,now()+interval '1 hour',encode(sha256(convert_to(u::text,'UTF8')),'hex') FROM gen_random_uuid() u RETURNING id", [accountId, userId])).rows[0].id)
    const call = async <T>(path: string, body: unknown): Promise<T> => {
      const res = await web.handler(new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `or_session=${cookie}` },
        body: JSON.stringify(body),
      }))
      if (res.status !== 200) throw new Error(`${res.status} ${await res.text()}`)
      return await res.json() as T
    }
    const product = await call<{ profile: { businessId: string; primaryGoal: { id: string } } }>("/api/growth/products", {
      name: "TEST GH product", websiteUrl: "https://acme.test", engagement: "DOGFOOD", category: "Software", audience: "Teams", valueProposition: "Help teams",
      goalStatement: "Grow signups", idempotencyKey: randomUUID(),
      metric: { conversionKind: "SIGNUP", label: "Signups", sourceKind: "GA4_AGGREGATE_EXPORT", sourceIdentity: "Test", eventName: "signup", countingSemantics: "EVENT_COUNT", unit: "COUNT", currency: null, reportingTimeZone: "UTC", propertyRef: "Test" },
    })
    const businessId = product.profile.businessId
    const goalId = product.profile.primaryGoal.id
    const opp = await call<{ opportunity: { id: string } }>(`/api/growth/clients/${businessId}/opportunities`, {
      goalId, title: "TEST GH page", problemStatement: "Noindex blocks indexing", audience: "Teams", buyerIntent: "Evaluate", targetUrl: null,
      source: "TEST", proposedChange: "Remove noindex", expectedMechanism: "Indexing", assumptions: "Crawled", uncertainty: "Unmeasured",
      baselineAvailability: "UNKNOWN", ownerUserId: userId, initialStatus: "PROPOSED", idempotencyKey: randomUUID(), evidence: [{ type: "OPERATOR_HYPOTHESIS", note: "TEST" }],
    })
    const oppId = opp.opportunity.id
    await call(`/api/growth/clients/${businessId}/opportunities/${oppId}/approve`, {
      expectedStatus: "PROPOSED", expectedRevision: 1, idempotencyKey: randomUUID(), reason: "Approved",
    })
    const planRes = await call<{ plan: { plan: { id: string } } }>(`/api/growth/clients/${businessId}/opportunities/${oppId}/measurement-plan`, {
      baselineStart: "2026-01-01", baselineEnd: "2026-01-07", observationStart: "2026-01-08", observationEnd: "2026-01-14", idempotencyKey: randomUUID(),
    })
    const planId = planRes.plan.plan.id

    const siteTargetId = String((await pool.query(`INSERT INTO site_targets(business_id,root_url,canonical_origin,path_prefix)
      VALUES ($1,'https://acme.test','https://acme.test','/') RETURNING id`, [businessId])).rows[0].id)
    const execTargetId = String((await pool.query(`INSERT INTO growth_execution_targets(business_id,provider,owner,repository,base_branch,site_target_id,allowed_paths,created_by_user_id,request_key)
      VALUES ($1,'GITHUB','acme','site','main',$2,ARRAY['index.html'],$3,$4) RETURNING id`, [businessId, siteTargetId, userId, randomUUID()])).rows[0].id)

    const patchSha = "a".repeat(64)
    const opId = randomUUID()
    const tx = await pool.connect()
    try {
      await tx.query("BEGIN")
      await tx.query(`INSERT INTO growth_execution_operations(
          id,business_id,opportunity_id,target_id,action_kind,file_path,live_url,base_branch,
          base_commit_sha,base_blob_sha,after_blob_sha,before_sha256,after_sha256,patch_sha256,
          after_content,diff,rationale,proposed_by,created_by_user_id,request_key,request_fingerprint)
        VALUES ($1,$2,$3,$4,'REMOVE_NOINDEX_META','index.html','https://acme.test/index.html','main',
          $5,$5,$6,$7,$8,$9,'<html></html>','diff','Remove noindex','ASSISTANT',$10,$11,$7)`,
        [opId, businessId, oppId, execTargetId, "1".repeat(40), "2".repeat(40), "b".repeat(64), "c".repeat(64), patchSha, userId, randomUUID()])
      await tx.query(`INSERT INTO growth_execution_events(operation_id,business_id,revision,state,actor,user_id,reason)
        VALUES ($1,$2,1,'PREPARED','ASSISTANT',$3,'Prepared')`, [opId, businessId, userId])
      await tx.query("COMMIT")
    } finally {
      tx.release()
    }

    const ctx = { accountId, userId, businessId, origin: { provider: "fixture", model: "fixture-model-1" } }
    const campaignId = String((await Effect.runPromise(draftMarketingCampaign(ctx, {
      title: "GH Campaign",
      deliverables: [{ title: "Fix index", channel: "WEBSITE", content: "Remove noindex meta" }],
    }).pipe(Effect.provide(repos)))).data.campaignId)
    const runId = String((await Effect.runPromise(dispatchCampaignRun(ctx, "record_campaign_run", { campaignId }).pipe(Effect.provide(repos)))).data.runs[0]!.id)
    const taskId = String((await pool.query("SELECT brief->'tasks'->0->>'id' AS id FROM marketing_campaigns WHERE id=$1", [campaignId])).rows[0].id)

    await pool.query(`INSERT INTO marketing_campaign_measurement_bindings(business_id,campaign_id,run_id,task_id,opportunity_id,plan_id,request_key,bound_by_user_id,bound_by_actor)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'OPERATOR')`,
      [businessId, campaignId, runId, taskId, oppId, planId, createHash("sha256").update(randomUUID()).digest("hex"), userId])
    await pool.query(`INSERT INTO marketing_campaign_github_deliveries(business_id,run_id,task_id,github_operation_id,linked_by_user_id,prepared_patch_sha256)
      VALUES ($1,$2,$3,$4,$5,$6)`,
      [businessId, runId, taskId, opId, userId, patchSha])

    const prepared = await Effect.runPromise(readCampaignOutcome(accountId, businessId, { campaignId }).pipe(Effect.provide(repos)))
    expect(prepared.data.deliverables).toHaveLength(1)
    expect(prepared.data.deliverables[0]).toMatchObject({
      taskId,
      state: "AWAITING_APPROVAL",
      reason: "OPERATOR_DECISION_PENDING",
      delivery: {
        adapter: "github",
        githubOperationId: opId,
        status: "PREPARED",
        valuesPinned: true,
        valuesUnchanged: true,
      },
    })

    // Authorize & dispatch: transitions cleanly to AWAITING_DELIVERY (DISPATCHING)
    await pool.query(`INSERT INTO growth_execution_events(operation_id,business_id,revision,state,actor,user_id,reason,detail)
      VALUES ($1,$2,2,'AUTHORIZED','OPERATOR',$3,'Approved',$4::jsonb)`, [
      opId, businessId, userId, JSON.stringify({ approvedPatchSha256: patchSha, expiresAt: new Date(Date.now() + 3600_000).toISOString() }),
    ])
    await pool.query(`INSERT INTO growth_execution_events(operation_id,business_id,revision,state,actor,user_id,reason)
      VALUES ($1,$2,3,'DISPATCHING','OPERATOR',$3,'Dispatching PR')`, [opId, businessId, userId])

    const dispatching = await Effect.runPromise(readCampaignOutcome(accountId, businessId, { campaignId }).pipe(Effect.provide(repos)))
    expect(dispatching.data.deliverables[0]).toMatchObject({
      taskId,
      state: "AWAITING_DELIVERY",
      reason: "DISPATCHING",
      delivery: {
        adapter: "github",
        githubOperationId: opId,
        status: "DISPATCHING",
        valuesPinned: true,
        valuesUnchanged: true,
      },
    })
  })

  it("attributes only metadata-tagged Stripe charges to the campaign in stripeCampaignRevenue", async () => {
    const mockFetch = async (input: string | URL) => {
      const u = String(input)
      if (u.includes("/charges")) {
        return new Response(JSON.stringify({
          has_more: false,
          data: [
            { id: "ch_1", status: "succeeded", paid: true, currency: "usd", amount: 50000, amount_refunded: 0, created: 1767225600, customer: "cus_1", metadata: { utm_campaign: "or-deadbeef" } },
            { id: "ch_2", status: "succeeded", paid: true, currency: "usd", amount: 25000, amount_refunded: 0, created: 1767225600, customer: "cus_2", metadata: { utm_campaign: "other-campaign" } },
          ],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ has_more: false, data: [] }), { status: 200 })
    }
    const res = await stripeCampaignRevenue({ endpoint: "https://stripe.test/v1", fetch: mockFetch as typeof fetch }, "rk_test_123", { start: "2026-01-01", end: "2026-01-07" }, "or-deadbeef")
    expect(res.totals.byCurrency[0]).toMatchObject({ currency: "USD", net: 750, orders: 2 })
    expect(res.attributed.byCurrency[0]).toMatchObject({ currency: "USD", net: 500, orders: 1 })
    expect(res.attributed.payingCustomers).toBe(1)
  })

  it("ingests 1-line script attribution events, approves a campaign bundle in 1 click, and builds the Weekly Growth Brief", async () => {
    const accountId = String((await pool.query("INSERT INTO accounts(name) VALUES('TEST weekly') RETURNING id")).rows[0].id)
    const userId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id", [`weekly-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    const cookie = String((await pool.query("INSERT INTO sessions(id,account_id,user_id,expires_at,token_digest) SELECT u,$1::uuid,$2::uuid,now()+interval '1 hour',encode(sha256(convert_to(u::text,'UTF8')),'hex') FROM gen_random_uuid() u RETURNING id", [accountId, userId])).rows[0].id)
    const call = async <T>(path: string, body: unknown): Promise<T> => {
      const res = await web.handler(new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `or_session=${cookie}` },
        body: JSON.stringify(body),
      }))
      if (res.status !== 200) throw new Error(`${res.status} ${await res.text()}`)
      return await res.json() as T
    }
    const product = await call<{ profile: { businessId: string; primaryGoal: { id: string } } }>("/api/growth/products", {
      name: "TEST Weekly Co", websiteUrl: "https://weekly.test", engagement: "DOGFOOD", category: "Software", audience: "Founders", valueProposition: "Grow",
      goalStatement: "More paid users", idempotencyKey: randomUUID(),
      metric: { conversionKind: "SIGNUP", label: "Signups", sourceKind: "GA4_AGGREGATE_EXPORT", sourceIdentity: "Test", eventName: "signup", countingSemantics: "EVENT_COUNT", unit: "COUNT", currency: null, reportingTimeZone: "UTC", propertyRef: "Test" },
    })
    const businessId = product.profile.businessId
    const goalId = product.profile.primaryGoal.id
    const opp = await call<{ opportunity: { id: string } }>(`/api/growth/clients/${businessId}/opportunities`, {
      goalId, title: "Bundle test", problemStatement: "Noindex", audience: "Founders", buyerIntent: "Buy", targetUrl: null,
      source: "TEST", proposedChange: "Fix", expectedMechanism: "Index", assumptions: "Indexed", uncertainty: "Low",
      baselineAvailability: "UNKNOWN", ownerUserId: userId, initialStatus: "PROPOSED", idempotencyKey: randomUUID(), evidence: [{ type: "OPERATOR_HYPOTHESIS", note: "TEST" }],
    })
    const oppId = opp.opportunity.id
    await call(`/api/growth/clients/${businessId}/opportunities/${oppId}/approve`, {
      expectedStatus: "PROPOSED", expectedRevision: 1, idempotencyKey: randomUUID(), reason: "Approved",
    })

    // 1. Test 1-line script rendering + event ingestion
    const js = renderAttributionScript(businessId, "https://api.openrecord.test")
    expect(js).toContain("buy.stripe.com")
    expect(js).toContain("client_reference_id")
    const attrWeb = HttpApp.toWebHandlerLayer(campaignAttributionApi(), repos)
    try {
      const r1 = await attrWeb.handler(new Request("http://localhost/api/t/event", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ businessId, campaignTag: "or-test1234", eventKind: "PAGE_VIEW", utmSource: "linkedin", visitorId: "v1" }),
      }))
      expect(r1.status).toBe(202)
      const r2 = await attrWeb.handler(new Request("http://localhost/api/t/event", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ businessId, campaignTag: "or-test1234", eventKind: "CONVERSION", utmSource: "linkedin", visitorId: "v1" }),
      }))
      expect(r2.status).toBe(202)
    } finally {
      await attrWeb.dispose()
    }
    const attr = await Effect.runPromise(readScriptAttribution(businessId, "or-test1234").pipe(Effect.provide(repos)))
    expect(attr).toMatchObject({ pageViews: 1, uniqueVisitors: 1, conversions: 1 })
    expect(attr.bySource[0]).toMatchObject({ source: "linkedin", pageViews: 1, conversions: 1 })

    // 2. Test 1-click Campaign Bundle approval + Weekly Growth Brief
    const siteTargetId = String((await pool.query(`INSERT INTO site_targets(business_id,root_url,canonical_origin,path_prefix)
      VALUES ($1,'https://weekly.test','https://weekly.test','/') RETURNING id`, [businessId])).rows[0].id)
    const execTargetId = String((await pool.query(`INSERT INTO growth_execution_targets(business_id,provider,owner,repository,base_branch,site_target_id,allowed_paths,created_by_user_id,request_key)
      VALUES ($1,'GITHUB','weekly','site','main',$2,ARRAY['index.html'],$3,$4) RETURNING id`, [businessId, siteTargetId, userId, randomUUID()])).rows[0].id)
    const patchSha = "d".repeat(64)
    const opId = randomUUID()
    const tx = await pool.connect()
    try {
      await tx.query("BEGIN")
      await tx.query(`INSERT INTO growth_execution_operations(
          id,business_id,opportunity_id,target_id,action_kind,file_path,live_url,base_branch,
          base_commit_sha,base_blob_sha,after_blob_sha,before_sha256,after_sha256,patch_sha256,
          after_content,diff,rationale,proposed_by,created_by_user_id,request_key,request_fingerprint)
        VALUES ($1,$2,$3,$4,'REMOVE_NOINDEX_META','index.html','https://weekly.test/index.html','main',
          $5,$5,$6,$7,$8,$9,'<html></html>','diff','Remove noindex','ASSISTANT',$10,$11,$7)`,
        [opId, businessId, oppId, execTargetId, "1".repeat(40), "2".repeat(40), "e".repeat(64), "f".repeat(64), patchSha, userId, randomUUID()])
      await tx.query(`INSERT INTO growth_execution_events(operation_id,business_id,revision,state,actor,user_id,reason)
        VALUES ($1,$2,1,'PREPARED','ASSISTANT',$3,'Prepared')`, [opId, businessId, userId])
      await tx.query("COMMIT")
    } finally {
      tx.release()
    }
    const ctx = { accountId, userId, businessId }
    const campaignId = String((await Effect.runPromise(draftMarketingCampaign(ctx, {
      title: "Monday launch",
      deliverables: [{ title: "Landing page", channel: "WEBSITE", content: "Fix index" }],
    }).pipe(Effect.provide(repos)))).data.campaignId)
    const runId = String((await Effect.runPromise(dispatchCampaignRun(ctx, "record_campaign_run", { campaignId }).pipe(Effect.provide(repos)))).data.runs[0]!.id)
    const taskId = String((await pool.query("SELECT brief->'tasks'->0->>'id' AS id FROM marketing_campaigns WHERE id=$1", [campaignId])).rows[0].id)
    await pool.query(`INSERT INTO marketing_campaign_github_deliveries(business_id,run_id,task_id,github_operation_id,linked_by_user_id,prepared_patch_sha256)
      VALUES ($1,$2,$3,$4,$5,$6)`, [businessId, runId, taskId, opId, userId, patchSha])

    const briefBefore = await Effect.runPromise(buildWeeklyGrowthBrief(accountId, businessId).pipe(Effect.provide(repos)))
    expect(briefBefore.readyToShip).toHaveLength(1)
    expect(briefBefore.readyToShip[0]).toMatchObject({ campaignId, pendingBundleCount: 1 })
    expect(briefBefore.attributionSnippet).toContain(`/api/t/${businessId}.js`)

    const bundle = await Effect.runPromise(readCampaignBundle(accountId, businessId, campaignId).pipe(Effect.provide(repos)))
    expect(bundle.pendingCount).toBe(1)

    const sessionObj = { id: cookie, accountId, userId, email: "test@example.test", role: "OWNER" as const, expiresAt: new Date(Date.now() + 3600_000).toISOString() }
    const approved = await Effect.runPromise(approveCampaignBundle(sessionObj as never, businessId, campaignId).pipe(Effect.provide(repos)))
    expect(approved.approved).toHaveLength(1)
    expect(approved.skipped).toHaveLength(0)

    const bundleAfter = await Effect.runPromise(readCampaignBundle(accountId, businessId, campaignId).pipe(Effect.provide(repos)))
    expect(bundleAfter.pendingCount).toBe(0)
  })
})
