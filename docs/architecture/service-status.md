# Service status

The native app's **Settings → Diagnostics** reads authenticated
`GET /api/system/status`. It reports database connectivity, recent agent-worker
and browser-host heartbeats, the server's launcher-provided version, and queued,
running and recently interrupted work for the signed-in person.

Heartbeats establish liveness only. They do not prove that a model can answer,
a browser can reach a site, or an external action succeeded. Queue counts are
recorded states; a request marked running may still need recovery. Refresh is
read-only and never retries, resumes or restarts work. Unknown versions and
unavailable status remain explicit rather than becoming success states.

The endpoint uses the normal session and membership boundary in production and
local installations. Counts are filtered by both account and user. Its response
is not cached and includes no request bodies, worker identifiers, process paths,
connection labels, credentials or other members' activity. Database/auth failures
return static errors. The existing development-only runtime endpoint stays
separate and keeps its production restriction.

Native requests carry a fresh local request identifier. Out-of-order responses
are ignored, and signing out resets the pending identifier and status. The page
shows a generic unavailable state for older servers or network failures.

No migration, new background process or environment setting is required. Checks
use disposable PostgreSQL to verify authentication, member/account isolation and
expired/stopped service leases; no model or provider calls are made.
