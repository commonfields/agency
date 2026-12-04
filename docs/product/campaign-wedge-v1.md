# Campaign operator wedge (v1)

Updated 2026-11-30. This is the product contract for marketing campaigns.
It applies to small businesses on WordPress and to code sites on GitHub alike:
one loop, several delivery adapters, one headless spine.

## One sentence

OpenRecord prepares measurable marketing work; people approve it; it lands on
the company's own site (or property); results are read from their own tools.

## What OpenRecord is not

Not a website host, CRM, ad platform, or social scheduler. Hosted campaign
pages and a plain inquiry list exist only as a fallback when nothing is
connected.

## Universal loop

```text
goal → campaign → artifacts → approve → live on their destination
  → owner distributes (posts, email, ads) → read outcomes → review → next test
```

Delivery adapters (use whichever is connected for that business):

| Adapter | When |
| --- | --- |
| GitHub pull request | Site built from code (Astro, Next.js, etc.) |
| WordPress API | Connected WordPress |
| Webflow API | Connected Webflow |
| Hosted `/p/...` page | No site connection; demo or bootstrap only |

The agent must publish through the adapter that matches the business's
**connected** channel, not a fixed global preference order.

LinkedIn campaign posts can use exact artifact-bound approval, scheduled publishing
and provider read-back receipts. Email and other social channels stay drafts plus
tracked links; the owner sends or posts.
The agent never approves its own posts or moves ad money.

## What companies pay for

The outcome story: visits and signups attributable to the campaign, cost per
result when spend is known, revenue when Stripe is connected, and a clear
keep / change / stop recommendation with stated limits—not a prettier form.

Measurement weight: tracked links on every handoff, campaign-tagged URLs, GA4
(and Stripe) as primary truth for non-hosted paths; hosted-page inquiries are a
narrow fallback metric only.

## Build order (sequential, not parallel)

1. **GitHub campaign path (dogfood).** Approved PR for a real landing change,
   bound to the campaign, live check after deploy. Exercised on OpenRecord's
   own site first. OpenRecord does not compete with coding agents on arbitrary
   repo edits; it wins on what to run, approval, and whether it worked.
2. **Campaign measurement.** Per-campaign views and signups via tracked links
   and GA4; customers via Stripe; honest verdict in `propose_campaign_review`.
3. **Headless (MCP).** Expose campaigns and results to other agents once the
   loop is dependable—no MCP before that.
4. **WordPress parity.** Same loop for SMBs once GitHub dogfood passes.

## Deprioritized until the loop works

- Leads CRM (owners, stages, follow-up pipelines) on hosted inquiries
- Deep spend accounting beyond owner-reported notes
- Auto-posting to social platforms
- New web app UI surface (desktop remains the product UI)

## Implementation status (2026-11-30)

| Step | Status |
| --- | --- |
| 1 Cleanup + direction docs | Done. Leads CRM and spend work removed before merge. |
| 2 GitHub campaign path | Partial. A prepared repository change can be linked to a campaign's website deliverable (`record_campaign_delivery` with `githubOperationId`, migration `0120`) and followed through approval, merge and live check. Missing: creating a new landing page (only edits to existing files), and a dogfood run on OpenRecord's own site. |
| 3 Measurement | Not started. `read_campaign_results` now reports website deliverable state, GA4 and Stripe connection and measurement bindings, but counts no signups or customers per campaign. |
| 4 Headless (MCP) | Not started. Campaign tools are described in `MCP_TOOLS`; no new capability. |
| 5 WordPress parity | Not started. WordPress campaign delivery already existed; parity work waits for step 2 to pass dogfood. |

## Related docs

- [roadmap.md](roadmap.md) — active milestones
- [marketing-agent-operating-loop.md](marketing-agent-operating-loop.md) — agent queue
- [engineering/marketing-p0.md](../engineering/marketing-p0.md) — hosted fallback contract
