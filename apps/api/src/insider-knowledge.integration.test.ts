import { randomUUID } from "node:crypto"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { HttpApp } from "@effect/platform"
import { Effect, Layer, Redacted } from "effect"
import { PgClient } from "@effect/sql-pg"
import {
  GrowthRepositoriesLive, AgentProposalRepositoryLive,
  AuthRepositoryLive, DiscoveryMatchRepositoryLive, DiscoveryObservationRepositoryLive,
  EvidenceLineageRepositoryLive, InterventionBindingRepositoryLive, InterventionRepositoryLive,
  RecordRepositoryLive, AcquisitionRepositoryLive, SourceTargetRepositoryLive,
} from "@openrecord/db"
import pg from "pg"
import { dispatchToolSpec } from "./agent-registry.js"
import { loadResumeContext } from "./agent-resume.js"
import { MAX_ACTIVE, listMemories, rememberNote } from "./business-memory.js"
import { captureInsiderAnswers, openInsiderQuestions } from "./insider-knowledge.js"
import type { AgentToolDeps } from "./agent-tools.js"
import { makeRouter, RepoLayers } from "./router.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip

suite("insider knowledge (disposable PostgreSQL)", () => {
  let pool: pg.Pool
  const repos = Layer.mergeAll(
    RepoLayers.SetupRepositoryLive, GrowthRepositoriesLive, AgentProposalRepositoryLive,
    AuthRepositoryLive, RecordRepositoryLive, AcquisitionRepositoryLive,
    InterventionRepositoryLive, InterventionBindingRepositoryLive, SourceTargetRepositoryLive,
    EvidenceLineageRepositoryLive, DiscoveryObservationRepositoryLive, DiscoveryMatchRepositoryLive,
    RepoLayers.AssayRepositoryLive,
    RepoLayers.AssayReviewRepositoryLive,
    RepoLayers.BusinessRepositoryLive,
    RepoLayers.FactRepositoryLive,
    RepoLayers.QuestionRepositoryLive,
    RepoLayers.CheckRunRepositoryLive,
    RepoLayers.ObservationRepositoryLive,
    RepoLayers.ClaimRepositoryLive,
    RepoLayers.JudgmentRepositoryLive,
    RepoLayers.ReobservationIntentRepositoryLive,
    RepoLayers.ReobservationRepositoryLive,
    RepoLayers.ProductReadRepositoryLive,
    RepoLayers.DiscoveryScopeRepositoryLive,
    RepoLayers.DiscoveryRunRepositoryLive,
    RepoLayers.DiscoveryFrontierRepositoryLive,
    RepoLayers.SiteTargetRepositoryLive,
    RepoLayers.SiteRunRepositoryLive,
    RepoLayers.SitePageObservationRepositoryLive,
    RepoLayers.SiteFindingRepositoryLive,
    RepoLayers.SiteFindingEventRepositoryLive,
    RepoLayers.SiteFixProposalRepositoryLive,
    RepoLayers.SiteMutationRepositoryLive,
    RepoLayers.SiteVerificationRepositoryLive,
    RepoLayers.SiteOperatorEventRepositoryLive,
    RepoLayers.SiteGscRepositoryLive,
    RepoLayers.GrowthMeasurementRepositoryLive,
  ).pipe(
    Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })),
  )
  const web = HttpApp.toWebHandlerLayer(makeRouter(), repos)
  const run = <A, E>(effect: Effect.Effect<A, E, AgentToolDeps>) => Effect.runPromise(Effect.either(effect.pipe(Effect.provide(repos))))
  beforeAll(() => { pool = new pg.Pool({ connectionString: url }) })
  afterAll(async () => { await web.dispose(); await pool.end() })
  const call = (method: string, path: string, session: string | null, body?: unknown, origin?: string) => web.handler(new Request(`http://localhost${path}`, {
    method, headers: { ...(session ? { cookie: `or_session=${session}` } : {}), ...(origin ? { origin } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }))
  const fixture = async () => {
    const accountId = String((await pool.query("INSERT INTO accounts(name) VALUES('TEST insider') RETURNING id")).rows[0].id)
    const userId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id", [`insider-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES($1,$2)", [accountId, userId])
    const businessId = String((await pool.query("INSERT INTO businesses(account_id,name) VALUES($1,'TEST Bakery') RETURNING id", [accountId])).rows[0].id)
    const session = String((await pool.query("INSERT INTO sessions(id,account_id,user_id,expires_at,token_digest) SELECT u,$1::uuid,$2::uuid,now()+interval '1 hour',encode(sha256(convert_to(u::text,'UTF8')),'hex') FROM gen_random_uuid() u RETURNING id", [accountId, userId])).rows[0].id)
    return { accountId, userId, businessId, session }
  }

  it("keeps an insider question for the team and saves their answer as insider knowledge", async () => {
    const f = await fixture(), ctx = { accountId: f.accountId, userId: f.userId, businessId: f.businessId }
    const asked = await run(dispatchToolSpec(ctx, "leave_blank", { question: "What margin do wedding cakes make?", options: ["Under 20%", "20 to 40%"], assumed: "About 30%", about: "INSIDER", why: "Decides whether ads can pay" }))
    expect(asked._tag).toBe("Right")
    // Asking again while it is open keeps one question.
    await run(dispatchToolSpec(ctx, "leave_blank", { question: "What margin do wedding cakes make?", assumed: "About 30%", about: "INSIDER" }))
    // A choice question is never kept.
    await run(dispatchToolSpec(ctx, "leave_blank", { question: "Which tone?", assumed: "Warm" }))
    const open = await run(openInsiderQuestions(f.accountId, f.businessId))
    expect(open._tag === "Right" && open.right.map(q => q.question)).toEqual(["What margin do wedding cakes make?"])
    const brief = await run(loadResumeContext(f.accountId, f.businessId))
    expect(brief._tag === "Right" && brief.right).toContain("Open questions for the team")
    expect(brief._tag === "Right" && brief.right).toContain("«What margin do wedding cakes make?» (assumed meanwhile: About 30%)")

    // Text that answers nothing open, or another business's question, saves nothing.
    expect(await Effect.runPromise(captureInsiderAnswers(ctx, ["For «Which tone?»: Playful", "Just a message"]).pipe(Effect.provide(repos)))).toBe(0)
    const other = await fixture()
    expect(await Effect.runPromise(captureInsiderAnswers({ accountId: other.accountId, userId: other.userId, businessId: other.businessId },
      ["For «What margin do wedding cakes make?»: 50%"]).pipe(Effect.provide(repos)))).toBe(0)

    // The answer card's text, with its note on the replaced assumption, is saved as the team's insider note.
    const saved = await Effect.runPromise(captureInsiderAnswers(ctx, ["For «What margin do wedding cakes make?»: About 45%, flour is cheap. You had assumed «About 30%»: update what depended on it."]).pipe(Effect.provide(repos)))
    expect(saved).toBe(1)
    const notes = await run(listMemories(f.accountId, f.businessId))
    expect(notes._tag === "Right" && notes.right).toEqual([expect.objectContaining({ kind: "INSIDER", source: "OPERATOR", origin: "INSIDER_ANSWER",
      text: "What margin do wedding cakes make? The team: About 45%, flour is cheap" })])
    const after = await run(loadResumeContext(f.accountId, f.businessId))
    expect(after._tag === "Right" && after.right).not.toContain("Open questions for the team")
    expect(after._tag === "Right" && after.right).toContain("Insider knowledge (what the team told you")
    expect(after._tag === "Right" && after.right).toContain("About 45%, flour is cheap")
    // Answered once: a second answer saves nothing more.
    expect(await Effect.runPromise(captureInsiderAnswers(ctx, ["For «What margin do wedding cakes make?»: 50%"]).pipe(Effect.provide(repos)))).toBe(0)
  })

  it("keeps insider notes apart from the capped ordinary notes", async () => {
    const f = await fixture(), ctx = { accountId: f.accountId, userId: f.userId, businessId: f.businessId }
    for (let i = 0; i < MAX_ACTIVE; i++) await run(rememberNote(ctx, { kind: "CONTEXT", text: `TEST note ${i}` }, "ASSISTANT"))
    expect((await run(dispatchToolSpec(ctx, "remember", { kind: "LESSON", text: "One too many" })))._tag).toBe("Left")
    expect((await run(dispatchToolSpec(ctx, "remember", { kind: "INSIDER", text: "Most wedding orders come through the planner in Ubud." })))._tag).toBe("Right")
  })

  it("lets a newer automatic lesson replace the oldest one when memory is full, never a person's note", async () => {
    const f = await fixture(), ctx = { accountId: f.accountId, userId: f.userId, businessId: f.businessId }
    await run(rememberNote(ctx, { kind: "LESSON", text: "TEST oldest automatic lesson" }, "ASSISTANT", null, "OUTCOME_NOTE"))
    for (let i = 1; i < MAX_ACTIVE; i++) await run(rememberNote(ctx, { kind: "PREFERENCE", text: `TEST preference ${i}` }, "OPERATOR"))
    // An outcome note on approved work saves a lesson, which makes room by forgetting the oldest automatic one.
    const fb = String((await pool.query(`INSERT INTO decision_feedback(account_id, business_id, kind, item_id, verdict, title, decided_by_user_id, decided_at)
      VALUES ($1,$2,'AGENT_PROPOSAL',gen_random_uuid(),'APPROVED','Add a wedding cake FAQ',$3, now() - interval '40 days') RETURNING id`, [f.accountId, f.businessId, f.userId])).rows[0].id)
    expect((await run(dispatchToolSpec(ctx, "record_outcome_note", { feedbackId: fb, note: "Wedding enquiries rose from 4 to 9 a month; the season also started." })))._tag).toBe("Right")
    const notes = await run(listMemories(f.accountId, f.businessId))
    const texts = notes._tag === "Right" ? notes.right.map(n => n.text) : []
    expect(texts).not.toContain("TEST oldest automatic lesson")
    expect(texts.filter(t => t.startsWith("TEST preference"))).toHaveLength(MAX_ACTIVE - 1)
    expect(notes._tag === "Right" && notes.right[0]).toMatchObject({ kind: "LESSON", origin: "OUTCOME_NOTE",
      text: expect.stringMatching(/^After “Add a wedding cake FAQ” \(approved \d{4}-\d{2}-\d{2}\): Wedding enquiries rose from 4 to 9/) })
    // With no automatic lesson left to replace, the outcome is still recorded; only the lesson is skipped.
    await run(rememberNote(ctx, { kind: "PREFERENCE", text: "TEST one more preference" }, "OPERATOR").pipe(Effect.either))
    const fb2 = String((await pool.query(`INSERT INTO decision_feedback(account_id, business_id, kind, item_id, verdict, title, decided_by_user_id)
      VALUES ($1,$2,'AGENT_PROPOSAL',gen_random_uuid(),'APPROVED','Second',$3) RETURNING id`, [f.accountId, f.businessId, f.userId])).rows[0].id)
    expect((await run(dispatchToolSpec(ctx, "record_outcome_note", { feedbackId: fb2, note: "Nothing measurable changed in a month." })))).toMatchObject({ _tag: "Right", right: { data: { status: "RECORDED" } } })
  })

  it("turns a campaign review the owner approved into a lesson, but not an inconclusive or rejected one", async () => {
    const f = await fixture()
    const campaign = String((await pool.query("INSERT INTO marketing_campaigns(business_id, created_by_user_id, brief) VALUES ($1,$2,$3) RETURNING id",
      [f.businessId, f.userId, JSON.stringify({ title: "TEST Wedding season", status: "REVIEW" })])).rows[0].id)
    const review = async (verdict: string, summary: string) => String((await pool.query(`INSERT INTO campaign_reviews(business_id, campaign_id, verdict, summary, next_hypothesis, next_change, evidence, evidence_sufficient, proposed_by_user_id, request_key)
      VALUES ($1,$2,$3,$4,'Planners respond to tasting invites','Invite planners to a tasting','{}'::jsonb,true,$5,encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex')) RETURNING id`,
      [f.businessId, campaign, verdict, summary, f.userId])).rows[0].id)
    const kept = await review("KEEP", "The landing page brought 14 enquiries in three weeks.")
    expect((await call("POST", `/api/businesses/${f.businessId}/campaign-reviews/${kept}/approve`, f.session, {})).status).toBe(200)
    const unclear = await review("INCONCLUSIVE", "Too few visits to judge.")
    expect((await call("POST", `/api/businesses/${f.businessId}/campaign-reviews/${unclear}/approve`, f.session, {})).status).toBe(200)
    const refused = await review("STOP", "Stop the page.")
    expect((await call("POST", `/api/businesses/${f.businessId}/campaign-reviews/${refused}/reject`, f.session, {})).status).toBe(200)
    const notes = await run(listMemories(f.accountId, f.businessId))
    expect(notes._tag === "Right" && notes.right.map(n => [n.kind, n.origin, n.text])).toEqual([["LESSON", "CAMPAIGN_REVIEW",
      expect.stringMatching(/^Campaign “TEST Wedding season” review \(\d{4}-\d{2}-\d{2}\): KEEP\. The landing page brought 14 enquiries in three weeks\. Next to test: Planners respond to tasting invites$/)]])
  })

  it("stores the team's material in passages the agent can search, scoped to the business", async () => {
    const f = await fixture(), ctx = { accountId: f.accountId, userId: f.userId, businessId: f.businessId }
    const transcript = [
      "Sales call with a wedding planner, 12 November.",
      "Planner: Couples book us nine months ahead. The tasting is where they decide; if they skip it, they almost never order.",
      "Owner: Our real problem is delivery to the cliff venues. Two cakes melted last year and we lost the planner's trust for a season.",
      ...Array.from({ length: 30 }, (_, i) => `Filler line ${i} about flour orders and oven schedules that carries no insight at all.`),
    ].join("\n\n")
    const saved = await run(dispatchToolSpec(ctx, "save_insider_source", { kind: "TRANSCRIPT", title: "Planner call, Nov 12", text: transcript }))
    expect(saved._tag === "Right" && saved.right.data).toMatchObject({ saved: true, passages: expect.any(Number) })
    expect(saved._tag === "Right" && (saved.right.data as { passages: number }).passages).toBeGreaterThan(1)
    // The same text again reuses the source.
    const again = await run(dispatchToolSpec(ctx, "save_insider_source", { kind: "TRANSCRIPT", title: "Copy", text: transcript }))
    expect(again._tag === "Right" && again.right.data).toMatchObject({ saved: false })

    const found = await run(dispatchToolSpec(ctx, "search_insider_knowledge", { query: "why do couples not order after tasting", limit: 3 }))
    expect(found._tag).toBe("Right")
    const passages = found._tag === "Right" ? (found.right.data as { passages: Array<{ title: string; excerpt: string }> }).passages : []
    expect(passages[0]).toMatchObject({ title: "Planner call, Nov 12", excerpt: expect.stringContaining("The tasting is where they decide") })
    expect(found._tag === "Right" && found.right.citations[0]).toMatchObject({ kind: "insider_source", text: "Planner call, Nov 12" })
    const listed = await run(dispatchToolSpec(ctx, "search_insider_knowledge", {}))
    expect(listed._tag === "Right" && listed.right.data).toMatchObject({ sources: [{ title: "Planner call, Nov 12", kind: "TRANSCRIPT" }] })

    // Another business finds nothing.
    const other = await fixture()
    const theirs = await run(dispatchToolSpec({ accountId: other.accountId, userId: other.userId, businessId: other.businessId }, "search_insider_knowledge", { query: "tasting" }))
    expect(theirs._tag === "Right" && (theirs.right.data as { passages: unknown[] }).passages).toEqual([])
  })

  it("lets the team add, list and remove sources and dismiss questions over HTTP", async () => {
    const f = await fixture(), other = await fixture()
    const path = `/api/businesses/${f.businessId}/insider-sources`
    expect((await call("GET", path, null)).status).toBe(401)
    expect((await call("GET", path, other.session)).status).toBe(404)
    expect((await call("POST", path, f.session, { kind: "SUPPORT", title: "Complaints", text: "x" }, "https://hostile.example.test")).status).toBe(403)
    expect((await call("POST", path, f.session, { kind: "WRONG", title: "Complaints", text: "x" })).status).toBe(422)
    const added = await call("POST", path, f.session, { kind: "SUPPORT", title: "Complaints, October", text: "Most complaints are about delivery windows to Uluwatu." })
    expect(added.status).toBe(201)
    const source = (await added.json() as { source: { id: string; source: string } }).source
    expect(source.source).toBe("OPERATOR")
    const list = await (await call("GET", path, f.session)).json() as { sources: Array<{ id: string; title: string }> }
    expect(list.sources).toEqual([expect.objectContaining({ id: source.id, title: "Complaints, October" })])
    expect((await call("POST", `/api/businesses/${other.businessId}/insider-sources/${source.id}/remove`, other.session, {})).status).toBe(404)
    expect((await call("POST", `${path}/${source.id}/remove`, f.session, {})).status).toBe(200)
    expect((await (await call("GET", path, f.session)).json() as { sources: unknown[] }).sources).toEqual([])
    const ctx = { accountId: f.accountId, userId: f.userId, businessId: f.businessId }
    expect((await run(dispatchToolSpec(ctx, "search_insider_knowledge", { query: "delivery Uluwatu" })))).toMatchObject({ _tag: "Right", right: { data: { passages: [] } } })

    await run(dispatchToolSpec(ctx, "leave_blank", { question: "Who approves the ad budget?", assumed: "The owner", about: "INSIDER" }))
    const questions = await (await call("GET", `/api/businesses/${f.businessId}/insider-questions`, f.session)).json() as { questions: Array<{ id: string }> }
    expect(questions.questions).toHaveLength(1)
    expect((await call("POST", `/api/businesses/${f.businessId}/insider-questions/${questions.questions[0]!.id}/dismiss`, f.session, {})).status).toBe(200)
    expect((await (await call("GET", `/api/businesses/${f.businessId}/insider-questions`, f.session)).json() as { questions: unknown[] }).questions).toEqual([])
  })
})
