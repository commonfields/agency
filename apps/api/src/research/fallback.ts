import { Effect, Schema } from "effect"
import type { AgentToolResult } from "../agent-tools.js"

export const FallbackInput = Schema.Struct({
  question: Schema.String.pipe(Schema.minLength(10),Schema.maxLength(500)),
  attempts: Schema.Array(Schema.Struct({ capability: Schema.String.pipe(Schema.minLength(3),Schema.maxLength(100)),input: Schema.Record({ key: Schema.String,value: Schema.Unknown }) })).pipe(Schema.minItems(1),Schema.maxItems(4)),
  continueOnNoData: Schema.optional(Schema.Boolean),
})
const Status = Schema.Struct({ status: Schema.String })
const STOP = new Set(["QUOTA_REACHED","QUOTA","INSUFFICIENT_BALANCE","BUDGET_EXCEEDED","BUDGET_REACHED","PAYMENT_REQUIRED","BALANCE_EXHAUSTED","CANCELLED","PENDING","IN_FLIGHT"])

/** Explicit bounded attempts, each through the normal durable observation/charge path. */
export const researchFallback = <E,R>(input: typeof FallbackInput.Type, run: (attempt: typeof FallbackInput.Type.attempts[number]) => Effect.Effect<AgentToolResult,E,R>) => Effect.gen(function*() {
  const attempts: Array<{ capability: string; status: string; result: AgentToolResult }> = []
  for (const attempt of input.attempts) {
    const result = yield* run(attempt)
    const parsed = Schema.decodeUnknownOption(Status)(result.data)
    const status = parsed._tag === "Some" ? parsed.value.status : "UNKNOWN"
    attempts.push({ capability: attempt.capability,status,result })
    if (status === "OBSERVED" || (status === "NO_DATA" && !input.continueOnNoData) || STOP.has(status)) break
  }
  const last = attempts.at(-1)!
  return { summary: `${last.status}: ${attempts.length} of ${input.attempts.length} explicitly requested research routes attempted`,citations: attempts.flatMap(a => a.result.citations),data: {
    status: last.status,selectedCapability: last.capability,attempts,
    note: "Every attempted provider may charge independently. No hidden retries or substituted product. Each attempt retains its scoped observation, collector, coverage and failure; a budget, quota, cancellation or in-flight result stops the chain.",
  } } satisfies AgentToolResult
})
