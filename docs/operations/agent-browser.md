# Agent browser

An explicit standalone host owns Chromium and video encoding. The API and agent
workers broker encrypted commands through PostgreSQL and cannot import or start
the browser runtime. The native macOS side panel lists the person's tabs, shows live JPEG
frames, and supports taking control, typing, scrolling, dialogs, approvals and
private WebM downloads. The existing embedded browser remains available.

## Server setup

Apply database migrations before deploying the API and agent workers together.
Install Chromium with `pnpm --filter @openrecord/api browser:install`. Provide
FFmpeg with the MJPEG decoder and libvpx WebM encoder. Set
`OPENRECORD_FFMPEG_PATH` to its executable when it is outside PATH. The FFmpeg
executable installed by Playwright also works.

Run the host separately with `OPENRECORD_BROWSER_HOST_ENABLED=true pnpm --filter
@openrecord/api browser:host`, using the same database and session secret as the
API and workers. Manage it as a separate service in deployments. The local
`scripts/dev-up.sh` starts it automatically; `OPENRECORD_BROWSER_HOST=0` opts out.
The API remains available without the host; browser commands then expire with
an unavailable response rather than claiming they ran.

`OPENRECORD_BROWSER_PATH` optionally selects a compatible Chromium executable.
`OPENRECORD_BROWSER_HOME` optionally selects the persistent profile directory.
Profiles must be on a private, durable volume, accessible only to the service
account. Each account/person/business has a separate profile. All API and worker
processes must use the same strong `SESSION_SECRET`; changing it invalidates
pending commands and approvals. Browser requests fail explicitly if prerequisites
are missing. Chromium starts lazily when a page is opened.
Browser and codec children receive only an OS environment allowlist, without the
host's database credentials, session secret, or provider keys.

Only one standalone host owns browsers at a time. The database lease is renewed while
commands execute. On host loss, in-flight work becomes uncertain and is never
automatically replayed. Browser profiles remain on the owning host's volume;
deployment failover requires that volume and a compatible Chromium version.

## Control and approvals

The agent can open public pages and read their accessibility tree, visible text
and private screenshots. Page content is untrusted evidence. Interactions and
JavaScript evaluation create encrypted proposals. The person reviews the exact
request in **Agent browser**, hands control back, and approves or dismisses it.
Approval is bound to that person, business, session, tab, page generation, URL
and accessibility-tree digest. A changed page requires a fresh proposal.

Human takeover drains active input and cancels queued agent input. Human clicks
carry the displayed frame's generation; stale frames cannot operate a newer
page. Private typing is cleared from the native field on submission. An unknown
result calls for reviewing the page rather than repeating a potentially completed
action. Approval completion is visible in the panel; continuing the conversation
currently requires another message to the agent.

The browser opens only public HTTP/HTTPS addresses on ports 80/443. Its proxy
checks every DNS answer and pins connections to the checked address. Private,
loopback, link-local, credential-bearing and non-web destinations are refused.
Service workers and downloads are disabled. Local file upload, cookie import,
HTTP-auth prompts, popup windows, and arbitrary file downloads are not supported yet.

## Limits and retention

- Four simultaneous private contexts per host and six tabs per context.
- Idle tabs and contexts close after 15 minutes; private profiles persist.
- Human and model commands expire if they cannot start within 10 seconds.
- Pending actions expire after 10 minutes and are never approved by a model tool.
- Frames are bounded to 1280 × 900 and are removed from the queue after delivery.
- Recordings stop after three minutes or 32 MB of captured frames. Encoding uses
  two codec threads and has a 25-second deadline inside the command's execution
  budget; partial captures are labelled. Stored videos are limited to
  32 MB each and 256 MB per account, and expire after 24 hours. Expired videos
  are removed during subsequent browser activity. People can remove them sooner.
- Command bodies/results are encrypted with scope-bound AES-GCM. Completed
  commands are collected after five minutes. Small receipts retain action ids
  and hashes so a late retry cannot repeat an input after collection.
- Videos contain the page as it appeared, including any visible account data.
  Only their creating person can download them. Native saves use private file
  permissions and atomic replacement.

## Verification

Use `scripts/test-db.sh` for queue and API integration tests. The Chromium test
is opt-in with `OPENRECORD_BROWSER_RUNTIME=1` and requires the browser and FFmpeg
paths above. It starts a separate browser host process, streams a real frame,
executes one approved action, rejects a stale action after takeover and encodes
a WebM. It makes no model calls.

Native scenes `agent-browser` and `agent-browser-human` exercise panel layout;
they use fixture data and do not verify the live authenticated application.
