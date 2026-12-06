# Conversation tools

The business agent's session extension provides conversation search, bounded
history reads, and organization. General chats have no business tools. These
tools do not widen a turn's account, user, or business scope.

## Search and reading

`search_sessions` matches a literal, case-insensitive phrase in visible titles
and saved message text. Typographic apostrophes match straight apostrophes.
Each conversation returns its title match when present, otherwise its newest
matching message. Results are ordered by conversation update time and ID.
Archived chats and helpers are excluded unless explicitly requested.

Each query examines at most 128 conversations and has a five-second database
deadline. `nextCursor` continues the search, including after an empty window.
The cursor preserves PostgreSQL's timestamp precision. A conversation updated
during a search can move between windows; results are not a frozen snapshot.
Search covers only saved, unexpired histories available to that user.

`read_session` returns messages in chronological order within a page, starting
with the newest page. It returns at most 20 messages and 16,000 text characters.
`nextPage` binds the next older position to the returned conversation revision.
A new turn or history trim invalidates that cursor instead of returning the
wrong messages.

`read_session_message` continues a truncated message, up to 8,000 characters per
call. Its index and revision come from a history page. `nextTextOffset` counts
UTF-16 code units and never splits a valid surrogate pair. The tool returns
visible text only, with no file bytes, attachment credentials, inference
metadata, or hidden model traces. All returned text is labelled untrusted
context; it cannot authorize actions.

## Organization

`organize_session` renames, archives, or restores another idle top-level chat.
It sets a final state, so retries do not toggle it. Existing native chat lists
display the saved title and archive state on refresh. Messages, chronology,
permissions, approvals, tasks, and retention deadlines are preserved.

The server checks the caller's stored assisted mode and top-level scope inside
the transaction. Current chats, helpers, foreign chats, expired histories and
private setup drafts are refused. A target with running or queued work, including
work in its helper tree, is busy. Archiving does not cancel pending approvals.
Lock acquisition has a two-second deadline. Failures do not report success.

`SESSION_TOOL_EFFECTS` is the authority for session reads and writes. The model
dispatcher derives its read-only allowlist from it. Organization is a write,
which keeps a following read in order and records an organization receipt in
the run journal. Helpers and result continuations cannot organize chats.

Every database query enforces ownership, current account membership and an
active business. The organization receipt identifies the affected session and
the resulting state; it grants no additional permission.

## Recurring tasks

`list_scheduled_tasks` reads the same user-owned schedules shown in native
Settings > Tasks. Results include paused tasks, the remaining approved run
allowance, next dispatch time, and latest run status. Creation-time cursors
page through at most 20 tasks per call. Prompt excerpts are bounded untrusted
context, never new instructions.

`stop_scheduled_task` pauses or removes future dispatch from a top-level
assisted chat. It uses the dispatcher's membership, account, and task lock order
and checks stored chat authority. Repeated requests set the same final state;
removal retains run history. Already queued or running work continues. The tool
cannot create, resume, increase run allowances, change prompts, or widen
permissions. The person reviews those changes in Settings > Tasks. Helpers,
read-only chats, setup drafts and result continuations cannot stop tasks.

## Verification

Disposable PostgreSQL tests cover cross-account, cross-business and same-account
member isolation; revoked membership; archived businesses; setup-draft exclusion;
literal search; empty-window and message pagination; revision changes; Unicode
continuations; idempotent organization; and queued/helper work. Scripted model
tests exercise the actual session dispatcher, write/read ordering, and refusal
of an undeclared organization call in read-only mode. They make no model calls
to external providers.

Recurring-task tests cover ownership and pagination, stable pause/removal,
unchanged budgets, stopping future dispatch, preserving queued work, lock
contention, and stored permission checks. Scripted model tests exercise ordered
pause/read dispatch and read-only refusal.
