// Agent-generated downloadable files: CSV exports, JSON datasets, Markdown
// notes, YAML, XML, TSV, plain text, HTML or SVG files created by the agent
// during a chat turn (migration 0145). Private to the signed-in owner; served
// strictly as attachment downloads with nosniff and sandbox CSP headers.
//
//   GET /api/agent/files                  recent files for the signed-in user
//   GET /api/agent/files/:id/download     download one file's bytes
import { createHash } from "node:crypto"
import { SqlClient } from "@effect/sql"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "@effect/platform"
import { decodeRouteId } from "@openrecord/contracts"
import { type Session } from "@openrecord/db"
import { Effect, JSONSchema, Schema } from "effect"
import { AgentNotInScope } from "./agent-tool-errors.js"
import type { AgentToolResult } from "./agent-tools.js"
import type { ToolContext, ToolDeclaration } from "./agent-registry.js"
import { json, operatorSessionFor, type WithSession } from "./record-routes.js"

export const GENERATED_FILE_MIMES = [
  "text/csv",
  "application/json",
  "text/markdown",
  "text/plain",
  "text/html",
  "application/xml",
  "text/yaml",
  "text/tab-separated-values",
  "image/svg+xml",
] as const
export type GeneratedFileMime = typeof GENERATED_FILE_MIMES[number]

export const MAX_GENERATED_FILE_BYTES = 5 * 1024 * 1024
const PRIVATE = { "cache-control": "no-store" }

export interface GeneratedFileRef {
  readonly id: string
  readonly name: string
  readonly mimeType: GeneratedFileMime
  readonly sizeBytes: number
  readonly description?: string | null | undefined
}

export const GeneratedFileRefSchema = Schema.Struct({
  id: Schema.UUID,
  name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(160)),
  mimeType: Schema.Literal(...GENERATED_FILE_MIMES),
  sizeBytes: Schema.Int.pipe(Schema.between(1, MAX_GENERATED_FILE_BYTES)),
  description: Schema.optional(Schema.NullOr(Schema.String.pipe(Schema.maxLength(240)))),
})

/** Deduplicates generated file refs by ID, keeping at most 10 per reply. */
export const mergeGeneratedFiles = (refs: Iterable<GeneratedFileRef>): GeneratedFileRef[] => {
  const seen = new Map<string, GeneratedFileRef>()
  for (const r of refs) if (seen.has(r.id) || seen.size < 10) seen.set(r.id, r)
  return [...seen.values()]
}

const DEFAULT_EXT: Record<GeneratedFileMime, string> = {
  "text/csv": ".csv",
  "application/json": ".json",
  "text/markdown": ".md",
  "text/plain": ".txt",
  "text/html": ".html",
  "application/xml": ".xml",
  "text/yaml": ".yaml",
  "text/tab-separated-values": ".tsv",
  "image/svg+xml": ".svg",
}

/** Strips path separators, control chars and leading dots; ensures a safe extension. */
export const sanitizeFileName = (raw: string, mimeType: GeneratedFileMime): string => {
  const base = raw
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, " ")
    .replace(/\.{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 140)
    .trim()
  const ext = DEFAULT_EXT[mimeType]
  if (!base) return `export${ext}`
  return /\.[A-Za-z0-9]{1,8}$/.test(base) ? base : `${base}${ext}`
}

const CreateFileInput = Schema.Struct({
  name: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(160)),
  mimeType: Schema.Literal(...GENERATED_FILE_MIMES),
  content: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(MAX_GENERATED_FILE_BYTES)),
  description: Schema.optional(Schema.String.pipe(Schema.maxLength(240))),
})

export const generatedFileDeclarations: ReadonlyArray<ToolDeclaration> = [{
  name: "create_downloadable_file",
  description: "Save a downloadable file (CSV, JSON, Markdown, plain text, HTML, XML, YAML, TSV or SVG) for the user to download directly from this chat reply. Use for structured exports, spreadsheets, data tables, checklists or standalone files beyond rendered marketing artifacts.",
  parametersJsonSchema: JSONSchema.make(CreateFileInput),
}]

export const createGeneratedFile = (
  scope: { readonly accountId: string; readonly userId: string; readonly businessId: string | null; readonly conversationId?: string | null | undefined },
  input: typeof CreateFileInput.Type,
) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const member = yield* sql`SELECT 1 FROM account_users WHERE account_id = ${scope.accountId} AND user_id = ${scope.userId}`
  if (!member.length) return yield* Effect.fail(new AgentNotInScope())
  if (scope.businessId !== null) {
    const owned = yield* sql`SELECT 1 FROM businesses WHERE id = ${scope.businessId} AND account_id = ${scope.accountId}`
    if (!owned.length) return yield* Effect.fail(new AgentNotInScope())
  }
  const name = sanitizeFileName(input.name, input.mimeType)
  const buf = Buffer.from(input.content, "utf8")
  if (buf.byteLength < 1 || buf.byteLength > MAX_GENERATED_FILE_BYTES) {
    return yield* Effect.fail(new AgentNotInScope())
  }
  const sha256 = createHash("sha256").update(buf).digest("hex")
  const description = input.description?.replace(/\s+/g, " ").trim().slice(0, 240) || null
  const conversationId = scope.conversationId ?? null

  if (conversationId) {
    const existing = yield* sql`SELECT id, name, mime_type, size_bytes, description FROM agent_generated_files
      WHERE account_id = ${scope.accountId} AND user_id = ${scope.userId} AND conversation_id = ${conversationId}
        AND name = ${name} AND sha256 = ${sha256} AND expires_at > now() LIMIT 1`
    if (existing[0]) {
      const r = existing[0]
      return {
        id: String(r["id"]),
        name: String(r["name"]),
        mimeType: String(r["mime_type"]) as GeneratedFileMime,
        sizeBytes: Number(r["size_bytes"]),
        description: (r["description"] as string | null) ?? null,
      } satisfies GeneratedFileRef
    }
  }

  const row = (yield* sql`INSERT INTO agent_generated_files(account_id, business_id, user_id, conversation_id, name, mime_type, size_bytes, sha256, bytes, description)
    VALUES (${scope.accountId}, ${scope.businessId}, ${scope.userId}, ${conversationId}, ${name}, ${input.mimeType}, ${buf.byteLength}, ${sha256}, ${buf}, ${description})
    RETURNING id, name, mime_type, size_bytes, description`)[0]!
  return {
    id: String(row["id"]),
    name: String(row["name"]),
    mimeType: String(row["mime_type"]) as GeneratedFileMime,
    sizeBytes: Number(row["size_bytes"]),
    description: (row["description"] as string | null) ?? null,
  } satisfies GeneratedFileRef
})

export const dispatchGeneratedFile = (ctx: ToolContext, raw: unknown): Effect.Effect<AgentToolResult, unknown, SqlClient.SqlClient> => Effect.gen(function*() {
  const input = yield* Schema.decodeUnknown(CreateFileInput, { onExcessProperty: "error" })(raw)
  const file = yield* createGeneratedFile(
    { accountId: ctx.accountId, userId: ctx.userId, businessId: ctx.businessId, conversationId: ctx.conversationId },
    input,
  )
  return {
    summary: `Saved downloadable file "${file.name}" (${file.sizeBytes} bytes)`,
    citations: [],
    data: { file },
    files: [file],
  } satisfies AgentToolResult
})

export const listGeneratedFiles = (
  scope: { readonly accountId: string; readonly userId: string; readonly businessId?: string | null | undefined },
) => Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  const rows = yield* sql`SELECT id, name, mime_type, size_bytes, description, business_id, conversation_id, created_at
    FROM agent_generated_files
    WHERE account_id = ${scope.accountId} AND user_id = ${scope.userId} AND expires_at > now()
      AND (${scope.businessId ?? null}::uuid IS NULL OR business_id = ${scope.businessId ?? null}::uuid)
    ORDER BY created_at DESC, id LIMIT 50`
  return rows.map(r => ({
    id: String(r["id"]),
    name: String(r["name"]),
    mimeType: String(r["mime_type"]) as GeneratedFileMime,
    sizeBytes: Number(r["size_bytes"]),
    description: (r["description"] as string | null) ?? null,
    businessId: r["business_id"] === null ? null : String(r["business_id"]),
    conversationId: r["conversation_id"] === null ? null : String(r["conversation_id"]),
    createdAt: new Date(String(r["created_at"])).toISOString(),
  }))
})

export const agentFilesApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession)
  return HttpRouter.empty.pipe(
    HttpRouter.get("/api/agent/files", operator((session: Session) => Effect.gen(function*() {
      const req = yield* HttpServerRequest.HttpServerRequest
      const rawBusiness = new URL(req.url, "http://localhost").searchParams.get("businessId")?.trim() || null
      if (rawBusiness !== null && decodeRouteId(rawBusiness)._tag === "Left") return yield* json(422, { _tag: "InvalidRequest" })
      const files = yield* listGeneratedFiles({ accountId: session.accountId, userId: session.userId, businessId: rawBusiness })
      return yield* json(200, { files }, PRIVATE)
    })).pipe(Effect.catchAll(e =>
      json(typeof e === "object" && e !== null && "_tag" in e && e._tag === "NotAuthenticated" ? 401 : 500, { _tag: "FilesUnavailable" }),
    ))),
    HttpRouter.get("/api/agent/files/:id/download", operator((session: Session) => Effect.gen(function*() {
      const { params } = yield* HttpRouter.RouteContext
      const id = params["id"] ?? ""
      if (decodeRouteId(id)._tag === "Left") return yield* json(422, { _tag: "InvalidRequest" })
      const sql = yield* SqlClient.SqlClient
      const row = (yield* sql`SELECT name, mime_type, bytes FROM agent_generated_files
        WHERE id = ${id} AND account_id = ${session.accountId} AND user_id = ${session.userId} AND expires_at > now()`)[0]
      if (!row) return yield* json(404, { _tag: "FileNotFound" }, PRIVATE)
      const mime = String(row["mime_type"]) as GeneratedFileMime
      const safeName = sanitizeFileName(String(row["name"]), mime).replace(/"/g, "")
      const bytes = row["bytes"] instanceof Uint8Array ? row["bytes"] : Buffer.from(row["bytes"] as ArrayBuffer)
      return HttpServerResponse.uint8Array(bytes, {
        status: 200,
        headers: {
          "content-type": `${mime}; charset=utf-8`,
          "content-disposition": `attachment; filename="${safeName}"`,
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
          "cache-control": "no-store",
        },
      })
    })).pipe(Effect.catchAll(e =>
      json(typeof e === "object" && e !== null && "_tag" in e && e._tag === "NotAuthenticated" ? 401 : 500, { _tag: "FilesUnavailable" }),
    ))),
  )
}
