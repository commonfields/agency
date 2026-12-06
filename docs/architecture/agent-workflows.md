# Agent workflows

Settings > Tasks > Workflows creates a finite sequence of agent steps and human
review gates for the selected business. Each agent step gets its own durable
chat request, the chosen model and permission mode, and bounded untrusted
context from earlier steps. The native panel refreshes while open.

Write one step per paragraph. `Approve:` starts a review gate; other paragraphs
are agent instructions. A gate permits only the next step. It does not approve
facts, spending, publication, or any action proposed in an agent chat.

## Definitions and triggers

A definition has 1–12 steps and an allowance of 1–100 occurrences. It is
immutable: changed instructions require a new definition and a fresh allowance.
There are at most 25 active definitions per user and 10 nonterminal runs per
account. Agent steps also obey the normal account queue and model-spend limits.
An allowance is not a prepaid balance; provider charges still apply.

Manual starts require a caller-generated UUID; repeating it returns the same
run. Scheduled starts use the stored due time as their durable key. Daily times
use the selected time zone and weekdays. Slots more than ten minutes late are
recorded as skipped, never replayed in a burst. Skipped scheduled occurrences
consume the occurrence allowance without dispatching an agent request.

An incoming webhook accepts `POST /api/workflow-hooks/:workflow` with an
`Authorization: Bearer <credential>` header and an `Idempotency-Key` of 8–80
letters, digits, underscores, periods, colons or hyphens. The raw request body
is untrusted context, limited to 8,000 characters and 16 KiB. Headers are not
stored. Repeating a key and body returns the existing run; changing the body
with the same key is refused. Each accepted new run consumes one occurrence.

The credential is shown once in a private native field. Only its SHA-256 digest
is stored. An authenticated owner can rotate it; rotation is checked again
under the definition lock, fencing requests authenticated before the change.
Listing a definition never returns its credential or digest. Configure a
reachable HTTPS endpoint before connecting an external sender. A webhook can
start only this workflow; it cannot approve gates or obtain an account session.

Disabling or removing a trigger prevents new occurrences. It preserves runs
already started. Removal is final; retained records remain readable by their
owner. Pausing a sequence stops advancement, while already queued or running
agent work continues. Resuming uses its existing receipt. Cancelling or
rejecting a gate stops the sequence without discarding existing work.

## Recovery and isolation

Dispatch, the conversation, the queued request and its step receipt commit in
one transaction. Replicas lock membership, account, definition and run in the
same order. A completed request is read from its saved result, never executed
again. A clearly unstarted queue claim can be recovered normally. An ambiguous
executed step, missing job, paused agent answer or failed result ends the run
for review. The workflow does not automatically retry it.

Migration 0140 adds `continuation_policy` to agent request jobs. Ordinary chats
retain automatic continuation. Workflow jobs use `REVIEW`, so recovery cannot
silently create a replacement request. A database trigger also refuses such
continuations from an older worker during a rolling upgrade. The terminal run, receipt bindings and
finished output are protected by database triggers. Deferred receipt ownership
constraints allow normal account-deletion cascades while still rejecting
orphans at commit.

Every private route checks the authenticated owner, current account membership,
active business and request origin. Gate decisions also check the exact run
version and waiting position and record the deciding user and time. No agent
tool is given a workflow-approval capability. All progression and human
commands append events; hook payloads and model output never become authority.

Install migration 0140 and drain old agent workers before starting workflow work.
The API runs the
three-second workflow dispatcher; the existing standalone agent worker executes
its requests. No additional provider credentials or workflow service are
required. Request results and step receipts survive API and worker restarts.
The migration is safe to reapply: the local runner executes every file on each
startup, and reapplication preserves existing runs and recovery policies.

## Verification

Disposable PostgreSQL tests exercise the real request queue with a scripted
responder, concurrent dispatchers, gate attribution and stale decisions,
interrupted claims, pause/resume, rejection, HTTP ownership and origins, finite
webhooks, rotation, missed schedules, immutable data and account cleanup. They
make no paid provider calls. Native tests check pasted multiline steps,
explicit gates and Unicode-aware input limits; fixture scenes cover the builder
and a waiting review.
