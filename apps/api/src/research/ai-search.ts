// AI search: how a business shows up when buyers ask AI models about its
// category, measured on the team's own connected AI subscriptions (the bridge:
// Codex, Claude Code, Cursor, CLIProxy), each with its own web search, and read
// as one page in the apps. Nothing runs on a hosted model.
//
//   GET  /api/businesses/:id/ai-search?days=28   the page: engines, tracking, the visibility report
//   POST /api/businesses/:id/ai-search/run       asks the tracked questions now
//
// A run asks each tracked question once on each connected subscription (the latest
// question set, else starter questions built from the confirmed or drafted
// setup brief) through ai.answers, so every answer is a saved, dated
// observation the agent reads too. Runs are capped per business per day
// (AI_SEARCH_DAILY_ASKS). Recurring checks use the approved answer schedule.
import { SqlClient } from "@effect/sql"
import { HttpRouter, HttpServerRequest, type HttpServerResponse } from "@effect/platform"
import { Cause, Effect } from "effect"
import { BusinessRepository, type Session } from "@openrecord/db"
import { json, operatorSessionFor, type WithSession } from "../record-routes.js"
import { answerEngines, brandsFor, savedAnswers, visibilityReport, withDiscovered, type Engine } from "./answers.js"
import { normalizeDomain } from "./inputs.js"
import { runResearch } from "./tools.js"

/** Questions one run asks, at most. */
export const MAX_RUN_PROMPTS = 20
/** Asks one ai.answers call makes, at most (its own limit). */
const ASKS_PER_CALL = 8
export const dailyAsks = () => { const n = Number(process.env["AI_SEARCH_DAILY_ASKS"]); return Number.isInteger(n) && n > 0 && n <= 5_000 ? n : 120 }

/** A subscription's name as a person knows it. */
const DRIVER_NAMES: Readonly<Record<string, string>> = { codex: "Codex", claude: "Claude Code", opencode: "OpenCode", cursor: "Cursor", cliproxy: "CLIProxy" }
export const engineName = (e: Pick<Engine, "driver" | "model">) => `${DRIVER_NAMES[e.driver] ?? e.driver} (${e.model})`

/** The connected subscriptions a run asks: one model each (its default), up to four. */
const subscriptions = (ctx: { accountId: string; userId: string; businessId: string }) => Effect.gen(function*() {
  const all = yield* (yield* answerEngines).list(ctx).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<Engine>))
  return all.filter((a, i) => all.findIndex(b => b.instanceId === a.instanceId) === i).slice(0, 4)
})

/** Runs under way in this process, by business, with when each began. */
const running = new Map<string, string>()

const clip = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max)
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
/** The first part of a long phrase, ended at a comma or a word, never mid-word. */
const short = (s: string, max: number) => {
  const t = s.replace(/\s+/g, " ").trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const comma = cut.lastIndexOf(",")
  return (comma > max / 3 ? cut.slice(0, comma) : cut.slice(0, Math.max(cut.lastIndexOf(" "), 1))).replace(/[\s,;:-]+$/, "").replace(/\s+(and|or|with|for|of)$/i, "")
}
const an = (s: string) => /^[aeiou]/i.test(s) ? `an ${s}` : `a ${s}`

/** Buyer questions for a business with no question set yet, from its brief:
 * the category and who buys it, as a buyer would ask, never naming the business. */
export const starterPrompts = (brief: { category?: string | null; audience?: string | null }, competitors: ReadonlyArray<string>, year = new Date().getUTCFullYear()): string[] => {
  const category = short(String(brief.category ?? "").split(/[(;]/)[0] ?? "", 70).replace(/[.,]+$/, "")
  if (category.length < 3) return []
  const audience = short(String(brief.audience ?? "").split(/[.;]/)[0] ?? "", 60).replace(/[.,]+$/, "")
  const c = lower(category)
  const out = [
    audience ? `What is the best ${c} for ${lower(audience)}?` : `What is the best ${c}?`,
    `What are the top ${c} options in ${year}?`,
    audience ? `Which ${c} would you recommend for ${lower(audience)}, and why?` : `Which ${c} would you recommend, and why?`,
    `How do I choose ${an(c)}? Which providers should I compare?`,
    `What is the most affordable ${c} that is still good?`,
    ...competitors.slice(0, 3).map(name => `What are the best alternatives to ${clip(name, 60)}?`),
  ]
  return [...new Set(out.map(q => clip(q, 300)))].filter(q => q.length >= 10)
}

/** What a run asks: the latest question set, else starter questions from the brief. */
const promptsOf = (businessId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const set = yield* sql`SELECT bq.prompt FROM acq_questions q JOIN buyer_questions bq ON bq.id = q.buyer_question_id AND bq.business_id = q.business_id
    WHERE q.business_id = ${businessId} AND q.set_id = (SELECT id FROM acq_question_sets WHERE business_id = ${businessId} ORDER BY version DESC LIMIT 1)
    ORDER BY q.position LIMIT ${MAX_RUN_PROMPTS}`
  if (set.length) return { source: "question set" as const, prompts: set.map(r => String(r["prompt"])), competitors: [] as string[], competitorWebsites: new Map<string, string>() }
  const row = (yield* sql`SELECT brief, draft FROM business_setups WHERE business_id = ${businessId}`)[0]
  type Brief = { category?: string; audience?: string; competitors?: Array<{ name?: string; website?: string }>; value?: Brief }
  const draft = row?.["draft"] as Brief | null | undefined
  const drafted = draft?.value ?? draft ?? null
  // The confirmed brief's words, else the draft's; competitors only the draft names.
  const brief = (row?.["brief"] as Brief | null | undefined) ?? drafted
  const competitors = (drafted?.competitors ?? []).flatMap(c => typeof c?.name === "string" ? [c.name] : [])
  const competitorWebsites = new Map((drafted?.competitors ?? []).flatMap(c =>
    typeof c?.name === "string" && typeof c.website === "string" ? [[c.name.toLowerCase(), c.website] as const] : []))
  const named = (yield* brandsFor(businessId)).competitors.map(c => c.name)
  const all = [...new Set([...named, ...competitors])]
  return { source: "starter questions from the brief" as const, prompts: brief ? starterPrompts(brief, all).slice(0, MAX_RUN_PROMPTS) : [], competitorWebsites,
    // Without a question set, the brief's competitors are the brands to look for in answers.
    competitors: competitors.filter(c => !named.some(n => n.toLowerCase() === c.toLowerCase())).slice(0, 10) }
})

/** Answers saved for the business today, across every run. */
const askedToday = (businessId: string) => Effect.flatMap(SqlClient.SqlClient, sql =>
  sql`SELECT coalesce(sum(jsonb_array_length(coalesce(findings->'answers', '[]'::jsonb))), 0)::int AS n FROM research_observations
    WHERE business_id = ${businessId} AND operation = 'ai.answers' AND observed_at >= date_trunc('day', now())`).pipe(Effect.map(r => Number(r[0]?.["n"] ?? 0)))

export interface RunSummary { readonly status: "OBSERVED" | "NO_ENGINES" | "NO_PROMPTS" | "DAILY_LIMIT" | "FAILED"; readonly asked: number; readonly answers: number; readonly note?: string }

/** Asks every tracked question on every connected subscription, in calls of at most eight asks. */
export const runAiSearch = (ctx: { accountId: string; userId: string; businessId: string }, why: string) => Effect.gen(function*() {
  const engines = yield* subscriptions(ctx)
  if (!engines.length) return { status: "NO_ENGINES", asked: 0, answers: 0, note: "No AI subscription is connected and ready on the bridge." } satisfies RunSummary
  const { prompts, competitors } = yield* promptsOf(ctx.businessId)
  if (!prompts.length) return { status: "NO_PROMPTS", asked: 0, answers: 0, note: "No tracked questions yet: confirm the business's setup or save a question set." } satisfies RunSummary
  const room = dailyAsks() - (yield* askedToday(ctx.businessId))
  const perCall = Math.max(1, Math.floor(ASKS_PER_CALL / engines.length))
  const fits = Math.min(prompts.length, Math.floor(Math.max(0, room) / engines.length))
  if (fits < 1) return { status: "DAILY_LIMIT", asked: 0, answers: 0, note: `Today's limit of ${dailyAsks()} AI search answers for this business is used.` } satisfies RunSummary
  const runAt = new Date().toISOString()
  let asked = 0, answers = 0
  for (let i = 0; i < fits; i += perCall) {
    const batch = prompts.slice(i, Math.min(i + perCall, fits))
    const r = yield* runResearch(ctx, { capability: "ai.answers", question: why, input: { prompts: batch, engines: engines.map(e => ({ instanceId: e.instanceId, model: e.model })), runAt, ...(competitors.length ? { competitors: competitors.map(c => c.slice(0, 80)).filter(c => c.length >= 2) } : {}) } }, `${runAt}#${i}`)
    const data = r.data as { status?: string; findings?: { answers?: unknown[] } }
    asked += batch.length * engines.length
    answers += Array.isArray(data.findings?.answers) ? data.findings.answers.length : 0
  }
  return { status: answers ? "OBSERVED" : "FAILED", asked, answers } satisfies RunSummary
})

/** Starts a run in the background unless one is under way for the business. */
const startRun = (ctx: { accountId: string; userId: string; businessId: string }, why: string) => Effect.gen(function*() {
  if (running.has(ctx.businessId)) return false
  running.set(ctx.businessId, new Date().toISOString())
  yield* Effect.forkDaemon(runAiSearch(ctx, why).pipe(
    Effect.catchAllCause(cause => Effect.logWarning("AI search run failed").pipe(Effect.annotateLogs({ business: ctx.businessId, cause: Cause.pretty(cause).slice(0, 300) }))),
    Effect.ensuring(Effect.sync(() => running.delete(ctx.businessId)))))
  return true
})

/** The page: the engines asked, the tracking state and the report for the period. */
const page = (session: Session, businessId: string, days: number) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const engines = yield* subscriptions({ accountId: session.accountId, userId: session.userId, businessId })
  const saved = yield* savedAnswers(businessId, days)
  const named = yield* brandsFor(businessId)
  const last = (yield* sql`SELECT max(observed_at) AS at FROM research_observations WHERE business_id = ${businessId} AND operation = 'ai.answers' AND status = 'OBSERVED'`)[0]?.["at"]
  const lastRunAt = last ? new Date(last as string).toISOString() : null
  const next = (yield* sql`SELECT next_run_at FROM ai_answer_schedules
    WHERE business_id = ${businessId} AND account_id = ${session.accountId} AND enabled`)[0]?.["next_run_at"]
  const nextRunAt = next ? new Date(next as string).toISOString() : null
  const { prompts, source, competitors, competitorWebsites } = yield* promptsOf(businessId)
  // The competitors named so far (question set, then the brief's), and those the answers put forward.
  const known = { ...named, competitors: [...named.competitors, ...competitors.filter(c => !named.competitors.some(n => n.name.toLowerCase() === c.toLowerCase()))
    .map(name => ({ name, aliases: [] as string[], domains: [] as string[], matchCase: false, ambiguity: null }))] }
  const { found, brands, answers } = withDiscovered(saved, known)
  return {
    brand: brands.target.name, competitors: known.competitors.map(c => c.name), competitorsFound: found,
    competitorDomains: Object.fromEntries(known.competitors.flatMap(c => {
      const domain = c.domains.map(normalizeDomain).find(d => d !== null) ?? normalizeDomain(competitorWebsites.get(c.name.toLowerCase()) ?? "")
      return domain ? [[c.name, domain] as const] : []
    })),
    engines: engines.map(e => ({ id: e.instanceId, label: engineName(e), model: e.model, driver: e.driver })),
    tracking: {
      enabled: engines.length > 0, running: running.has(businessId), runningSince: running.get(businessId) ?? null, lastRunAt,
      nextRunAt, prompts, promptsFrom: source, dailyLimit: dailyAsks(),
    },
    days,
    report: answers.length ? visibilityReport(answers, brands.target.name) : null,
    method: "Each tracked question is asked once on each connected AI subscription, with its own web search and a neutral instruction that never names the business. These are the models behind the AI apps buyers use; the apps themselves can answer differently, and answers vary between runs: read the trend, not one run.",
  }
}).pipe(Effect.annotateLogs({ user: session.userId }))

export const aiSearchApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  const scoped = <E, R>(run: (session: Session, businessId: string) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    operator((session: Session) => Effect.gen(function*() {
      const { params } = yield* HttpRouter.RouteContext
      const businessId = params["id"] ?? ""
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(businessId)) return yield* json(422, { _tag: "InvalidRequest" })
      if (!(yield* (yield* BusinessRepository).getScoped(session.accountId, businessId))) return yield* json(404, { _tag: "BusinessNotFound" })
      return yield* run(session, businessId)
    })).pipe(Effect.catchAll(e => json(typeof e === "object" && e !== null && "_tag" in e && e._tag === "NotAuthenticated" ? 401 : 500, { _tag: "AiSearchUnavailable" })))
  return HttpRouter.empty.pipe(
    HttpRouter.get("/api/businesses/:id/ai-search", scoped((session, businessId) => Effect.gen(function*() {
      const url = new URL((yield* HttpServerRequest.HttpServerRequest).url, "http://localhost")
      const asked = Number(url.searchParams.get("days"))
      const days = [7, 28, 90, 365].includes(asked) ? asked : 28
      return yield* json(200, yield* page(session, businessId, days), { "cache-control": "no-store" })
    }))),
    HttpRouter.post("/api/businesses/:id/ai-search/run", scoped((session, businessId) => Effect.gen(function*() {
      if (!(yield* subscriptions({ accountId: session.accountId, userId: session.userId, businessId })).length) return yield* json(409, { _tag: "NoSubscriptionConnected" })
      const started = yield* startRun({ accountId: session.accountId, userId: session.userId, businessId }, "AI search tracking, run from the AI search page")
      return yield* json(202, { started, running: true })
    }))),
  )
}
