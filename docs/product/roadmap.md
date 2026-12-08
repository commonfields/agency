# Roadmap (current; max 3 active milestones)

Updated 2026-12-08. Product and UI work happens in the web app (`apps/web`,
React + Vite). The Rust/Rune desktop app (`apps/desktop`) and `apps/mobile`
were retired so the repo stays lean and builds in seconds.

Product contract: [campaign-wedge-v1.md](campaign-wedge-v1.md).

## Positioning

OpenRecord is a headless campaign operator beside the business owner: agents
prepare work, humans approve, delivery lands on the company's own site or
property, outcomes are read from connected tools (GA4, Stripe, CRM later).

Hosted campaign pages remain a **fallback** for businesses with no connected
site—not the default go-to-market path. Do not build CRM features on hosted
inquiries.

## Milestone 1 — One dependable loop (GitHub first)

The person gives a URL and goal in chat; the agent drafts a campaign and
artifacts; an approved change goes **live on their site**; the owner
distributes with tracked links; results are readable enough for
`propose_campaign_review`.

**First adapter: GitHub** (OpenRecord dogfood on its own repo). WordPress is
more complete in code but second in sequence so we test on a real site we run
every week. Next engineering on the repo path: campaign-bound delivery (like
WordPress today), landing-page-scale changes beyond title/meta, live check after
deploy.

Agent reliability, artifacts beside chat, steering, and blanks stay in scope.
Nothing else is merge-critical until this path is boring on dogfood.

## Milestone 2 — Measurement that earns a verdict

Per-campaign attribution: tracked links, GA4 signups or visits in the campaign
window, Stripe customers when connected, keep/change/stop with explicit limits.
This is the paid value; workflow alone is not enough.

## Milestone 3 — Dogfood then ship desktop

Run OpenRecord on OpenRecord end to end in the desktop app (milestone 1 + 2),
then decide whether to restart the paused paid-pilot plan. Ship
`desktop-v0.1.0` only after that holds up (Developer ID signing and
notarization wait until the product is usable).

## Next after the milestones (backlog) — Headless and SMB parity

- MCP (or equivalent) so coding agents can read campaigns and results once the
  loop works.
- WordPress/Webflow: same campaign loop as GitHub for SMB customers.

Paused, not dropped (2026-10-07): the first 3 paid pilots ($750 audit offer,
3–5 companies) and intervention corpus V1.

Everything else: BACKLOG (before/after compare, matcher study, portfolio/agency
UI, billing/teams, SOC2, additional providers, Truth Delivery scope decision,
website fix-or-remove) or FROZEN (Jev productization, browser crawling,
autonomous remediation without approval, scores) until customer evidence
reactivates it.
