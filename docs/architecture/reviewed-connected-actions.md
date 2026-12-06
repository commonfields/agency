# Reviewed connected actions

Connected MCP servers default to read-only access. Settings > Connections offers
an explicit "Review each change" option for new connections. Existing connections
retain their policy. Linear uses its writable endpoint only when this option is
selected; provider credentials and server permissions still limit available tools.

The agent can list tool schemas, prepare a bounded exact request, and read its
receipt. It cannot approve or send a write. The person reviews the destination,
tool, arguments, purpose and hash in Settings > Connections > Review external
actions. Approval is authenticated, origin checked, scoped to the preparing user
and active business, and binds the saved request and connection revision.

Requests and sanitized responses are encrypted at rest. A preparation UUID
provides idempotent replay even when the remote server becomes unavailable.
Reusing it for different input is refused. Prepared requests expire after fifteen
minutes, with at most ten pending per user and business. The request, actor,
scope and timestamps are immutable. Connection credential, destination or policy
changes invalidate outstanding approvals.

Approval claims the request once, checks the current tool contract and connection,
then records the attempt before making one tools/call request. It never retries.
A response error or lost connection records an ambiguous outcome because the
provider may have changed external state. An interrupted approval becomes
ambiguous after five minutes when next read. A late response can fill its receipt
once without converting the ambiguous status into success. Inspect the provider
before proposing another request. Acknowledgement alone does not verify the
external business outcome. Disconnecting a server prevents new sends but cannot
recall an already dispatched request.

Migration 0142 is safe to reapply. PostgreSQL integration tests use a disposable
database and scripted MCP transport; they do not prove live vendor behavior or
send provider writes.
