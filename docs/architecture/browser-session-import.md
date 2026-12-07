# Browser session import

The macOS Agent browser can copy an existing sign-in from a local Chrome, Edge,
Brave or Firefox profile. This is a user action, with no agent tool equivalent.
Close other Agent browser pages, take control of an HTTPS page, select **Import browser sign-in**, close the source
browser, then choose its profile. The UI explains the exact hostname and selected
business. Chromium imports may prompt for Keychain access attributed to OpenRecord.
Refresh the page after import and hand control back when ready. Some sites still
require a fresh login.

Only exact-host cookies are selected. Parent-domain cookies from another hostname,
Firefox containers, partitioned cookies and other sites are excluded. Safari
imports are not supported. Unknown browser database/encryption formats fail closed.
This is a one-time copy; later source-browser login changes are independent.

The local reader uses fixed browser roots, a closed-browser check and a private
snapshot, never an arbitrary remote path or shell command. Snapshots are 0700
directories with 0600 files and are deleted on normal completion or failure. A
crash can leave a private temporary snapshot; the source browser remains untouched.
The reader refuses symlinks, oversized databases and a nonempty, unreadable or linked transaction journals. Keychain
passwords and derived keys are cleared after use. Cookies never enter chat or logs.

The server receives cookies only through authenticated owner commands. Transport
uses the configured authenticated API connection; the desktop refuses to read
cookies unless the destination uses HTTPS or localhost. The existing browser queue encrypts command bodies and results, binds them
to account/user/business, and fences interrupted writes. The host requires person
control, the captured session/tab generation and unchanged HTTPS origin. It checks
cookie domain, size, expiry, SameSite and secure-name prefixes before adding any.
Imports require a single open page because authentication cookies affect the
whole browser context. Pending browser snapshots become stale before authentication changes. No automatic
retry or agent continuation is triggered by import.

Verification uses synthetic encrypted cookies and temporary SQLite databases, plus
a disposable PostgreSQL test with separate API/Chromium processes. It does not
read a person's real cookies or request Keychain permission. Live browser profile
compatibility and site-specific login success are separate verification gates.
