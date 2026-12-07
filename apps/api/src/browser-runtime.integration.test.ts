import { randomUUID } from "node:crypto"
import { fork, type ChildProcess } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve, join } from "node:path"
import { describe, it, expect, onTestFailed } from "vitest"
import { ConfigProvider, Effect, Redacted, Schema } from "effect"
import { PgClient } from "@effect/sql-pg"
import { SqlClient } from "@effect/sql"
import pg from "pg"
import {
  browserCommand,
  awaitBrowserResult,
  browserCipher,
  browserHash,
  browserBinding,
} from "./browser-queue.js"
import { dispatchBrowserContinuations } from "./browser-continuations.js"
import { dispatchBrowser, pendingBrowserActions, decideBrowserAction } from "./browser-service.js"
const url = process.env["TEST_DATABASE_URL"] ?? ""
const suite =
  url && process.env["OPENRECORD_BROWSER_RUNTIME"] === "1"
    ? describe
    : describe.skip
suite(
  "browser across separate worker/API processes (Chromium, no model calls)",
  () => {
    it("streams real frames and executes only the owner's approved action once", async () => {
      let phase = "host setup"
      onTestFailed(() => {
        process.stderr.write(`Browser proof stopped at: ${phase}\n`)
      })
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
      let completed = false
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
        const tool = (name: string, input: Record<string, unknown> = {}) => {
          phase = name
          return run(browserCommand(scope, { kind: "TOOL", name, input }))
        }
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
          generation: Schema.NonNegativeInt,
          dialog: Schema.NullOr(
            Schema.Struct({ type: Schema.String, message: Schema.String }),
          ),
        })
        const readStatus = (value: unknown) =>
          Schema.decodeUnknownSync(
            Schema.Struct({
              data: Schema.Struct({ tabs: Schema.NonEmptyArray(Tab) }),
            }),
          )(value).data.tabs[0]
        const tab = readStatus(status["tool"])
        expect(
          (
            await tool("browser_open", {
              url: "data:text/html,<h1>Untrusted page</h1>",
              newTab: true,
            })
          )["tool"],
        ).toMatchObject({ data: { refused: "NOT_PUBLIC" } })
        expect(
          (await tool("browser_navigate", { url: "about:blank" }))["tool"],
        ).toMatchObject({ data: { refused: "NOT_PUBLIC" } })
        expect((await tool("browser_status"))["tool"]).toMatchObject({
          data: { tabs: [{ url: "https://example.com/" }] },
        })
        phase = "private site cookie import"
        const importedCookie={name:"TEST_session",value:"TEST-cookie-private-value",domain:"example.com",path:"/",expires:-1,secure:true,httpOnly:true,sameSite:"Lax"}
        await expect(run(browserCommand(scope,{kind:"IMPORT_COOKIES",sessionId:tab.sessionId,tabId:tab.tabId,generation:tab.generation,origin:"https://example.com",cookies:[importedCookie]}))).rejects.toThrow()
        const controlled=Schema.decodeUnknownSync(Schema.Struct({tab:Tab}))(await run(browserCommand(scope,{kind:"CONTROL",sessionId:tab.sessionId,tabId:tab.tabId,owner:"person"}))).tab
        const importCommand={kind:"IMPORT_COOKIES",sessionId:tab.sessionId,tabId:tab.tabId,generation:controlled.generation,origin:"https://example.com",cookies:[importedCookie]}
        await expect(run(browserCommand(scope,{...importCommand,cookies:[{...importedCookie,domain:"other.test"}]}))).rejects.toThrow()
        const extra=Schema.decodeUnknownSync(Schema.Struct({data:Schema.Struct({tabId:Schema.String})}))((await tool("browser_open",{url:"https://example.com",newTab:true}))["tool"])
        await expect(run(browserCommand(scope,importCommand))).rejects.toThrow()
        await tool("browser_close",{tabId:extra.data.tabId})
        expect(await run(browserCommand(scope,importCommand))).toMatchObject({imported:1})
        await expect(run(browserCommand(scope,importCommand))).rejects.toThrow()
        expect(JSON.stringify((await pool.query("SELECT * FROM browser_commands WHERE account_id=$1",[account])).rows)).not.toContain(importedCookie.value)
        expect(JSON.stringify(await tool("browser_status"))).not.toContain(importedCookie.value)
        await run(browserCommand(scope,{kind:"CONTROL",sessionId:tab.sessionId,tabId:tab.tabId,owner:"agent"}))
        phase = "approval from an old browser session"
        const oldId = randomUUID(),
          oldPayload = {
            name: "browser_evaluate",
            input: { expression: 'document.title="Must not run"' },
            binding: {
              sessionId: randomUUID(),
              tabId: tab.tabId,
              generation: tab.generation,
              url: "https://example.com/",
              digest: "a".repeat(64),
            },
          }
        const oldHash = browserHash(oldPayload),
          cipher = await run(browserCipher)
        await pool.query(
          "INSERT INTO browser_actions(id,account_id,user_id,business_id,request_hash,payload_ciphertext) VALUES($1,$2,$3,$4,$5,$6)",
          [
            oldId,
            scope.accountId,
            scope.userId,
            scope.businessId,
            oldHash,
            cipher.encrypt(oldPayload, browserBinding(scope, oldId)),
          ],
        )
        await run(decideBrowserAction(scope, oldId, oldHash, true))
        expect(await run(awaitBrowserResult(scope, oldId))).toMatchObject({
          refused: "STALE_BROWSER",
        })
        expect(
          (
            await pool.query("SELECT status FROM browser_actions WHERE id=$1", [
              oldId,
            ])
          ).rows[0].status,
        ).toBe("STALE")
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
        ).toEqual({ status: "QUEUED", continuationRequested: false })
        expect(await run(awaitBrowserResult(scope, action.id))).toMatchObject({
          status: "DONE",
        })
        await run(decideBrowserAction(scope, action.id, action.hash, true))
        expect(readStatus((await tool("browser_status"))["tool"]).title).toBe(
          "Approved 1",
        )
        phase = "trusted source chat continuation"
        const conversationId = String(
          (
            await pool.query(
              "INSERT INTO agent_conversations(account_id,user_id,business_id) VALUES($1,$2,$3) RETURNING id",
              [account, user, business],
            )
          ).rows[0].id,
        )
        const requestId = randomUUID()
        const selection = {
          instanceId: randomUUID(),
          model: "TEST-preserved-model",
        }
        await pool.query(
          "INSERT INTO agent_request_jobs(request_id,account_id,user_id,business_id,conversation_id,payload,digest,status,lease_until) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,'RUNNING',now()+interval '2 minutes')",
          [
            requestId,
            account,
            user,
            business,
            conversationId,
            JSON.stringify({
              message: "Check the page",
              requestId,
              conversationId,
              revision: 0,
              selection,
              style: "concise",
            }),
            "c".repeat(64),
          ],
        )
        const continued = getProposal(
          await run(
            dispatchBrowser({ ...scope, conversationId }, "browser_evaluate", {
              expression: 'document.title = "Continued once"',
            }),
          ),
        )
        expect(await run(pendingBrowserActions(scope))).toContainEqual(
          expect.objectContaining({
            id: continued.id,
            canContinue: true,
            sourceConversationId: conversationId,
          }),
        )
        await run(
          decideBrowserAction(scope, continued.id, continued.hash, true, true),
        )
        expect(
          await run(awaitBrowserResult(scope, continued.id)),
        ).toMatchObject({ status: "DONE" })
        await pool.query(
          "UPDATE agent_request_jobs SET status='COMPLETED',finished_at=now(),lease_until=NULL WHERE request_id=$1",
          [requestId],
        )
        expect(await run(dispatchBrowserContinuations)).toBe(1)
        expect(await run(dispatchBrowserContinuations)).toBe(0)
        const receipt = await run(dispatchBrowser({...scope,conversationId},"browser_status",{}))
        expect(receipt.data).toMatchObject({approvedActions:[{id:continued.id,status:"DONE"}]})
        const otherChat = await run(dispatchBrowser({...scope,conversationId:randomUUID()},"browser_status",{}))
        expect(otherChat.data).toMatchObject({approvedActions:[]})
        const followups = await pool.query(
          "SELECT payload FROM agent_queued_messages WHERE conversation_id=$1",
          [conversationId],
        )
        expect(followups.rows).toHaveLength(1)
        expect(followups.rows[0].payload).toMatchObject({
          selection,
          style: "concise",
        })
        expect(readStatus((await tool("browser_status"))["tool"]).title).toBe(
          "Continued once",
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
          "Continued once",
        )
        await run(
          browserCommand(scope, {
            kind: "CONTROL",
            sessionId: tab.sessionId,
            tabId: tab.tabId,
            owner: "agent",
          }),
        )
        const modal = getProposal(
          (
            await tool("browser_evaluate", {
              expression:
                '(() => { setTimeout(() => window.prompt("Test private reply"), 10); return "ready" })()',
            })
          )["tool"],
        )
        await run(decideBrowserAction(scope, modal.id, modal.hash, true))
        await run(awaitBrowserResult(scope, modal.id))
        await run(
          browserCommand(scope, {
            kind: "CONTROL",
            sessionId: tab.sessionId,
            tabId: tab.tabId,
            owner: "person",
          }),
        )
        const withDialog = readStatus((await tool("browser_status"))["tool"])
        phase = "reject page input during dialog"
        expect(withDialog.dialog).toMatchObject({
          type: "prompt",
          message: "Test private reply",
        })
        await expect(
          run(
            browserCommand(scope, {
              kind: "INPUT",
              sessionId: tab.sessionId,
              tabId: tab.tabId,
              generation: withDialog.generation,
              input: { kind: "key", key: "Enter" },
            }),
          ),
        ).rejects.toThrow("UNAVAILABLE")
        await run(
          browserCommand(scope, {
            kind: "DIALOG",
            sessionId: tab.sessionId,
            tabId: tab.tabId,
            accept: true,
            promptText: "TEST reply",
          }),
        )
        expect(
          readStatus((await tool("browser_status"))["tool"]).dialog,
        ).toBeNull()
        completed = true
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
        const leases = completed
          ? await pool.query(
              "SELECT owner FROM browser_host WHERE lease_until>now()",
            )
          : null
        if (account)
          await pool.query("DELETE FROM accounts WHERE id=$1", [account])
        await pool.query("DELETE FROM browser_host")
        await pool.end()
        await rm(home, { recursive: true, force: true })
        if (leases) expect(leases.rows).toHaveLength(0)
      }
    }, 120000)
  },
)
