# Continuing a chat after browser approval

When a browser action was prepared in a root chat, its review card offers
**Approve and continue chat** and **Approve only**. Continuing starts another
agent turn in the originating chat, using the model, response style and UI
surface captured from the source request. It can incur the normal model cost.
It does not use whichever chat happens to be open when the person approves.

Only the authenticated owner can request this continuation. The exact approval
hash includes the server-bound source chat metadata. The model cannot supply
that binding or approve its own request. Workflow requests with a review gate
are excluded so a browser approval cannot bypass the workflow's review policy.

Migration 0143 stores waiting intents separately from normal queued messages.
This prevents older workers from starting the follow-up before the browser
attempt returns during rolling deployments. Apply the migration before deploying
the API. The API dispatcher runs once per second; the normal agent worker consumes
messages after handoff. The queue's existing hold, edit, cancel and concurrency
controls still apply. No new worker process or environment variable is required.

The dispatcher validates ownership, the source request and chat, the immutable
binding and encrypted request hash before handing off once in a transaction.
It waits for queue capacity. Cancelled, failed, archived or expired sources are
skipped. Waiting intents expire after one hour, and each person can have at most
20 waiting intents per account. Database triggers reject rebinding and terminal
state replay. Removing account membership also removes the scoped intent.

**Cancel chat continuation** cancels only the waiting follow-up. It cannot undo an
approved browser action. After handoff, manage the message in the originating
chat's queue. A recorded handoff remains historical even if that queued message
is later cancelled.

A lost browser host or uncertain result never authorizes resending an action.
The follow-up explicitly requires `browser_status` and a fresh snapshot; status
receipts are restricted to the originating owner's chat. Even `DONE` only means
the browser attempt returned. The agent must verify the page outcome and request
a new exact approval for every further mutation.

Verification covers disposable PostgreSQL, concurrent dispatch, cancellation,
queue limits, source failures, expiry and binding isolation. A separate Chromium
process exercises the broker-to-host metadata and approval path. These checks use
synthetic requests and no live model or paid provider calls.
