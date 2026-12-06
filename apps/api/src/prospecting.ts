import { createHash, randomBytes } from "node:crypto"
import { HttpRouter, HttpServerRequest } from "@effect/platform"
import { SqlClient } from "@effect/sql"
import { BusinessRepository } from "@openrecord/db"
import { Data, Effect, JSONSchema, Schema } from "effect"
import { AgentNotInScope } from "./agent-tool-errors.js"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"
import { decode, json, operatorSessionFor, readJson, type WithSession } from "./record-routes.js"
import { credentialFor } from "./research/endpoints/run.js"
import * as Input from "./prospecting-input.js"
import { researchNet } from "./research/net.js"
import { checkWebsite } from "./research/places.js"
import { runResearch } from "./research/tools.js"
import { rememberLesson } from "./business-memory.js"

export class ProspectRefused extends Data.TaggedError("ProspectRefused")<{ reason: string }> {}
export const rejectProspect = (reason: string) => Effect.fail(new ProspectRefused({ reason }))
export const prospectScope = (ctx: Pick<ToolContext,"accountId"|"businessId">) => Effect.gen(function*() {
 if (!(yield* (yield* BusinessRepository).getScoped(ctx.accountId,ctx.businessId))) return yield* Effect.fail(new AgentNotInScope())
})
export const digest = (s: string) => createHash("sha256").update(s).digest("hex")
export const publicWebsite = (raw?: string) => {
 try { const u = new URL(raw ?? ""); return ["https:","http:"].includes(u.protocol) && !u.username && !u.password && u.hostname.includes(".") ? u.href : null } catch { return null }
}
export const createProspectList = (ctx: ToolContext, raw: unknown) => Effect.gen(function*() {
 yield* prospectScope(ctx)
 const input = yield* Schema.decodeUnknown(Input.CreateList)(raw), sql = yield* SqlClient.SqlClient
 return yield* sql.withTransaction(Effect.gen(function*(){
  yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${`prospect-lists:${ctx.businessId}`},0))`
  const count=Number((yield* sql`SELECT count(*) AS n FROM prospect_lists WHERE business_id=${ctx.businessId}`)[0]?.["n"])
  const existing=(yield* sql`SELECT id,name FROM prospect_lists WHERE business_id=${ctx.businessId} AND name=${input.name.trim()}`)[0]
  if(existing)return existing
  if(count>=100)return yield* rejectProspect("ListLimitHundred")
  return (yield* sql`INSERT INTO prospect_lists(business_id,name,created_by) VALUES(${ctx.businessId},${input.name.trim()},${ctx.userId}) RETURNING id,name`)[0]!
 }))
})
export const importProspects = (ctx: ToolContext, raw: unknown) => Effect.gen(function*() {
 yield* prospectScope(ctx)
 const input = yield* Schema.decodeUnknown(Input.ImportProspects)(raw), sql = yield* SqlClient.SqlClient
 return yield* sql.withTransaction(Effect.gen(function*() {
  const list = (yield* sql`SELECT id FROM prospect_lists WHERE id=${input.listId} AND business_id=${ctx.businessId} FOR UPDATE`)[0]
  const evidence = (yield* sql`SELECT operation,findings,observed_at FROM research_observations WHERE id=${input.observationId} AND account_id=${ctx.accountId}
   AND business_id=${ctx.businessId} AND operation IN ('local_business.read','places.search') AND status='OBSERVED'`)[0]
  if (!list || !evidence) return yield* Effect.fail(new AgentNotInScope())
  if (evidence["operation"] === "places.search") return yield* importMapPlaces(ctx, input.listId, input.observationId, evidence["findings"], evidence["observed_at"] as Date)
  const parsed = Schema.decodeUnknownEither(Input.PlaceObservation)(evidence["findings"])
  if (parsed._tag === "Left") return yield* rejectProspect("ImportRequiresMapsSearchObservation")
  const count = Number((yield* sql`SELECT count(*) AS n FROM prospects WHERE list_id=${input.listId}`)[0]?.["n"])
  let imported = 0, skipped = 0
  for (const rawPlace of parsed.right.answer.places.slice(0,50)) {
   const decoded = Schema.decodeUnknownEither(Input.Place)(rawPlace)
   if (decoded._tag === "Left") { skipped++; continue }
   const p = decoded.right, website = publicWebsite(p.website)
   const identity = digest(p.placeId ?? (p.cid !== undefined ? String(p.cid) : `${p.title.toLowerCase()}|${p.address ?? ""}|${website ?? ""}`))
   const existing = (yield* sql`SELECT id,rating,website FROM prospects WHERE list_id=${input.listId} AND identity_key=${identity}`)[0]
   if (!existing && count + imported >= 1000) { skipped++; continue }
   const saved = (yield* sql`INSERT INTO prospects(business_id,list_id,identity_key,name,website,phone,address,rating,review_count,observation_id,observed_at)
    VALUES(${ctx.businessId},${input.listId},${identity},${p.title},${website},${p.phoneNumber?.slice(0,100) ?? null},${p.address?.slice(0,1000) ?? null},${p.rating ?? null},${p.ratingCount ?? null},${input.observationId},${evidence["observed_at"] as Date})
    ON CONFLICT(list_id,identity_key) DO UPDATE SET name=EXCLUDED.name,website=EXCLUDED.website,phone=EXCLUDED.phone,address=EXCLUDED.address,
     rating=EXCLUDED.rating,review_count=EXCLUDED.review_count,observation_id=EXCLUDED.observation_id,observed_at=EXCLUDED.observed_at,revision=prospects.revision+1,updated_at=now()
     WHERE prospects.observed_at <= EXCLUDED.observed_at RETURNING id`)[0]
   if (!saved) { skipped++; continue }
   yield* sql`INSERT INTO prospect_evidence(prospect_id,observation_id,snapshot) VALUES(${saved["id"] as string},${input.observationId},${JSON.stringify(p)}::jsonb) ON CONFLICT DO NOTHING`
   const signals = [
    ...(!website ? ["NO_LISTED_WEBSITE"] : []),
    ...(p.rating !== undefined && p.rating <= 3.5 ? ["LOW_RATING"] : []),
    ...(p.ratingCount !== undefined && p.ratingCount < 10 ? ["FEW_REVIEWS"] : []),
    ...(existing?.["rating"] !== null && existing?.["rating"] !== undefined && p.rating !== undefined && p.rating < Number(existing["rating"]) ? ["RATING_DROPPED"] : []),
   ]
   for(const kind of signals) yield* sql`INSERT INTO prospect_signals(prospect_id,observation_id,kind) VALUES(${saved["id"] as string},${input.observationId},${kind}) ON CONFLICT DO NOTHING`
   imported++
  }
  return { imported, skipped, limit:1000 }
 }))
})
/** Businesses from the built-in map search into a list: up to 300 a time and 1,000 a list, deduplicated by their map identity. */
const importMapPlaces = (ctx: Pick<ToolContext,"businessId">, listId: string, observationId: string, findings: unknown, observedAt: Date) => Effect.gen(function*() {
 const sql = yield* SqlClient.SqlClient
 const parsed = Schema.decodeUnknownEither(Input.MapObservation)(findings)
 if (parsed._tag === "Left") return yield* rejectProspect("ImportRequiresMapsSearchObservation")
 const count = Number((yield* sql`SELECT count(*) AS n FROM prospects WHERE list_id=${listId}`)[0]?.["n"])
 let imported = 0, skipped = 0
 for (const raw of parsed.right.places.slice(0, 300)) {
  const d = Schema.decodeUnknownEither(Input.MapPlace)(raw)
  if (d._tag === "Left") { skipped++; continue }
  const p = d.right, website = publicWebsite(p.website ?? undefined), identity = digest(`osm:${p.osmId}`)
  const exists = (yield* sql`SELECT id FROM prospects WHERE list_id=${listId} AND identity_key=${identity}`)[0]
  if (!exists && count + imported >= 1000) { skipped++; continue }
  const email = p.email && Input.EmailPattern.test(p.email) ? p.email.toLowerCase() : null
  const socials = p.socials.filter(x => x.url).slice(0, 10)
  const saved = (yield* sql`INSERT INTO prospects(business_id,list_id,identity_key,name,website,phone,address,observation_id,observed_at,category,city,socials,public_email)
   VALUES(${ctx.businessId},${listId},${identity},${p.name},${website},${p.phone?.slice(0,100) ?? null},${p.address?.slice(0,1000) ?? null},${observationId},${observedAt},
    ${(p.kind ?? parsed.right.category).slice(0,80)},${(p.city ?? parsed.right.area).slice(0,120)},${JSON.stringify(socials)}::jsonb,${email})
   ON CONFLICT(list_id,identity_key) DO UPDATE SET name=EXCLUDED.name,website=EXCLUDED.website,phone=EXCLUDED.phone,address=EXCLUDED.address,category=EXCLUDED.category,city=EXCLUDED.city,
    socials=EXCLUDED.socials,public_email=coalesce(prospects.public_email,EXCLUDED.public_email),observation_id=EXCLUDED.observation_id,observed_at=EXCLUDED.observed_at,revision=prospects.revision+1,updated_at=now()
   WHERE prospects.observed_at <= EXCLUDED.observed_at RETURNING id`)[0]
  if (!saved) { skipped++; continue }
  yield* sql`INSERT INTO prospect_evidence(prospect_id,observation_id,snapshot) VALUES(${saved["id"] as string},${observationId},${JSON.stringify(p)}::jsonb) ON CONFLICT DO NOTHING`
  if (!website) yield* sql`INSERT INTO prospect_signals(prospect_id,observation_id,kind) VALUES(${saved["id"] as string},${observationId},'NO_LISTED_WEBSITE') ON CONFLICT DO NOTHING`
  imported++
 }
 return { imported, skipped, limit: 1000 }
})

/** Built-in search and import in one step: businesses of one kind in one city, from open map data, into a list. */
export const findProspects = (ctx: ToolContext, raw: unknown) => Effect.gen(function*() {
 yield* prospectScope(ctx)
 const input = yield* Schema.decodeUnknown(Input.FindProspects)(raw), sql = yield* SqlClient.SqlClient
 if (!(yield* sql`SELECT id FROM prospect_lists WHERE id=${input.listId} AND business_id=${ctx.businessId}`)[0]) return yield* Effect.fail(new AgentNotInScope())
 const research = yield* runResearch(ctx, { capability: "places.search", question: `Find ${input.category} businesses in ${input.city} for a prospect list`.slice(0, 500),
  input: { category: input.category, city: input.city, ...(input.country ? { country: input.country } : {}), limit: 300 } })
 const data = research.data as { status?: string; observationId?: string; recovery?: string }
 if (data.status !== "OBSERVED" || !data.observationId) return { found: 0, imported: 0, status: data.status ?? "UNAVAILABLE", note: data.recovery ?? "No businesses found." }
 const result = yield* importProspects(ctx, { listId: input.listId, observationId: data.observationId })
 return { ...result, observationId: data.observationId, status: "OBSERVED" }
})

/** OpenRecord reads each prospect's own website and records what it finds: flags, published emails, social accounts and the people named. */
export const checkProspectWebsites = (ctx: Pick<ToolContext,"accountId"|"businessId">, raw: unknown) => Effect.gen(function*() {
 yield* prospectScope(ctx)
 const input = yield* Schema.decodeUnknown(Input.CheckWebsites)(raw), sql = yield* SqlClient.SqlClient
 const rows = yield* sql`SELECT id,website FROM prospects WHERE business_id=${ctx.businessId} AND list_id=${input.listId} AND website IS NOT NULL
  AND (checked_at IS NULL OR checked_at < now()-interval '7 days') ORDER BY checked_at NULLS FIRST,updated_at DESC LIMIT ${input.limit ?? 25}`
 const net = yield* researchNet
 const now = new Date()
 const checks = yield* Effect.forEach(rows, r => Effect.promise(() => checkWebsite(net, String(r["website"]), now).catch(() => null)).pipe(Effect.map(check => ({ id: String(r["id"]), check }))), { concurrency: 4 })
 let checked = 0
 for (const { id, check } of checks) {
  if (!check) continue
  checked++
  const email = check.emails.find(e => Input.EmailPattern.test(e)) ?? null
  yield* sql`UPDATE prospects SET website_check=${JSON.stringify(check)}::jsonb,checked_at=now(),public_email=coalesce(public_email,${email}),
   socials=CASE WHEN jsonb_array_length(socials)=0 THEN ${JSON.stringify(check.socials)}::jsonb ELSE socials END WHERE id=${id}`
  yield* sql`DELETE FROM prospect_signals WHERE prospect_id=${id} AND observation_id IS NULL`
  for (const kind of check.signals) yield* sql`INSERT INTO prospect_signals(prospect_id,observation_id,kind) VALUES(${id},NULL,${kind}) ON CONFLICT DO NOTHING`
  for (const person of check.people.slice(0, 20)) yield* sql`INSERT INTO prospect_people(prospect_id,name,role,email,linkedin,source_url) VALUES(${id},${person.name.slice(0,120)},${person.role?.slice(0,120) ?? null},
   ${person.email && Input.EmailPattern.test(person.email) ? person.email.toLowerCase() : null},${person.linkedin?.slice(0,300) ?? null},${person.source.slice(0,600)})
   ON CONFLICT(prospect_id,name) DO UPDATE SET role=coalesce(EXCLUDED.role,prospect_people.role),email=coalesce(EXCLUDED.email,prospect_people.email),linkedin=coalesce(EXCLUDED.linkedin,prospect_people.linkedin)`
 }
 const remaining = Number((yield* sql`SELECT count(*) AS n FROM prospects WHERE list_id=${input.listId} AND website IS NOT NULL AND (checked_at IS NULL OR checked_at < now()-interval '7 days')`)[0]?.["n"])
 return { checked, remaining, note: "Flags are OpenRecord's reading of each website now. Published emails are not verified and are not permission to contact." }
})

/** What outreach got back, by kind of business, by flag and by subject line: sent, delivered, replied, won and lost. Replies and wins are the stages the team records. */
export const readOutreachResults = (ctx: Pick<ToolContext,"accountId"|"businessId">) => Effect.gen(function*() {
 yield* prospectScope(ctx)
 const sql = yield* SqlClient.SqlClient
 const sent = sql`SELECT DISTINCT ON (m.prospect_id) m.prospect_id, m.subject, m.status, p.category, p.stage,
  (SELECT coalesce(array_agg(DISTINCT s.kind),'{}') FROM prospect_signals s WHERE s.prospect_id=p.id AND s.kind<>'EMAIL_FOUND') AS flags
  FROM outreach_messages m JOIN prospects p ON p.id=m.prospect_id WHERE m.business_id=${ctx.businessId} AND m.status IN ('ACCEPTED','DELIVERED','BOUNCED','COMPLAINED','UNKNOWN')
  ORDER BY m.prospect_id, m.created_at`
 const rows = (yield* sent) as ReadonlyArray<Record<string, unknown>>
 type Tally = { sent: number; delivered: number; bounced: number; replied: number; won: number; lost: number }
 const tally = (list: ReadonlyArray<Record<string, unknown>>): Tally => ({
  sent: list.length, delivered: list.filter(r => r["status"] === "DELIVERED").length, bounced: list.filter(r => r["status"] === "BOUNCED" || r["status"] === "COMPLAINED").length,
  replied: list.filter(r => ["REPLIED","WON"].includes(String(r["stage"]))).length, won: list.filter(r => r["stage"] === "WON").length, lost: list.filter(r => r["stage"] === "LOST").length })
 const by = (key: (r: Record<string, unknown>) => ReadonlyArray<string>) => {
  const groups = new Map<string, Array<Record<string, unknown>>>()
  for (const r of rows) for (const k of key(r)) groups.set(k, [...(groups.get(k) ?? []), r])
  return [...groups.entries()].map(([name, list]) => ({ name, ...tally(list), replyRatePct: list.length ? Math.round(tally(list).replied / list.length * 1000) / 10 : 0 })).sort((a, b) => b.sent - a.sent).slice(0, 15)
 }
 return {
  total: tally(rows),
  byCategory: by(r => [String(r["category"] ?? "Unknown")]),
  byFlag: by(r => (r["flags"] as string[] | null)?.length ? r["flags"] as string[] : ["No flags"]),
  bySubject: by(r => [String(r["subject"])]),
  note: "One row per business contacted (its first email). Replied and won are the stages your team recorded, not read from inboxes. Small groups say little: under 10 sent is an anecdote, not a pattern.",
 }
})

/** A recorded reply, win or loss after outreach becomes a lesson the agent starts every chat with. */
const outreachLesson = (ctx: Pick<ToolContext,"accountId"|"businessId"|"userId">, prospectId: string, stage: string) => Effect.gen(function*() {
 const sql = yield* SqlClient.SqlClient
 const r = (yield* sql`SELECT p.name,p.category,m.subject,
  (SELECT string_agg(DISTINCT s.kind, ', ') FROM prospect_signals s WHERE s.prospect_id=p.id AND s.kind<>'EMAIL_FOUND') AS flags
  FROM prospects p JOIN outreach_messages m ON m.prospect_id=p.id AND m.status IN ('ACCEPTED','DELIVERED')
  WHERE p.id=${prospectId} AND p.business_id=${ctx.businessId} ORDER BY m.created_at LIMIT 1`)[0]
 if (!r) return
 const outcome = stage === "WON" ? "became a customer" : stage === "REPLIED" ? "replied" : "said no"
 yield* rememberLesson(ctx, `Outreach: ${String(r["name"])} (${String(r["category"] ?? "business")}${r["flags"] ? `, flagged ${String(r["flags"]).toLowerCase().replace(/_/g, " ")}` : ""}) ${outcome} after the email "${String(r["subject"])}".`, "OUTCOME_NOTE")
}).pipe(Effect.catchAllCause(() => Effect.void))

export const readProspecting = (ctx: Pick<ToolContext,"accountId"|"businessId">, browse:typeof Input.BrowseProspects.Type = {}) => Effect.gen(function*() {
 yield* prospectScope(ctx)
 const sql = yield* SqlClient.SqlClient
 const lists = yield* sql`SELECT l.id,l.name,count(p.id)::int AS count FROM prospect_lists l LEFT JOIN prospects p ON p.list_id=l.id
 WHERE l.business_id=${ctx.businessId} GROUP BY l.id ORDER BY l.created_at DESC LIMIT 100`
 const listId=browse.listId ?? (typeof lists[0]?.["id"] === "string" ? lists[0]["id"] : null)
 const offset=browse.offset ?? 0
 const prospects = yield* sql`SELECT p.*,l.name AS list_name,
  (SELECT coalesce(array_agg(DISTINCT s.kind),'{}') FROM prospect_signals s WHERE s.prospect_id=p.id) AS signal_kinds,
  (SELECT coalesce(json_agg(json_build_object('name',pp.name,'role',pp.role,'email',pp.email,'linkedin',pp.linkedin) ORDER BY pp.name),'[]') FROM prospect_people pp WHERE pp.prospect_id=p.id) AS people
  FROM prospects p JOIN prospect_lists l ON l.id=p.list_id WHERE p.business_id=${ctx.businessId} AND p.list_id=${listId} ORDER BY p.updated_at DESC,p.id LIMIT 100 OFFSET ${offset}`
 const monitors = yield* sql`SELECT * FROM prospect_monitors WHERE business_id=${ctx.businessId} ORDER BY next_run_at LIMIT 100`
 const signals = yield* sql`SELECT s.*,p.name FROM prospect_signals s JOIN prospects p ON p.id=s.prospect_id WHERE p.business_id=${ctx.businessId} ORDER BY s.created_at DESC LIMIT 100`
 const messages = yield* sql`SELECT m.id,m.prospect_id,p.name AS prospect_name,m.recipient,m.sender,m.subject,m.body,m.status,m.provider_id,m.failure,m.created_at FROM outreach_messages m JOIN prospects p ON p.id=m.prospect_id WHERE m.business_id=${ctx.businessId} ORDER BY m.created_at DESC LIMIT 100`
 const settings = (yield* sql`SELECT sender,postal_address,revision FROM outreach_settings WHERE business_id=${ctx.businessId}`)[0] ?? null
 const connected = (yield* credentialFor(ctx.businessId,"resend")) !== null
 return { listId,offset,nextOffset:prospects.length===100?offset+100:null,lists,prospects,monitors,messages,signals,settings,emailConnected:connected,coverage:"Prospects are paginated in groups of 100 within the selected list. Newest 100 lists, signals, monitors and messages. Research contacts are not verified or opted in. Delivery and business outcomes are separate." }
})
export const createProspectMonitor = (ctx: ToolContext, raw: unknown) => Effect.gen(function*() {
 yield* prospectScope(ctx)
 const input = yield* Schema.decodeUnknown(Input.CreateMonitor)(raw), sql = yield* SqlClient.SqlClient
 if (!(yield* sql`SELECT id FROM prospect_lists WHERE id=${input.listId} AND business_id=${ctx.businessId}`)[0]) return yield* Effect.fail(new AgentNotInScope())
 return (yield* sql`INSERT INTO prospect_monitors(business_id,list_id,query,created_by) VALUES(${ctx.businessId},${input.listId},${input.query},${ctx.userId})
 ON CONFLICT(list_id,query) DO UPDATE SET query=EXCLUDED.query RETURNING id,enabled`)[0]!
})
export const setProspectContact = (ctx: ToolContext, raw: unknown) => Effect.gen(function*() {
 yield* prospectScope(ctx)
 const i = yield* Schema.decodeUnknown(Input.Contact)(raw), sql = yield* SqlClient.SqlClient, email = i.email.toLowerCase()
 return yield* sql.withTransaction(Effect.gen(function*() {
  yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${`outreach:${ctx.businessId}`},0))`
  const p = (yield* sql`SELECT id FROM prospects WHERE id=${i.prospectId} AND business_id=${ctx.businessId} AND contact_revision=${i.revision} FOR UPDATE`)[0]
  if (!p) return yield* rejectProspect("ContactChangedRefreshFirst")
  if (i.state === "OPTED_IN" && (yield* sql`SELECT 1 FROM outreach_suppressions WHERE business_id=${ctx.businessId} AND email=${email}`)[0]) return yield* rejectProspect("RecipientSuppressed")
  yield* sql`UPDATE prospects SET email=${email},contact_state=${i.state},consent_note=${i.note},consent_by=${ctx.userId},contact_revision=contact_revision+1,revision=revision+1,updated_at=now() WHERE id=${i.prospectId}`
  if (i.state === "SUPPRESSED") yield* sql`INSERT INTO outreach_suppressions(business_id,email,reason) VALUES(${ctx.businessId},${email},'OPERATOR') ON CONFLICT DO NOTHING`
  yield* sql`UPDATE outreach_messages SET status='CANCELLED',failure='ContactChanged' WHERE prospect_id=${i.prospectId} AND status IN ('DRAFT','APPROVED')`
  return { saved:true }
 }))
})
export const prepareOutreach = (ctx: ToolContext, raw: unknown) => Effect.gen(function*() {
 yield* prospectScope(ctx)
 const i = yield* Schema.decodeUnknown(Input.DraftEmail)(raw), sql = yield* SqlClient.SqlClient
 return yield* sql.withTransaction(Effect.gen(function*() {
  const p = (yield* sql`SELECT * FROM prospects WHERE id=${i.prospectId} AND business_id=${ctx.businessId} FOR UPDATE`)[0]
  const s = (yield* sql`SELECT * FROM outreach_settings WHERE business_id=${ctx.businessId} FOR SHARE`)[0]
  if (!p) return yield* Effect.fail(new AgentNotInScope())
  if (!s || !p["email"]) return yield* rejectProspect("SenderAndContactRequired")
  if (p["contact_state"] === "SUPPRESSED") return yield* rejectProspect("RecipientSuppressed")
  const origin = process.env["PUBLIC_API_BASE_URL"] ?? process.env["APP_BASE_URL"] ?? "http://localhost:3001"
  const key = digest(JSON.stringify([i.prospectId,p["email"],p["contact_revision"],s["revision"],i.subject,i.body,origin]))
  const existing = (yield* sql`SELECT id,status FROM outreach_messages WHERE business_id=${ctx.businessId} AND request_key=${key}`)[0]
  if (existing) return existing
  const u = new URL(origin)
  if (u.username || u.password || !["https:","http:"].includes(u.protocol)) return yield* rejectProspect("InvalidPublicApiUrl")
  const token = randomBytes(32).toString("hex")
  const link = new URL(`/api/outreach/unsubscribe/${token}`,u).href
  const body = `${i.body.trim()}\n\n${String(s["postal_address"])}\nUnsubscribe: ${link}`
  return (yield* sql`INSERT INTO outreach_messages(business_id,prospect_id,recipient,sender,subject,body,contact_revision,sender_revision,request_key,unsubscribe_digest,prepared_by)
  VALUES(${ctx.businessId},${i.prospectId},${p["email"] as string},${s["sender"] as string},${i.subject},${body},${Number(p["contact_revision"])},${Number(s["revision"])},${key},${digest(token)},${ctx.userId}) RETURNING id,status`)[0]!
 }))
})
export const approveOutreach = (ctx: ToolContext, id: string) => Effect.gen(function*() {
 yield* prospectScope(ctx)
 const sql = yield* SqlClient.SqlClient
 return yield* sql.withTransaction(Effect.gen(function*() {
  yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${`outreach:${ctx.businessId}`},0))`
  const m = (yield* sql`SELECT m.id,m.body FROM outreach_messages m JOIN prospects p ON p.id=m.prospect_id JOIN outreach_settings s ON s.business_id=m.business_id
   WHERE m.id=${id} AND m.business_id=${ctx.businessId} AND m.status='DRAFT' AND p.contact_state='OPTED_IN'
   AND p.email=m.recipient AND p.contact_revision=m.contact_revision AND s.revision=m.sender_revision
   AND NOT EXISTS(SELECT 1 FROM outreach_suppressions x WHERE x.business_id=m.business_id AND x.email=m.recipient) FOR UPDATE OF m,p,s`)[0]
  if (!m) return yield* rejectProspect("StaleDraftOrOptInRequired")
  if (!(yield* credentialFor(ctx.businessId,"resend"))) return yield* rejectProspect("ResendNotConnected")
  const base = new URL(process.env["PUBLIC_API_BASE_URL"] ?? process.env["APP_BASE_URL"] ?? "http://localhost:3001")
  if (base.protocol !== "https:" || /(^|\.)(localhost|local|internal)$/.test(base.hostname) || base.hostname === "127.0.0.1") return yield* rejectProspect("PublicHttpsUnsubscribeUrlRequired")
  const footer = String(m["body"]).split("Unsubscribe: ").at(-1) ?? ""
  if (!footer.startsWith(`${base.origin}/api/outreach/unsubscribe/`)) return yield* rejectProspect("PublicUnsubscribeUrlChangedPrepareAgain")
  const n = Number((yield* sql`SELECT count(*) AS n FROM outreach_messages WHERE business_id=${ctx.businessId} AND approved_at>now()-interval '24 hours'`)[0]?.["n"])
  if (n >= 20) return yield* rejectProspect("DailySendLimit")
  yield* sql`UPDATE outreach_messages SET status='APPROVED',approved_by=${ctx.userId},approved_at=now() WHERE id=${id}`
  return { approved:true }
 }))
})
export const prospectDeclarations: ReadonlyArray<ToolDeclaration> = [
 { name:"read_prospects",description:"Read prospect lists (100 per page by listId and offset): each business's flags, website check, people, stage and contact permission, plus monitors and email states. Research contacts are not opt-in.",parametersJsonSchema:JSONSchema.make(Input.BrowseProspects) },
 { name:"create_prospect_list",description:"Create or reuse a named prospect list.",parametersJsonSchema:JSONSchema.make(Input.CreateList) },
 { name:"import_prospects",description:"Import businesses into a list from a saved places.search or local_business.read search observation. Grants no permission to contact.",parametersJsonSchema:JSONSchema.make(Input.ImportProspects) },
 { name:"find_prospects",description:"Built in, worldwide, no account: find one kind of business (category) in a city from open map data into a list. Give the country code for common city names.",parametersJsonSchema:JSONSchema.make(Input.FindProspects) },
 { name:"check_prospect_websites",description:"Built in: read up to 40 prospects' websites in a list and record flags (website down, no HTTPS, outdated, no online booking or ordering, no social links, runs ads), published emails and named people. Repeat for the rest.",parametersJsonSchema:JSONSchema.make(Input.CheckWebsites) },
 { name:"read_outreach_results",description:"Read outreach outcomes (sent, delivered, replied, won, lost) by kind of business, flag and subject. Read it before writing outreach.",parametersJsonSchema:JSONSchema.make(Schema.Struct({})) },
 { name:"propose_prospect_monitor",description:"Propose a paused daily search for a list (\"dentist in Austin, US\"); the operator turns it on.",parametersJsonSchema:JSONSchema.make(Input.CreateMonitor) },
 { name:"prepare_outreach_email",description:"Save one email draft for the operator's exact approval. Needs a sender and contact; sending needs recorded opt-in. Sends nothing.",parametersJsonSchema:JSONSchema.make(Input.DraftEmail) },
]
export const dispatchProspecting = (ctx: ToolContext,name: string,raw: unknown) => Effect.gen(function*() {
 const data = yield* (name === "read_prospects" ? readProspecting(ctx,yield* Schema.decodeUnknown(Input.BrowseProspects)(raw)) : name === "create_prospect_list" ? createProspectList(ctx,raw) : name === "import_prospects" ? importProspects(ctx,raw) : name === "find_prospects" ? findProspects(ctx,raw) : name === "read_outreach_results" ? readOutreachResults(ctx) : name === "check_prospect_websites" ? checkProspectWebsites(ctx,raw) : name === "propose_prospect_monitor" ? createProspectMonitor(ctx,raw) : prepareOutreach(ctx,raw))
 return { summary:"Prospecting records updated or read; no message sent and no monitor enabled",citations:[],data }
})

export const prospectingApi = (withSession: WithSession) => {
 const route = (action: string) => operatorSessionFor(withSession)(session => Effect.gen(function*() {
  const { params } = yield* HttpRouter.RouteContext
  const id = Schema.decodeUnknownEither(Schema.UUID)(params["id"])
  if (id._tag === "Left") return yield* json(422,{_tag:"InvalidRequest"})
  const ctx = { accountId:session.accountId,userId:session.userId,businessId:id.right }
  yield* prospectScope(ctx)
  if (action === "read") {
   const url=new URL((yield* HttpServerRequest.HttpServerRequest).url,"http://localhost")
   const raw=Object.fromEntries(url.searchParams)
   const browse=decode(Input.BrowseProspects,{...raw,...(raw["offset"]!==undefined?{offset:Number(raw["offset"])}:{})})
   if(!browse)return yield* json(422,{_tag:"InvalidRequest"})
   return yield* json(200,yield* readProspecting(ctx,browse),{"cache-control":"no-store"})
  }
  const raw = yield* readJson, sql = yield* SqlClient.SqlClient
  let data: unknown
  if (action === "list") data=yield* createProspectList(ctx,raw)
  else if (action === "import") data=yield* importProspects(ctx,raw)
  else if (action === "find") data=yield* findProspects(ctx,raw)
  else if (action === "check") data=yield* checkProspectWebsites(ctx,raw)
  else if (action === "monitor") data=yield* createProspectMonitor(ctx,raw)
  else if (action === "contact") data=yield* setProspectContact(ctx,raw)
  else if (action === "draft") data=yield* prepareOutreach(ctx,raw)
  else if (action === "approve") { const i=decode(Input.Id,raw); if(!i)return yield* json(422,{_tag:"InvalidRequest"}); data=yield* approveOutreach(ctx,i.id) }
  else if (action === "cancel") { const i=decode(Input.Id,raw); if(!i)return yield* json(422,{_tag:"InvalidRequest"}); data=yield* sql`UPDATE outreach_messages SET status='CANCELLED' WHERE id=${i.id} AND business_id=${ctx.businessId} AND status IN ('DRAFT','APPROVED') RETURNING id` }
  else if (action === "sender") {
   const i=decode(Input.Sender,raw); if(!i)return yield* json(422,{_tag:"InvalidRequest"})
   data=yield* sql`INSERT INTO outreach_settings(business_id,sender,postal_address,updated_by) VALUES(${ctx.businessId},${i.sender.toLowerCase()},${i.postalAddress},${ctx.userId}) ON CONFLICT(business_id) DO UPDATE SET sender=EXCLUDED.sender,postal_address=EXCLUDED.postal_address,revision=outreach_settings.revision+1,updated_by=EXCLUDED.updated_by,updated_at=now() RETURNING revision`
  } else if (action === "stage") {
   const i=decode(Input.ProspectStage,raw); if(!i)return yield* json(422,{_tag:"InvalidRequest"})
   data=yield* sql`UPDATE prospects SET stage=${i.stage},notes=${i.notes},revision=revision+1,updated_at=now() WHERE id=${i.prospectId} AND business_id=${ctx.businessId} AND revision=${i.revision} RETURNING id`
   if(Array.isArray(data) && !data.length)return yield* rejectProspect("ProspectChangedRefreshFirst")
   if(["REPLIED","WON","LOST"].includes(i.stage)) yield* outreachLesson(ctx,i.prospectId,i.stage)
  } else {
   const i=decode(Input.ToggleMonitor,raw); if(!i)return yield* json(422,{_tag:"InvalidRequest"})
   data=yield* sql.withTransaction(Effect.gen(function*(){
    yield* sql`SELECT pg_advisory_xact_lock(hashtextextended(${`monitor:${ctx.businessId}`},0))`
    const enabled=Number((yield* sql`SELECT count(*) AS n FROM prospect_monitors WHERE business_id=${ctx.businessId} AND enabled AND id<>${i.id}`)[0]?.["n"])
    if(i.enabled && enabled>=10)return yield* rejectProspect("MonitorLimitTen")
    return yield* sql`UPDATE prospect_monitors SET enabled=${i.enabled},enabled_by=${ctx.userId},revision=revision+1 WHERE id=${i.id} AND business_id=${ctx.businessId} RETURNING id`
   }))
  }
  return yield* json(200,{data},{"cache-control":"no-store"})
 })).pipe(Effect.catchAll(e=> e._tag === "NotAuthenticated" ? json(401,{_tag:"NotAuthenticated"}) : e instanceof AgentNotInScope ? json(404,{_tag:"NotFound"}) : e instanceof ProspectRefused ? json(409,{_tag:"ProspectRefused",reason:e.reason}) : e._tag === "ParseError" ? json(422,{_tag:"InvalidRequest"}) : json(503,{_tag:"ProspectingUnavailable"})))
 return ["list","import","find","check","monitor","contact","draft","approve","cancel","sender","stage","toggle"].reduce((router,action)=>HttpRouter.concat(router,HttpRouter.empty.pipe(HttpRouter.post(`/api/businesses/:id/prospects/${action}`,route(action)))),HttpRouter.empty.pipe(HttpRouter.get("/api/businesses/:id/prospects",route("read"))))
}
