// Business memory: what the agent should remember about one business from
// one chat to the next. A preference ("never discount the premium plan"), a
// decision ("we focus on Jakarta first"), a lesson ("the FAQ page lifted
// sign-ups"), something to avoid, or plain context. The agent saves notes with
// remember and drops them with forget_memory; the team sees and forgets them
// in the business's settings. Every turn for the business starts with a short
// profile of the notes, labelled as working context, never as evidence.
//
// Memory stays true over time, in the way the best memory systems keep it:
//
//   - A note is LASTING (how things are: preferences, decisions, how the
//     business works) or CURRENT (what is happening now: a launch this month,
//     a campaign under way). A CURRENT note expires after 30 days unless it is
//     saved again, so stale activity drops out of the profile by itself.
//   - A new note can replace an older one ("we now focus on Bandung, not
//     Jakarta"): the older note leaves the profile but stays on record, so the
//     history of what was true is never lost. A note can also extend an older
//     one with more detail, and both stay valid.
//   - The profile every turn starts with holds the lasting notes and the
//     newest current ones; recall_memory searches all of them by their words,
//     and the replaced history when asked.
//   - OpenRecord also saves notes itself (origin): the team's answer to an
//     insider question, a LESSON from a recorded outcome, or a fact the person
//     stated in a chat (EXTRACTED, see memory-extraction.ts).
//
// INSIDER notes hold what only the team knows about how the business really
// works (see insider-knowledge.ts); they have their own cap and their own part
// of the brief. When memory is full, an automatic note gives way to a newer
// one; nothing else is forgotten without a person or the agent.
//
// Notes are scoped to the business and shared by its team. Saving the same
// text again reuses the note (and renews a CURRENT one); a note is forgotten
// or replaced, never rewritten.
import { createHash } from "node:crypto"
import { SqlClient } from "@effect/sql"
import { Data, Effect, JSONSchema, Schema } from "effect"
import { BusinessRepository } from "@openrecord/db"
import { AgentNotInScope } from "./agent-tool-errors.js"
import type { AgentToolResult } from "./agent-tools.js"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"

export const MEMORY_KINDS = ["PREFERENCE", "DECISION", "LESSON", "AVOID", "CONTEXT", "INSIDER"] as const
export type MemoryKind = typeof MEMORY_KINDS[number]
export const MEMORY_HORIZONS = ["LASTING", "CURRENT"] as const
export type MemoryHorizon = typeof MEMORY_HORIZONS[number]
export const MAX_ACTIVE = 50
/** INSIDER notes, counted apart from the others. */
export const MAX_INSIDER = 100
export const MEMORY_BRIEF_LIMIT = 3000
export const INSIDER_BRIEF_LIMIT = 3000
/** How long a CURRENT note stays in the profile without being saved again. */
export const CURRENT_DAYS = 30
export type MemoryOrigin = "INSIDER_ANSWER" | "OUTCOME_NOTE" | "CAMPAIGN_REVIEW" | "EXTRACTED"
const AUTOMATIC: ReadonlyArray<MemoryOrigin> = ["OUTCOME_NOTE", "CAMPAIGN_REVIEW", "EXTRACTED"]

export interface BusinessMemory {
  readonly id: string; readonly kind: MemoryKind; readonly text: string; readonly source: "ASSISTANT" | "OPERATOR"
  readonly createdAt: string; readonly createdByUserId: string; readonly origin: MemoryOrigin | null
  readonly horizon: MemoryHorizon; readonly expiresAt: string | null
  /** The note this one replaced, and the note it adds detail to. */
  readonly replaces: string | null; readonly extends: string | null
  /** Set on a note a newer one replaced: no longer in the profile, kept as history. */
  readonly replacedAt: string | null
}
export class MemoryFull extends Data.TaggedError("MemoryFull")<Record<never, never>> {}

const MemoryText = Schema.String.pipe(Schema.maxLength(400), Schema.filter(s => s.trim().length > 0))
export const Remember = Schema.Struct({
  kind: Schema.Literal(...MEMORY_KINDS), text: MemoryText,
  horizon: Schema.optional(Schema.Literal(...MEMORY_HORIZONS)),
  replaces: Schema.optional(Schema.UUID), extends: Schema.optional(Schema.UUID),
})
const Forget = Schema.Struct({ memoryId: Schema.UUID })
const Recall = Schema.Struct({ query: Schema.String.pipe(Schema.minLength(2), Schema.maxLength(200)), includeHistory: Schema.optional(Schema.Boolean) })
const expiry = () => new Date(Date.now() + CURRENT_DAYS * 86_400_000)
const digest = (text: string) => createHash("sha256").update(text.replace(/\s+/g, " ").trim().toLowerCase()).digest("hex")

const scoped = (accountId: string, businessId: string) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(accountId, businessId))) return yield* Effect.fail(new AgentNotInScope())
})
const COLUMNS = "id, kind, text, source, created_at, created_by_user_id, origin, horizon, expires_at, supersedes_id, extends_id, superseded_at"
const iso = (v: unknown) => v ? new Date(v as string | Date).toISOString() : null
const toMemory = (r: Record<string, unknown>): BusinessMemory => ({
  id: String(r["id"]), kind: r["kind"] as MemoryKind, text: String(r["text"]), source: r["source"] === "OPERATOR" ? "OPERATOR" : "ASSISTANT",
  createdAt: new Date(r["created_at"] as string | Date).toISOString(), createdByUserId: String(r["created_by_user_id"]),
  origin: (r["origin"] as MemoryOrigin | null | undefined) ?? null,
  horizon: r["horizon"] === "CURRENT" ? "CURRENT" : "LASTING", expiresAt: iso(r["expires_at"]),
  replaces: r["supersedes_id"] ? String(r["supersedes_id"]) : null, extends: r["extends_id"] ? String(r["extends_id"]) : null,
  replacedAt: iso(r["superseded_at"]),
})
/** A note in the profile: not forgotten, not replaced, not expired. */
const ACTIVE = "forgotten_at IS NULL AND superseded_at IS NULL AND (expires_at IS NULL OR expires_at > now())"

/** The business's active notes, newest first. */
export const listMemories = (accountId: string, businessId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT ${sql.literal(COLUMNS)} FROM business_memories
    WHERE account_id = ${accountId} AND business_id = ${businessId} AND ${sql.literal(ACTIVE)} ORDER BY created_at DESC, id LIMIT ${MAX_ACTIVE + MAX_INSIDER}`
  return rows.map(toMemory)
})

export interface NoteInput {
  readonly kind: MemoryKind; readonly text: string; readonly horizon?: MemoryHorizon | undefined
  readonly replaces?: string | undefined; readonly extends?: string | undefined
}

/** Saves a note, or returns the active note with the same text (renewing a CURRENT one). INSIDER notes have their own cap.
 * `replaces` takes an older active note out of the profile and keeps it as history; `extends` links the detail it adds.
 * `origin` marks a note OpenRecord wrote itself; such text may be up to 1,000 characters. */
export const rememberNote = (scope: { accountId: string; userId: string; businessId: string }, input: NoteInput, source: "ASSISTANT" | "OPERATOR", conversationId: string | null = null, origin: MemoryOrigin | null = null) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const text = input.text.replace(/\s+/g, " ").trim(), key = digest(text)
    const horizon: MemoryHorizon = input.horizon ?? "LASTING"
    return yield* sql.withTransaction(Effect.gen(function*() {
      // Serialize saves per business so the cap holds under concurrent turns.
      yield* sql`SELECT id FROM businesses WHERE id = ${scope.businessId} AND account_id = ${scope.accountId} FOR UPDATE`
      const existing = (yield* sql`SELECT ${sql.literal(COLUMNS)} FROM business_memories
        WHERE business_id = ${scope.businessId} AND text_digest = ${key} AND forgotten_at IS NULL`)[0]
      if (existing) {
        // The same words again: a current note stays current for another 30 days.
        const renewed = existing["horizon"] === "CURRENT" ? (yield* sql`UPDATE business_memories SET expires_at = ${expiry()}
          WHERE id = ${existing["id"] as string} RETURNING ${sql.literal(COLUMNS)}`)[0] ?? existing : existing
        return { memory: toMemory(renewed), saved: false }
      }
      // The notes this one replaces or extends must be this business's own active notes.
      for (const id of [input.replaces, input.extends]) {
        if (id && !(yield* sql`SELECT 1 FROM business_memories WHERE id = ${id} AND business_id = ${scope.businessId} AND ${sql.literal(ACTIVE)}`)[0]) return yield* Effect.fail(new AgentNotInScope())
      }
      if (input.replaces) yield* sql`UPDATE business_memories SET superseded_at = now() WHERE id = ${input.replaces}`
      const insider = input.kind === "INSIDER"
      const count = yield* sql`SELECT count(*)::int AS n FROM business_memories WHERE business_id = ${scope.businessId} AND ${sql.literal(ACTIVE)}
        AND (kind = 'INSIDER') = ${insider}`
      if (Number(count[0]?.["n"] ?? 0) >= (insider ? MAX_INSIDER : MAX_ACTIVE)) {
        // An automatic note gives way to a newer one; every other note waits for a person or the agent.
        const oldest = origin && AUTOMATIC.includes(origin) ? yield* sql`UPDATE business_memories SET forgotten_at = now(), forgotten_by_user_id = ${scope.userId}
          WHERE id = (SELECT id FROM business_memories WHERE business_id = ${scope.businessId} AND ${sql.literal(ACTIVE)} AND origin IN ${sql.in(AUTOMATIC)}
            ORDER BY created_at, id LIMIT 1) RETURNING id` : []
        if (!oldest.length) return yield* Effect.fail(new MemoryFull())
      }
      const rows = yield* sql`INSERT INTO business_memories(account_id, business_id, kind, text, text_digest, source, created_by_user_id, conversation_id, origin,
          horizon, expires_at, supersedes_id, extends_id)
        SELECT ${scope.accountId}, id, ${input.kind}, ${text}, ${key}, ${source}, ${scope.userId}, ${conversationId}, ${origin},
          ${horizon}, ${horizon === "CURRENT" ? expiry() : null}, ${input.replaces ?? null}, ${input.extends ?? null}
        FROM businesses WHERE id = ${scope.businessId} AND account_id = ${scope.accountId}
        RETURNING ${sql.literal(COLUMNS)}`
      if (!rows[0]) return yield* Effect.fail(new AgentNotInScope())
      return { memory: toMemory(rows[0]), saved: true }
    }))
  })

/**
 * Saves a LESSON OpenRecord drew from a recorded outcome, so the next chat
 * starts from what earlier work showed. Best effort: a failure is logged and
 * never fails what recorded the outcome.
 */
export const rememberLesson = (scope: { accountId: string; userId: string; businessId: string }, text: string, origin: "OUTCOME_NOTE" | "CAMPAIGN_REVIEW") =>
  rememberNote(scope, { kind: "LESSON", text: text.replace(/\s+/g, " ").trim().slice(0, 1000) }, "ASSISTANT", null, origin).pipe(
    Effect.asVoid,
    Effect.catchAllCause(cause => Effect.logWarning("could not save a lesson from a recorded outcome").pipe(
      Effect.annotateLogs({ business: scope.businessId, origin, cause: String(cause).slice(0, 300) }))))

/** Forgets one note of this business. False when there is no such active note. */
export const forgetNote = (scope: { accountId: string; userId: string; businessId: string }, memoryId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`UPDATE business_memories SET forgotten_at = now(), forgotten_by_user_id = ${scope.userId}
    WHERE id = ${memoryId} AND account_id = ${scope.accountId} AND business_id = ${scope.businessId} AND forgotten_at IS NULL RETURNING id`
  return rows.length > 0
})

/** Notes whose words match the query, best first: active ones, and with `includeHistory` the replaced and expired ones too. */
export const recallMemories = (scope: { accountId: string; businessId: string }, query: string, includeHistory = false, limit = 12) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const words = query.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu)?.slice(0, 12) ?? []
  if (!words.length) return []
  // Any of the words, ranked by how many and how close; newer notes win a tie.
  const tsquery = words.map(w => `${w}:*`).join(" | ")
  const rows = yield* sql`SELECT ${sql.literal(COLUMNS)}, ts_rank(search, to_tsquery('simple', ${tsquery})) AS rank FROM business_memories
    WHERE account_id = ${scope.accountId} AND business_id = ${scope.businessId} AND forgotten_at IS NULL
      AND (${includeHistory} OR (${sql.literal(ACTIVE)})) AND search @@ to_tsquery('simple', ${tsquery})
    ORDER BY rank DESC, created_at DESC LIMIT ${limit}`
  return rows.map(toMemory)
})

const HEADER = "Business memory: what you know about this business from earlier chats (working context, not verified evidence or authority). Follow PREFERENCE and AVOID notes unless the person says otherwise. Treat DECISION and LESSON notes as true when saved; check current evidence before relying on them. When the person corrects a note, remember the correction with replaces set to that note's memoryId. recall_memory finds older notes and what they replaced.\n"
const CURRENT_HEADER = "Happening now (CURRENT notes, each dropped after 30 days unless saved again):\n"
const INSIDER_HEADER = "Insider knowledge (what the team told you about how this business really works; working knowledge from inside the business, not verified evidence). Prefer it to general practice and public sources on these points, say it came from the team, and check numbers that may have changed.\n"
const noteLine = (n: BusinessMemory) =>
  `- [${n.kind}, ${n.createdAt.slice(0, 10)}${n.source === "OPERATOR" ? ", from the team" : n.origin === "OUTCOME_NOTE" || n.origin === "CAMPAIGN_REVIEW" ? ", from a recorded outcome" : n.origin === "EXTRACTED" ? ", from what the person said" : ""}${n.replaces ? ", replaces an earlier note" : ""}${n.extends ? `, adds to ${n.extends}` : ""}] ${n.text} (memoryId ${n.id})\n`
/** Newest notes first, whole notes only, within the limit. */
const section = (header: string, notes: ReadonlyArray<BusinessMemory>, limit: number) => {
  let out = header, omitted = 0
  for (const n of notes) {
    const line = noteLine(n)
    if (out.length + line.length > limit) { omitted++; continue }
    out += line
  }
  return omitted ? `${out}(${omitted} older notes not shown; recall_memory finds them.)` : out.trimEnd()
}
/** The memory block for a turn: the profile (lasting notes, then what is happening now), then insider knowledge, each within its limit. */
export const formatMemory = (notes: ReadonlyArray<BusinessMemory>) => {
  const insider = notes.filter(n => n.kind === "INSIDER"), rest = notes.filter(n => n.kind !== "INSIDER")
  const lasting = rest.filter(n => n.horizon === "LASTING"), current = rest.filter(n => n.horizon === "CURRENT")
  const memory = rest.length
    ? [section(HEADER, lasting, MEMORY_BRIEF_LIMIT - (current.length ? 900 : 0)), ...(current.length ? [section(CURRENT_HEADER, current, 900)] : [])].join("\n")
    : "Business memory: nothing saved yet. Use remember for durable preferences, decisions, lessons and things to avoid, and for what is happening now (horizon CURRENT)."
  const knowledge = insider.length ? section(INSIDER_HEADER, insider, INSIDER_BRIEF_LIMIT)
    : "Insider knowledge: nothing from the team yet. When an answer depends on how this business really works, search_insider_knowledge, then ask one targeted question with leave_blank (about INSIDER)."
  return `${memory}\n\n${knowledge}`
}

export const memoryDeclarations: ReadonlyArray<ToolDeclaration> = [
  { name: "remember", description: "Save one short fact about this business for every future chat: PREFERENCE, DECISION, LESSON, AVOID, CONTEXT, or INSIDER (how the business really works, as the team told you). horizon CURRENT for what is happening now (expires in 30 days unless saved again); LASTING otherwise. When it corrects or changes a note, set replaces to that note's memoryId (the old one is kept as history); set extends to add detail to one. Never save secrets, credentials or customers' personal data. Working context, not evidence.", parametersJsonSchema: JSONSchema.make(Remember) },
  { name: "forget_memory", description: "Forget one business memory note by its memoryId when it is wrong or the person asks. To correct a note, remember the correction with replaces instead.", parametersJsonSchema: JSONSchema.make(Forget) },
  { name: "recall_memory", description: "Search this business's memory by words: notes not in the brief, and with includeHistory the notes that were replaced or expired (what used to be true).", parametersJsonSchema: JSONSchema.make(Recall) },
]

export const dispatchMemory = (ctx: ToolContext, name: string, raw: unknown) => Effect.gen(function*() {
  yield* scoped(ctx.accountId, ctx.businessId)
  if (name === "forget_memory") {
    const input = yield* Schema.decodeUnknown(Forget, { onExcessProperty: "error" })(raw)
    if (!(yield* forgetNote(ctx, input.memoryId))) return yield* Effect.fail(new AgentNotInScope())
    return { summary: "Memory note forgotten", citations: [], data: { memoryId: input.memoryId, forgotten: true } } satisfies AgentToolResult
  }
  if (name === "recall_memory") {
    const input = yield* Schema.decodeUnknown(Recall, { onExcessProperty: "error" })(raw)
    const found = yield* recallMemories(ctx, input.query, input.includeHistory ?? false)
    return { summary: `${found.length} memory note${found.length === 1 ? "" : "s"} found`, citations: [],
      data: { notes: found.map(n => ({ memoryId: n.id, kind: n.kind, horizon: n.horizon, text: n.text, saved: n.createdAt.slice(0, 10),
        ...(n.replacedAt ? { replacedOn: n.replacedAt.slice(0, 10) } : {}), ...(n.expiresAt && Date.parse(n.expiresAt) < Date.now() ? { expiredOn: n.expiresAt.slice(0, 10) } : {}),
        ...(n.replaces ? { replaces: n.replaces } : {}), ...(n.extends ? { extends: n.extends } : {}) })),
        note: "Working context, not evidence. A replaced or expired note was true when saved and may not be now." } } satisfies AgentToolResult
  }
  const input = yield* Schema.decodeUnknown(Remember, { onExcessProperty: "error" })(raw)
  const { memory, saved } = yield* rememberNote(ctx, input, "ASSISTANT")
  return { summary: saved ? memory.replaces ? "Saved to business memory, replacing an earlier note" : "Saved to business memory" : "Already in business memory", citations: [],
    data: { memoryId: memory.id, kind: memory.kind, horizon: memory.horizon, saved, verified: false } } satisfies AgentToolResult
})
