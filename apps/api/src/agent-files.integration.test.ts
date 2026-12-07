import { randomUUID } from "node:crypto"
import { HttpApp } from "@effect/platform"
import { PgClient } from "@effect/sql-pg"
import { AuthRepositoryLive } from "@openrecord/db"
import { Effect, Layer, Redacted } from "effect"
import pg from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createConversation, loadConversation, sendConversation } from "./agent-conversations.js"
import { agentFilesApi, createGeneratedFile, sanitizeFileName } from "./agent-files.js"
import { publicMessage } from "./chat-shares.js"
import { requireSession } from "./router.js"

const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite = url ? describe : describe.skip

suite("agent-generated downloadable files (disposable TEST fixtures)", () => {
  let pool: pg.Pool
  const layer = AuthRepositoryLive.pipe(
    Layer.provideMerge(PgClient.layer({ url: Redacted.make(url) })),
  )
  const web = HttpApp.toWebHandlerLayer(
    agentFilesApi(run => Effect.flatMap(requireSession, ({ session }) => run(session))),
    layer,
  )
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.runPromise(Effect.either(effect.pipe(Effect.provide(layer as unknown as Layer.Layer<R>))))

  beforeAll(() => { pool = new pg.Pool({ connectionString: url }) })
  afterAll(async () => { await web.dispose(); await pool.end() })

  const fixture = async (existingAccountId?: string) => {
    const accountId = existingAccountId ?? String((await pool.query("INSERT INTO accounts(name) VALUES ('TEST files') RETURNING id")).rows[0].id)
    const userId = String((await pool.query("INSERT INTO users(email,password_hash) VALUES ($1,'TEST-only') RETURNING id", [`files-${randomUUID()}@example.test`])).rows[0].id)
    await pool.query("INSERT INTO account_users(account_id,user_id) VALUES ($1,$2)", [accountId, userId])
    const businessId = String((await pool.query("INSERT INTO businesses(account_id,name) VALUES ($1,'TEST Files Biz') RETURNING id", [accountId])).rows[0].id)
    const token = randomUUID()
    await pool.query("INSERT INTO sessions(account_id,user_id,token_digest,expires_at) VALUES ($1,$2,encode(sha256(convert_to($3,'UTF8')),'hex'),now()+interval '1 hour')", [accountId, userId, token])
    return { accountId, userId, businessId, token }
  }

  const call = (path: string, token?: string) =>
    web.handler(new Request(`http://localhost${path}`, {
      method: "GET",
      headers: token ? { cookie: `or_session=${token}` } : {},
    }))

  it("sanitizes filenames, deduplicates within a chat, and enforces owner isolation on download", async () => {
    expect(sanitizeFileName("../../secret/report", "text/csv")).toBe("secret report.csv")
    expect(sanitizeFileName("...notes.md", "text/markdown")).toBe("notes.md")

    const owner = await fixture()
    const sibling = await fixture(owner.accountId)
    const foreign = await fixture()

    const chatId = randomUUID()
    await run(createConversation(owner, chatId))

    const csv = "keyword,clicks,impressions\npricing,412,6800\n"
    const first = await run(createGeneratedFile(
      { accountId: owner.accountId, userId: owner.userId, businessId: owner.businessId, conversationId: chatId },
      { name: "keywords", mimeType: "text/csv", content: csv, description: "Top search queries" },
    ))
    if (first._tag !== "Right") throw new Error("createGeneratedFile failed")
    expect(first.right.name).toBe("keywords.csv")
    expect(first.right.sizeBytes).toBe(Buffer.byteLength(csv, "utf8"))

    // Same name + content in the same chat reuses the existing row.
    const second = await run(createGeneratedFile(
      { accountId: owner.accountId, userId: owner.userId, businessId: owner.businessId, conversationId: chatId },
      { name: "keywords", mimeType: "text/csv", content: csv, description: "Top search queries" },
    ))
    if (second._tag !== "Right") throw new Error("dedupe failed")
    expect(second.right.id).toBe(first.right.id)

    // Unauthenticated, malformed, sibling, and foreign requests are refused.
    expect((await call(`/api/agent/files/${first.right.id}/download`)).status).toBe(401)
    expect((await call("/api/agent/files/not-a-uuid/download", owner.token)).status).toBe(422)
    expect((await call(`/api/agent/files/${first.right.id}/download`, sibling.token)).status).toBe(404)
    expect((await call(`/api/agent/files/${first.right.id}/download`, foreign.token)).status).toBe(404)

    // Owner downloads with strict attachment + sandbox headers.
    const dl = await call(`/api/agent/files/${first.right.id}/download`, owner.token)
    expect(dl.status).toBe(200)
    expect(dl.headers.get("content-disposition")).toContain('attachment; filename="keywords.csv"')
    expect(dl.headers.get("x-content-type-options")).toBe("nosniff")
    expect(dl.headers.get("content-security-policy")).toContain("sandbox")
    expect(await dl.text()).toBe(csv)

    // Listing is scoped to the owner.
    const listOwner = await (await call(`/api/agent/files?businessId=${owner.businessId}`, owner.token)).json() as { files: Array<{ id: string }> }
    expect(listOwner.files.map(f => f.id)).toEqual([first.right.id])
    const listSibling = await (await call(`/api/agent/files?businessId=${owner.businessId}`, sibling.token)).json() as { files: Array<{ id: string }> }
    expect(listSibling.files).toEqual([])

    // Stored on agent message in conversation, and hidden from public shares.
    const sent = await run(sendConversation(owner, {
      message: "Export top queries as CSV",
      conversationId: chatId,
      requestId: randomUUID(),
      revision: 0,
    }, () => Effect.succeed({
      reply: "Here is your CSV export.",
      title: "Query export",
      citations: [],
      toolCalls: [],
      usage: [],
      provider: "gemini" as const,
      requestedModel: "fixture",
      files: [first.right],
    })))
    expect(sent._tag).toBe("Right")
    const loaded = await run(loadConversation(owner, chatId))
    if (loaded._tag !== "Right" || !loaded.right) throw new Error("missing conversation")
    const agentMsg = loaded.right.messages[1]!
    expect(agentMsg.files).toEqual([first.right])

    const pub = publicMessage(agentMsg as unknown as Record<string, unknown>)
    expect(JSON.stringify(pub)).not.toContain(first.right.id)
    expect(JSON.stringify(pub)).not.toContain("keywords.csv")

    // Expired file is no longer downloadable.
    await pool.query("UPDATE agent_generated_files SET expires_at = now() - interval '1 minute' WHERE id = $1", [first.right.id])
    expect((await call(`/api/agent/files/${first.right.id}/download`, owner.token)).status).toBe(404)
  })
})
