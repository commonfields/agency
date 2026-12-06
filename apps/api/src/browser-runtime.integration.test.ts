import { randomUUID } from "node:crypto"
import { fork, type ChildProcess } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve, join } from "node:path"
import { describe, it, expect } from "vitest"
import { ConfigProvider, Effect, Redacted, Schema } from "effect"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import pg from "pg"
import { browserCommand, awaitBrowserResult } from "./browser-queue.js"
import { decideBrowserAction } from "./browser-service.js"
const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite =
  url && process.env["OPENRECORD_BROWSER_RUNTIME"] === "1"
    ? describe
    : describe.skip
suite(
  "browser across separate worker/API processes (Chromium, no model calls)",
  () => {
    it("streams real frames and executes only the owner's approved action once", async () => {
      const pool = new pg.Pool({ connectionString: url }),
        db = PgClient.layer({ url: Redacted.make(url) })
      const secret = "TEST-cross-process-browser-secret-123456789012345"
      const config = ConfigProvider.fromMap(
        new Map([["SESSION_SECRET", secret]]),
      )
      const run = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
        Effect.runPromise(
          effect.pipe(Effect.provide(db), Effect.withConfigProvider(config)),
        )
      const home = await mkdtemp(join(tmpdir(), "openrecord-browser-proof-"))
      let child: ChildProcess | undefined
      let account: string | undefined
      try {
        account = (
          await pool.query(
            "INSERT INTO accounts(name) VALUES('TEST Chromium') RETURNING id",
          )
        ).rows[0].id
        const user = (
          await pool.query(
            "INSERT INTO users(email,password_hash) VALUES($1,'TEST') RETURNING id",
            [`browser-live-${randomUUID()}@example.test`],
          )
        ).rows[0].id as string
        await pool.query(
          "INSERT INTO account_users(account_id,user_id) VALUES($1,$2)",
          [account, user],
        )
        const business = (
          await pool.query(
            "INSERT INTO businesses(account_id,name) VALUES($1,'TEST Chromium') RETURNING id",
            [account],
          )
        ).rows[0].id as string
        const scope = {
          accountId: String(account),
          userId: user,
          businessId: business,
        }
        child = fork(resolve("scripts/browser-proof-host.ts"), [], {
          execArgv: ["--import", "tsx"],
          env: {
            ...process.env,
            TEST_DATABASE_URL: url,
            DATABASE_URL: url,
            SESSION_SECRET: secret,
            OPENRECORD_BROWSER_HOME: home,
          },
          stdio: ["ignore", "ignore", "ignore", "ipc"],
        })
        const host = child
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Browser test host did not start")),
            20000,
          )
          host.once("message", () => {
            clearTimeout(timer)
            resolve()
          })
          host.once("exit", () => {
            clearTimeout(timer)
            reject(new Error("Browser test host exited before startup"))
          })
        })
        const tool = (name: string, input: Record<string, unknown> = {}) =>
          run(browserCommand(scope, { kind: "TOOL", name, input }))
        const opened = await tool("browser_open", {
          url: "https://example.com",
          newTab: true,
        })
        expect(opened["tool"]).toMatchObject({
          data: { title: "Example Domain" },
        })
        const snapshot = await tool("browser_snapshot", { includeImage: true })
        expect(snapshot["tool"]).toMatchObject({
          media: [{ mimeType: "image/jpeg", upload: expect.any(String) }],
          data: { visibleText: expect.stringMatching(/\S/) },
        })
        const status = await tool("browser_status")
        const Tab = Schema.Struct({
          sessionId: Schema.UUID,
          tabId: Schema.String,
          title: Schema.String,
        })
        const readStatus = (value: unknown) =>
          Schema.decodeUnknownSync(
            Schema.Struct({
              data: Schema.Struct({ tabs: Schema.NonEmptyArray(Tab) }),
            }),
          )(value).data.tabs[0]
        const tab = readStatus(status["tool"])
        const frame = await run(
          browserCommand(scope, {
            kind: "FRAME",
            sessionId: tab.sessionId,
            tabId: tab.tabId,
          }),
        )
        expect(frame["frame"]).toMatchObject({
          image: expect.stringMatching(/^\/9j\//),
          sessionId: tab.sessionId,
        })
        const proposal = await tool("browser_evaluate", {
          expression:
            'document.title = "Approved " + (Number(document.title.match(/\\d+$/)?.[0] ?? 0) + 1)',
        })
        const getProposal = (value: unknown) => {
          const { data } = Schema.decodeUnknownSync(
            Schema.Struct({
              data: Schema.Struct({
                browserActionId: Schema.UUID,
                requestHash: Schema.String,
              }),
            }),
          )(value)
          return { id: data.browserActionId, hash: data.requestHash }
        }
        const action = getProposal(proposal["tool"])
        expect(readStatus((await tool("browser_status"))["tool"]).title).toBe(
          "Example Domain",
        )
        expect(
          await run(decideBrowserAction(scope, action.id, action.hash, true)),
        ).toEqual({ status: "QUEUED" })
        expect(await run(awaitBrowserResult(scope, action.id))).toMatchObject({
          status: "DONE",
        })
        await run(decideBrowserAction(scope, action.id, action.hash, true))
        expect(readStatus((await tool("browser_status"))["tool"]).title).toBe(
          "Approved 1",
        )
        // Exercise the real CDP JPEG capture and FFmpeg encoder, not just metadata.
        expect((await tool("browser_record_start"))["tool"]).toMatchObject({
          summary: "Recording this tab",
        })
        await tool("browser_snapshot")
        const recorded = Schema.decodeUnknownSync(
          Schema.Struct({ data: Schema.Struct({ recordingId: Schema.UUID }) }),
        )((await tool("browser_record_stop"))["tool"])
        const video = (
          await pool.query(
            "SELECT bytes,size_bytes,duration_ms FROM agent_browser_recordings WHERE id=$1 AND user_id=$2",
            [recorded.data.recordingId, user],
          )
        ).rows[0]
        expect(video.bytes.subarray(0, 4).toString("hex")).toBe("1a45dfa3")
        expect(video.size_bytes).toBeGreaterThan(100)
        expect(video.duration_ms).toBeGreaterThanOrEqual(0)
        const stale = getProposal(
          (
            await tool("browser_evaluate", {
              expression: 'document.title = "Must not run"',
            })
          )["tool"],
        )
        await run(
          browserCommand(scope, {
            kind: "CONTROL",
            sessionId: tab.sessionId,
            tabId: tab.tabId,
            owner: "person",
          }),
        )
        await run(decideBrowserAction(scope, stale.id, stale.hash, true))
        expect(await run(awaitBrowserResult(scope, stale.id))).toMatchObject({
          refused: "STALE_BROWSER",
        })
        expect(readStatus((await tool("browser_status"))["tool"]).title).toBe(
          "Approved 1",
        )
      } finally {
        if (child && child.exitCode === null) {
          const host = child
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              host.kill("SIGKILL")
              resolve()
            }, 5000)
            host.once("exit", () => {
              clearTimeout(timer)
              resolve()
            })
            host.kill("SIGTERM")
          })
        }
        if (account)
          await pool.query("DELETE FROM accounts WHERE id=$1", [account])
        await pool.query("DELETE FROM browser_host")
        await pool.end()
        await rm(home, { recursive: true, force: true })
      }
    }, 120000)
  },
)
