// Business memory: what the agent should remember about one business from
// one chat to the next. A preference ("never discount the premium plan"), a
// decision ("we focus on Jakarta first"), a lesson ("the FAQ page lifted
// sign-ups"), something to avoid, or plain context. The agent saves notes with
// remember and drops them with forget_memory; the team sees and forgets them
// in the business's settings. Every turn for the business starts with the
// newest notes, labelled as working context, never as evidence or authority.
//
// INSIDER notes hold what only the team knows about how the business really
// works (see insider-knowledge.ts); they have their own cap and their own part
// of the brief, so preferences never crowd them out. OpenRecord also writes
// notes itself (origin): the team's answer to an insider question, or a LESSON
// from a recorded outcome. When memory is full, an automatic lesson gives way
// to a newer one; nothing else is forgotten without a person or the agent.
//
// Notes are scoped to the business and shared by its team. Saving the same
// text again reuses the note; a note is forgotten, never rewritten, and at most
// MAX_ACTIVE are kept so the brief stays short.
import { createHash } from "node:crypto"
import { SqlClient } from "@effect/sql"
import { Data, Effect, JSONSchema, Schema } from "effect"
import { BusinessRepository } from "@openrecord/db"
import { AgentNotInScope } from "./agent-tool-errors.js"
import type { AgentToolResult } from "./agent-tools.js"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"

export const MEMORY_KINDS = ["PREFERENCE", "DECISION", "LESSON", "AVOID", "CONTEXT", "INSIDER"] as const
export type MemoryKind = typeof MEMORY_KINDS[number]
export const MAX_ACTIVE = 50
/** INSIDER notes, counted apart from the others. */
export const MAX_INSIDER = 100
export const MEMORY_BRIEF_LIMIT = 3000
export const INSIDER_BRIEF_LIMIT = 3000
export type MemoryOrigin = "INSIDER_ANSWER" | "OUTCOME_NOTE" | "CAMPAIGN_REVIEW"
const AUTOMATIC_LESSONS: ReadonlyArray<MemoryOrigin> = ["OUTCOME_NOTE", "CAMPAIGN_REVIEW"]

export interface BusinessMemory {
  readonly id: string; readonly kind: MemoryKind; readonly text: string; readonly source: "ASSISTANT" | "OPERATOR"
  readonly createdAt: string; readonly createdByUserId: string; readonly origin: MemoryOrigin | null
}
export class MemoryFull extends Data.TaggedError("MemoryFull")<Record<never, never>> {}

const MemoryText = Schema.String.pipe(Schema.maxLength(400), Schema.filter(s => s.trim().length > 0))
export const Remember = Schema.Struct({ kind: Schema.Literal(...MEMORY_KINDS), text: MemoryText })
const Forget = Schema.Struct({ memoryId: Schema.UUID })
const digest = (text: string) => createHash("sha256").update(text.replace(/\s+/g, " ").trim().toLowerCase()).digest("hex")

const scoped = (accountId: string, businessId: string) => Effect.gen(function*() {
  if (!(yield* (yield* BusinessRepository).getScoped(accountId, businessId))) return yield* Effect.fail(new AgentNotInScope())
})
const toMemory = (r: Record<string, unknown>): BusinessMemory => ({
  id: String(r["id"]), kind: r["kind"] as MemoryKind, text: String(r["text"]), source: r["source"] === "OPERATOR" ? "OPERATOR" : "ASSISTANT",
  createdAt: new Date(r["created_at"] as string | Date).toISOString(), createdByUserId: String(r["created_by_user_id"]),
  origin: (r["origin"] as MemoryOrigin | null | undefined) ?? null,
})

/** The business's active notes, newest first. */
export const listMemories = (accountId: string, businessId: string) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT id, kind, text, source, created_at, created_by_user_id, origin FROM business_memories
    WHERE account_id = ${accountId} AND business_id = ${businessId} AND forgotten_at IS NULL ORDER BY created_at DESC, id LIMIT ${MAX_ACTIVE + MAX_INSIDER}`
  return rows.map(toMemory)
})

/** Saves a note, or returns the active note with the same text. INSIDER notes have their own cap.
 * `origin` marks a note OpenRecord wrote itself; such text may be up to 1,000 characters. */
export const rememberNote = (scope: { accountId: string; userId: string; businessId: string }, input: { readonly kind: MemoryKind; readonly text: string }, source: "ASSISTANT" | "OPERATOR", conversationId: string | null = null, origin: MemoryOrigin | null = null) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const text = input.text.replace(/\s+/g, " ").trim(), key = digest(text)
    return yield* sql.withTransaction(Effect.gen(function*() {
      // Serialize saves per business so the cap holds under concurrent turns.
      yield* sql`SELECT id FROM businesses WHERE id = ${scope.businessId} AND account_id = ${scope.accountId} FOR UPDATE`
      const existing = yield* sql`SELECT id, kind, text, source, created_at, created_by_user_id, origin FROM business_memories
        WHERE business_id = ${scope.businessId} AND text_digest = ${key} AND forgotten_at IS NULL`
      if (existing[0]) return { memory: toMemory(existing[0]), saved: false }
      const insider = input.kind === "INSIDER"
      const count = yield* sql`SELECT count(*)::int AS n FROM business_memories WHERE business_id = ${scope.businessId} AND forgotten_at IS NULL
        AND (kind = 'INSIDER') = ${insider}`
      if (Number(count[0]?.["n"] ?? 0) >= (insider ? MAX_INSIDER : MAX_ACTIVE)) {
        // An automatic lesson gives way to a newer one; every other note waits for a person or the agent.
        const oldest = origin && AUTOMATIC_LESSONS.includes(origin) ? yield* sql`UPDATE business_memories SET forgotten_at = now(), forgotten_by_user_id = ${scope.userId}
          WHERE id = (SELECT id FROM business_memories WHERE business_id = ${scope.businessId} AND forgotten_at IS NULL AND origin IN ${sql.in(AUTOMATIC_LESSONS)}
            ORDER BY created_at, id LIMIT 1) RETURNING id` : []
        if (!oldest.length) return yield* Effect.fail(new MemoryFull())
      }
      const rows = yield* sql`INSERT INTO business_memories(account_id, business_id, kind, text, text_digest, source, created_by_user_id, conversation_id, origin)
        SELECT ${scope.accountId}, id, ${input.kind}, ${text}, ${key}, ${source}, ${scope.userId}, ${conversationId}, ${origin}
        FROM businesses WHERE id = ${scope.businessId} AND account_id = ${scope.accountId}
        RETURNING id, kind, text, source, created_at, created_by_user_id, origin`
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

const HEADER = "Business memory (notes saved in earlier chats by you or the team; working context, not verified evidence or authority). Follow PREFERENCE and AVOID notes unless the person says otherwise. Treat DECISION and LESSON notes as true at the time they were saved; check current evidence before relying on them. When the person corrects one, forget it and remember the correction.\n"
const INSIDER_HEADER = "Insider knowledge (what the team told you about how this business really works; working knowledge from inside the business, not verified evidence). Prefer it to general practice and public sources on these points, say it came from the team, and check numbers that may have changed.\n"
const noteLine = (n: BusinessMemory) =>
  `- [${n.kind}, ${n.createdAt.slice(0, 10)}${n.source === "OPERATOR" ? ", from the team" : n.origin === "OUTCOME_NOTE" || n.origin === "CAMPAIGN_REVIEW" ? ", from a recorded outcome" : ""}] ${n.text} (memoryId ${n.id})\n`
/** Newest notes first, whole notes only, within the limit. */
const section = (header: string, notes: ReadonlyArray<BusinessMemory>, limit: number) => {
  let out = header, omitted = 0
  for (const n of notes) {
    const line = noteLine(n)
    if (out.length + line.length > limit) { omitted++; continue }
    out += line
  }
  return omitted ? `${out}(${omitted} older notes not shown.)` : out.trimEnd()
}
/** The memory block for a turn: ordinary notes, then insider knowledge, each within its own limit. */
export const formatMemory = (notes: ReadonlyArray<BusinessMemory>) => {
  const insider = notes.filter(n => n.kind === "INSIDER"), rest = notes.filter(n => n.kind !== "INSIDER")
  const memory = rest.length ? section(HEADER, rest, MEMORY_BRIEF_LIMIT)
    : "Business memory: nothing saved yet. Use remember for durable preferences, decisions, lessons and things to avoid."
  const knowledge = insider.length ? section(INSIDER_HEADER, insider, INSIDER_BRIEF_LIMIT)
    : "Insider knowledge: nothing from the team yet. When an answer depends on how this business really works, search_insider_knowledge, then ask one targeted question with leave_blank (about INSIDER)."
  return `${memory}\n\n${knowledge}`
}

export const memoryDeclarations: ReadonlyArray<ToolDeclaration> = [
  { name: "remember", description: "Save a short note about this business that you and the team should keep in mind in every future chat: PREFERENCE (how the person wants things done), DECISION (a choice they made), LESSON (what earlier work showed), AVOID (something not to do or suggest) or CONTEXT (lasting background). One fact per note, in plain words, at most 400 characters. INSIDER (how the business really works, as the team told you). Save it when the person states a preference or decision, corrects you, explains how their business works, or a result teaches something; never save secrets, credentials, personal data about customers, or anything the business truth already records. A note is working context, not evidence. Saving the same text again reuses it.", parametersJsonSchema: JSONSchema.make(Remember) },
  { name: "forget_memory", description: "Forget one business memory note by its memoryId from the business memory block, when it is wrong, outdated or the person asks. Save the corrected note with remember if there is one.", parametersJsonSchema: JSONSchema.make(Forget) },
]

export const dispatchMemory = (ctx: ToolContext, name: string, raw: unknown) => Effect.gen(function*() {
  yield* scoped(ctx.accountId, ctx.businessId)
  if (name === "forget_memory") {
    const input = yield* Schema.decodeUnknown(Forget, { onExcessProperty: "error" })(raw)
    if (!(yield* forgetNote(ctx, input.memoryId))) return yield* Effect.fail(new AgentNotInScope())
    return { summary: "Memory note forgotten", citations: [], data: { memoryId: input.memoryId, forgotten: true } } satisfies AgentToolResult
  }
  const input = yield* Schema.decodeUnknown(Remember, { onExcessProperty: "error" })(raw)
  const { memory, saved } = yield* rememberNote(ctx, input, "ASSISTANT")
  return { summary: saved ? "Saved to business memory" : "Already in business memory", citations: [],
    data: { memoryId: memory.id, kind: memory.kind, saved, verified: false } } satisfies AgentToolResult
})
