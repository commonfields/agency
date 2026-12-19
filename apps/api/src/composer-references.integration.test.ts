import { randomUUID } from "node:crypto"
import { HttpApp } from "@effect/platform"
import { PgClient } from "@effect/sql-pg"
import { AuthRepositoryLive, BusinessRepositoryLive } from "@openrecord/db"
import { Effect, Layer, Redacted } from "effect"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createConversation, loadConversation, sendConversation, type ConversationScope } from "./agent-conversations.js"
import { queueMessage } from "./agent-message-queue.js"
import { claimAgentRequest, enqueueAgentRequest, executeAgentRequest } from "./agent-request-queue.js"
import { createArtifact } from "./artifacts.js"
import { requireSession } from "./router.js"
import { publicMessage } from "./chat-shares.js"
import { composerReferencesApi, listComposerReferences } from "./composer-references.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip

suite("composer @ references (disposable TEST fixtures)", () => {
  let pool: pg.Pool
  const repos = Layer.mergeAll(AuthRepositoryLive, BusinessRepositoryLive).pipe(
    Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })),
  )
  const web = HttpApp.toWebHandlerLayer(
    composerReferencesApi(run => Effect.flatMap(requireSession, ({ session }) => run(session))),
    repos,
  )
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.runPromise(Effect.either(effect.pipe(Effect.provide(repos as unknown as Layer.Layer<R>))))

  beforeAll(() => { pool = new pg.Pool({ connectionString: url }) })
  afterAll(async () => { await web.dispose(); await pool.end() })

  const fixture = async () => {
    const accountId = String((await pool.query("INSERT INTO accounts(name) VALUES ('TEST refs') RETURNING id")).rows[0].id)
    const userId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES ($1,'TEST-only') RETURNING id", [`refs-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES ($1,$2)", [accountId, userId])
    const businessId = String((await pool.query("INSERT INTO businesses(account_id,name) VALUES ($1,'TEST Acme') RETURNING id", [accountId])).rows[0].id)
    const sessionToken = randomUUID()
    await pool.query("INSERT INTO sessions(account_id,user_id,token_digest,expires_at) VALUES ($1,$2,encode(sha256(convert_to($3,'UTF8')),'hex'),now()+interval '1 hour')", [accountId, userId, sessionToken])
    return { accountId, userId, businessId, sessionToken }
  }

  const call = (path: string, token?: string) =>
    web.handler(new Request(`http://localhost${path}`, {
      method: "GET",
      headers: token ? { cookie: `or_session=${token}` } : {},
    }))

  const seedCampaign = async (businessId: string, userId: string, title: string) => {
    const brief = {
      title, goal: "Grow qualified demos", audience: "B2B founders", offer: "Free SEO audit",
      message: "Fix crawl blockers in 10 minutes", hypothesis: "Landing page clarity lifts conversion",
      metric: "Demo requests", baseline: "12/wk", target: "25/wk", owner: "Maya",
      launchDate: "2026-12-10", reviewDate: "2026-12-24", status: "ACTIVE",
      tasks: [{ id: randomUUID(), title: "Ship pricing page update", owner: "Maya", due: "2026-12-12", channel: "WEBSITE", status: "IN_PROGRESS", note: "" }],
      result: "", decision: "UNDECIDED", learning: "", nextMove: "",
    }
    return String((await pool.query(
      "INSERT INTO marketing_campaigns(business_id,created_by_user_id,brief) VALUES ($1,$2,$3::jsonb) RETURNING id",
      [businessId, userId, JSON.stringify(brief)],
    )).rows[0].id)
  }

  const seedSitePage = async (businessId: string, pageUrl: string, title: string) => {
    const siteId = String((await pool.query(
      "INSERT INTO site_targets(business_id,root_url,canonical_origin,path_prefix) VALUES ($1,'https://acme.test/','https://acme.test','/') ON CONFLICT (business_id,canonical_origin,path_prefix) DO UPDATE SET root_url=EXCLUDED.root_url RETURNING id",
      [businessId],
    )).rows[0].id)
    const runId = String((await pool.query(
      "INSERT INTO site_inspection_runs(business_id,site_target_id,state) VALUES ($1,$2,'SUCCEEDED') RETURNING id",
      [businessId, siteId],
    )).rows[0].id)
    const pageId = String((await pool.query(
      "INSERT INTO site_page_observations(business_id,run_id,site_target_id,url,canonical_url,final_url,started_at,completed_at,http_status,indexability,evidence) VALUES ($1,$2,$3,$4,$4,$4,now(),now(),200,'INDEXABLE',$5::jsonb) RETURNING id",
      [businessId, runId, siteId, pageUrl, JSON.stringify({ title, description: "Transparent plans for teams", h1: "Simple pricing" })],
    )).rows[0].id)
    await pool.query(
      "INSERT INTO site_findings(business_id,site_target_id,run_id,page_observation_id,url,canonical_url,finding_kind,severity,status,diagnosis,recommended_action,identity_key) VALUES ($1,$2,$3,$4,$5,$5,'MISSING_DESCRIPTION','HIGH','OPEN','Meta description is short','Write a 150-char summary',$6)",
      [businessId, siteId, runId, pageId, pageUrl, `id-${randomUUID()}`],
    )
    return pageId
  }

  it("lists only scoped chats, campaigns and pages and enforces auth on HTTP", async () => {
    const f = await fixture()
    const foreign = await fixture()
    const reply = () => Effect.succeed({ reply: "Answer from earlier chat", title: "Pricing audit chat", citations: [], toolCalls: [], usage: [], provider: "gemini" as const, requestedModel: "fixture" })

    expect((await call(`/api/agent/references?businessId=${f.businessId}`)).status).toBe(401)
    expect((await call("/api/agent/references?businessId=not-a-uuid", f.sessionToken)).status).toBe(422)
    expect((await call(`/api/agent/references?businessId=${foreign.businessId}`, f.sessionToken)).status).toBe(404)

    const chatId = randomUUID()
    const currentChatId = randomUUID()
    await run(createConversation(f, chatId))
    await run(sendConversation(f, { message: "Check pricing funnel", conversationId: chatId, requestId: randomUUID(), revision: 0 }, reply))
    await run(createConversation(f, currentChatId))
    await run(sendConversation(f, { message: "Current thread", conversationId: currentChatId, requestId: randomUUID(), revision: 0 }, reply))

    // Sibling user in the same account must not see f's private chats.
    const siblingUserId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES ($1,'TEST-only') RETURNING id", [`sib-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES ($1,$2)", [f.accountId, siblingUserId])

    const campaignId = await seedCampaign(f.businessId, f.userId, "Q4 Enterprise Push")
    const foreignCampaignId = await seedCampaign(foreign.businessId, foreign.userId, "Secret Foreign Campaign")
    const createdArt = await run(createArtifact(f, { kind: "LANDING_PAGE", format: "HTML", title: "Enterprise Landing Page", content: "<h1>Enterprise</h1><p>Book a demo today.</p>" }, "ASSISTANT"))
    if (createdArt._tag !== "Right") throw new Error("artifact create failed")
    const sitePageId = await seedSitePage(f.businessId, "https://acme.test/pricing", "Acme Pricing")

    const res = await call(`/api/agent/references?businessId=${f.businessId}&excludeConversationId=${currentChatId}`, f.sessionToken)
    expect(res.status).toBe(200)
    const body = await res.json() as { chats: Array<{ id: string }>; campaigns: Array<{ id: string }>; pages: Array<{ id: string }> }
    expect(body.chats.map(c => c.id)).toEqual([chatId])
    expect(body.campaigns.map(c => c.id)).toEqual([campaignId])
    expect(body.campaigns.map(c => c.id)).not.toContain(foreignCampaignId)
    expect(body.pages.map(p => p.id)).toEqual(expect.arrayContaining([createdArt.right.artifact.id, sitePageId]))

    const filtered = await call(`/api/agent/references?businessId=${f.businessId}&q=pricing`, f.sessionToken)
    const filteredBody = await filtered.json() as { chats: Array<{ id: string }>; campaigns: Array<{ id: string }>; pages: Array<{ id: string }> }
    expect(filteredBody.chats.map(c => c.id)).toContain(chatId)
    expect(filteredBody.pages.map(p => p.id)).toContain(sitePageId)
    expect(filteredBody.campaigns).toHaveLength(0)

    const siblingCatalog = await run(listComposerReferences({ accountId: f.accountId, userId: siblingUserId, businessId: f.businessId }))
    if (siblingCatalog._tag !== "Right") throw new Error("sibling catalog failed")
    expect(siblingCatalog.right.chats).toHaveLength(0)
    expect(siblingCatalog.right.campaigns.map(c => c.id)).toEqual([campaignId])

    const generalRes = await call("/api/agent/references", f.sessionToken)
    const generalBody = await generalRes.json() as { chats: Array<{ id: string }>; campaigns: unknown[]; pages: unknown[] }
    expect(generalBody.chats.map(c => c.id)).toContain(chatId)
    expect(generalBody.campaigns).toEqual([])
    expect(generalBody.pages).toEqual([])
  })

  it("attaches server-resolved context, enforces access boundaries, and hides references from public shares", async () => {
    const f = await fixture()
    const foreign = await fixture()
    const secondBusinessId = String((await pool.query("INSERT INTO businesses(account_id,name) VALUES ($1,'TEST Other Biz') RETURNING id", [f.accountId])).rows[0].id)

    const sourceChatId = randomUUID()
    await run(createConversation(f, sourceChatId))
    const plainReply = () => Effect.succeed({ reply: "We found 34% drop-off on step 2.", title: "Funnel review", citations: [], toolCalls: [], usage: [], provider: "gemini" as const, requestedModel: "fixture" })
    await run(sendConversation(f, { message: "Where do signups drop off?", conversationId: sourceChatId, requestId: randomUUID(), revision: 0 }, plainReply))

    const campaignId = await seedCampaign(f.businessId, f.userId, "Spring Launch")
    const otherBizCampaignId = await seedCampaign(secondBusinessId, f.userId, "Other Business Campaign")
    const art = await run(createArtifact(f, { kind: "LANDING_PAGE", format: "HTML", title: "Spring Hero Page", content: "<h1>Spring Hero</h1><p>Convert more visitors.</p>" }, "ASSISTANT"))
    if (art._tag !== "Right") throw new Error("artifact create failed")
    const sitePageId = await seedSitePage(f.businessId, "https://acme.test/spring", "Acme Spring")

    const targetChatId = randomUUID()
    await run(createConversation(f, targetChatId))

    let capturedPrompt = ""
    const captureResponder = (_a: string, _u: string, _b: string | null, message: string) => {
      capturedPrompt = message
      return Effect.succeed({ reply: "Combined analysis ready.", title: "Combined analysis", citations: [], toolCalls: [], usage: [], provider: "gemini" as const, requestedModel: "fixture" })
    }

    const sent = await run(sendConversation(f, {
      message: "Compare these and suggest next steps",
      conversationId: targetChatId,
      requestId: randomUUID(),
      revision: 0,
      references: [
        { kind: "chat", id: sourceChatId },
        { kind: "campaign", id: campaignId },
        { kind: "page", id: art.right.artifact.id },
        { kind: "page", id: sitePageId },
      ],
    }, captureResponder))
    expect(sent._tag).toBe("Right")
    expect(capturedPrompt).toContain("Referenced chat")
    expect(capturedPrompt).toContain("34% drop-off on step 2")
    expect(capturedPrompt).toContain("Referenced campaign")
    expect(capturedPrompt).toContain("Spring Launch")
    expect(capturedPrompt).toContain("Spring Hero")
    expect(capturedPrompt).toContain("https://acme.test/spring")
    expect(capturedPrompt).toContain("MISSING_DESCRIPTION")

    const loaded = await run(loadConversation(f, targetChatId))
    if (loaded._tag !== "Right" || !loaded.right) throw new Error("target conversation missing")
    const userMsg = loaded.right.messages[0]!
    expect(userMsg.references).toHaveLength(4)
    expect(userMsg.references?.map(r => r.kind)).toEqual(["chat", "campaign", "page", "page"])

    // Public shared chats must never expose private referenced content.
    const pub = publicMessage(userMsg as unknown as Record<string, unknown>)
    expect(JSON.stringify(pub)).not.toContain("34% drop-off")
    expect(JSON.stringify(pub)).not.toContain(sourceChatId)

    // Cross-business campaign reference must be refused.
    const crossBiz = await run(sendConversation(f, {
      message: "Read other business campaign",
      conversationId: targetChatId,
      requestId: randomUUID(),
      revision: loaded.right.revision,
      references: [{ kind: "campaign", id: otherBizCampaignId }],
    }, captureResponder))
    expect(crossBiz._tag).toBe("Left")

    // Foreign user's chat reference must be refused.
    const foreignChatId = randomUUID()
    await run(createConversation(foreign, foreignChatId))
    await run(sendConversation(foreign, { message: "Private foreign note", conversationId: foreignChatId, requestId: randomUUID(), revision: 0 }, plainReply))
    const loadedAfter = await run(loadConversation(f, targetChatId))
    if (loadedAfter._tag !== "Right" || !loadedAfter.right) throw new Error("missing")
    const crossUser = await run(sendConversation(f, {
      message: "Read foreign chat",
      conversationId: targetChatId,
      requestId: randomUUID(),
      revision: loadedAfter.right.revision,
      references: [{ kind: "chat", id: foreignChatId }],
    }, captureResponder))
    expect(crossUser._tag).toBe("Left")

    // Campaign/page references in general chat (businessId=null) must be refused.
    const generalScope: ConversationScope = { accountId: f.accountId, userId: f.userId, businessId: null }
    const generalChatId = randomUUID()
    await run(createConversation(generalScope, generalChatId))
    const generalRefused = await run(sendConversation(generalScope, {
      message: "Try campaign in general chat",
      conversationId: generalChatId,
      requestId: randomUUID(),
      revision: 0,
      references: [{ kind: "campaign", id: campaignId }],
    }, captureResponder))
    expect(generalRefused._tag).toBe("Left")

    // Enqueue and queue paths reject unauthorized references immediately and run valid ones.
    const badEnqueue = await run(enqueueAgentRequest(f, {
      message: "Bad ref",
      conversationId: targetChatId,
      requestId: randomUUID(),
      revision: loadedAfter.right.revision,
      references: [{ kind: "campaign", id: otherBizCampaignId }],
    }))
    expect(badEnqueue).toMatchObject({ _tag: "Left", left: { reason: "NOT_FOUND" } })

    const badQueue = await run(queueMessage({ accountId: f.accountId, userId: f.userId }, targetChatId, {
      text: "Bad queued ref",
      references: [{ kind: "campaign", id: otherBizCampaignId }],
    }))
    expect(badQueue).toMatchObject({ _tag: "Left", left: { reason: "NOT_FOUND" } })

    const goodRequestId = randomUUID()
    const enqueued = await run(enqueueAgentRequest(f, {
      message: "Use campaign via queue",
      conversationId: targetChatId,
      requestId: goodRequestId,
      revision: loadedAfter.right.revision,
      references: [{ kind: "campaign", id: campaignId }],
    }))
    expect(enqueued).toMatchObject({ _tag: "Right", right: { status: "QUEUED" } })
    const claimed = await run(claimAgentRequest)
    if (claimed._tag !== "Right" || !claimed.right) throw new Error("claim failed")
    capturedPrompt = ""
    await run(executeAgentRequest(claimed.right, captureResponder))
    expect(capturedPrompt).toContain("Spring Launch")
  })
})
