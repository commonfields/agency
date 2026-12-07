// Leaving blanks: a choice that is the person's to make, asked without
// stopping. The agent names the question, offers a few answers and says what
// it assumes, then carries on with that assumption. The question shows at
// once beside the work (its TOOL_COMPLETED event carries it) and stays on the
// reply. An answer given while the run works reaches it as a note between
// steps (migration 0087); one given later is an ordinary message.
//
// A question about how the business really works (about INSIDER: margins,
// sales cycle, who decides, why customers leave) is also kept for the team,
// and their answer is saved as insider knowledge (insider-knowledge.ts). A
// choice question writes nothing.
import { randomUUID } from "node:crypto"
import { Effect, JSONSchema, Schema } from "effect"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"
import { recordInsiderQuestion } from "./insider-knowledge.js"
import type { AgentToolResult } from "./agent-tools.js"

export const LEAVE_BLANK = "leave_blank"
export const MAX_BLANKS_PER_REPLY = 3

const Blank = Schema.Struct({
  question: Schema.String.pipe(Schema.trimmed(), Schema.minLength(3), Schema.maxLength(140)),
  options: Schema.optionalWith(Schema.Array(Schema.String.pipe(Schema.trimmed(), Schema.minLength(1), Schema.maxLength(40))).pipe(Schema.maxItems(4)), { default: () => [] }),
  assumed: Schema.String.pipe(Schema.trimmed(), Schema.minLength(1), Schema.maxLength(80)),
  about: Schema.optionalWith(Schema.Literal("CHOICE", "INSIDER"), { default: () => "CHOICE" as const }),
  why: Schema.optional(Schema.String.pipe(Schema.trimmed(), Schema.maxLength(200))),
})
/** A question left for the person, as the client draws it. */
export interface BlankRef { readonly id: string; readonly question: string; readonly options: ReadonlyArray<string>; readonly assumed: string }

export const blankDeclaration: ToolDeclaration = {
  name: LEAVE_BLANK,
  description: "Leave a question for the person without stopping your work: a choice that is theirs to make and that you cannot read with your tools (a claim to confirm, the audience, tone, a number they did not give). Give the question in a few plain words, up to 4 short answers to pick from, and the answer you will assume meanwhile. Then carry on using the assumed answer; never wait for a reply. If the person answers while you work, their answer arrives as a message before a later step: use it then. Use it for real choices only, at most 3 per request, and never for anything your tools can read. Say in your answer which assumptions you made. about INSIDER: something only the team knows about how the business works; their answer is kept for future chats. Never ask what the brief already covers.",
  parametersJsonSchema: JSONSchema.make(Blank),
}

export const leaveBlank = (args: unknown) => Schema.decodeUnknown(Blank, { onExcessProperty: "error" })(args).pipe(Effect.map((b): AgentToolResult => {
  const blank: BlankRef = { id: randomUUID(), question: b.question, options: b.options.slice(0, 4), assumed: b.assumed }
  return { summary: `Asked: ${b.question} Assuming: ${b.assumed}`, citations: [],
    data: { blank, about: b.about, note: b.about === "INSIDER"
      ? "Shown to the person and kept for the team; their answer is saved as insider knowledge. Continue with the assumed answer now, label what rests on it INFERRED, and do not wait."
      : "Shown to the person. Continue with the assumed answer now; do not wait." } }
}))

/** leave_blank in a business turn: an INSIDER question is also kept for the team. Keeping it is best effort; the question is shown either way. */
export const leaveBlankFor = (ctx: ToolContext, args: unknown) => leaveBlank(args).pipe(Effect.tap(result => {
  const data = result.data as { blank?: BlankRef; about?: string } | null
  if (data?.about !== "INSIDER" || !data.blank) return Effect.void
  const why = (args as { why?: unknown } | null)?.why
  return recordInsiderQuestion(ctx, { question: data.blank.question, why: typeof why === "string" ? why.trim() : "", assumed: data.blank.assumed }).pipe(
    Effect.catchAllCause(cause => Effect.logWarning("could not keep an insider question").pipe(Effect.annotateLogs({ business: ctx.businessId, cause: String(cause).slice(0, 300) }))))
}))

/** The blank a leave_blank result carries, if any. */
export const blankOf = (result: AgentToolResult): BlankRef | undefined => {
  const b = (result.data as { blank?: BlankRef } | null)?.blank
  return b && typeof b.id === "string" && typeof b.question === "string" ? b : undefined
}
