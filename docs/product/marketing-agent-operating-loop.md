# Marketing-native, agent-native operating loop

Adapted from the corrected Comprehensive Marketing Module supplied on
2026-11-06, including its distribution layer. This is product-owned guidance,
not a remotely loaded skill or authority to perform external actions.

## Experience

One goal, one current campaign, one next action. Chat is the interface; campaign
revisions, drafts, proposals and delivery receipts preserve the work.

`/marketing` reads the business's prioritized work queue and advances a requested
permitted step. Ordinary conversation works too. Status-only requests stay
read-only. The agent should research, write concrete copy and save usable work,
not send the user another generic checklist. It asks one essential question
when a missing decision prevents useful work.

The loop is:

goal → customer/offer → campaign → distribution → approved delivery → outcomes
→ decision → next experiment.

## This increment

- `read_marketing_work` derives bounded, scoped actions from persisted campaigns
  and current adapter-backed run reports. It distinguishes agent work, human
  decisions and product capability gaps; there is no marketing score.
- Optional structured distribution plans preserve the primary channel and its
  rationale, owned/earned/paid/product-led/hybrid motion, funnel stage,
  destination, cadence, proposed budget, conversion event and tracking plan.
- Existing draft/revision tools save these plans with their normal replay,
  audit and optimistic concurrency protections. Old campaigns remain readable;
  no database migration is required for this JSON brief extension.
- One `/marketing` command can use existing research, campaign preparation,
  WordPress and account-action proposal tools. It adds no new approval power,
  external executor or background automation.
- Campaign progress shows distribution in a collapsed disclosure. Manual
  editing remains available; the default experience is conversation, not a form.
- Prior closed-campaign learning is returned as operator-recorded candidates,
  with originating campaign/revision and relevance explicitly unassessed. The
  agent must check relevance and uncertainty before reusing it.

Assessment examines at most ten campaigns from the most recent hundred,
prioritizing reviews due in that window. It returns at most thirty actions and
five learning candidates with explicit coverage. A specific campaign can be
read even when it is older than that portfolio window. Never describe a
truncated assessment as the complete business portfolio.

## Remaining blockers to the complete product

| Blocker | What counts as completion |
| --- | --- |
| Business-wide strategy | Versioned ICP, positioning, priority bets and resource/stop criteria shared across campaigns, not just campaign audience/message fields. |
| Prelaunch measurement | Campaign-bound tracking configuration and independently observed test-event evidence; a written tracking plan is insufficient. |
| Measured outcomes | Source-bound immutable readings with metric definition, window, baseline comparability, freshness and explicit attribution limitations. |
| Review rhythm | Opt-in durable scheduled reviews with budgets, cancellation and duplicate prevention; a review date is not a scheduler. |
| Quality acceptance | Independent brand, factual-claim, offer and tracking checks tied to the exact deliverable revision, not the drafting agent's own approval. |
| Delivery breadth | More campaign-bound adapters and receipts. Campaign receipts cover WordPress, GitHub and exact artifact-bound LinkedIn posts. Email and other social platforms remain handoffs. |
| Coordination | Real scoped member assignments, dependencies and notifications; owner labels do not assign or notify a person. |
| Compounding learning | Relevant outcome-backed learning demonstrably improves the next decision compared with a generic-agent baseline; returning prior notes is not proof. |

These are product engineering gaps, not a checklist the customer must complete
or facts the model can assert into existence.

## Boundaries and acceptance

- A distribution budget is a proposal, not spending permission. A connection
  is not a distribution strategy. A saved cadence does not schedule sending.
- Draft readiness is neither independent quality approval nor evidence of
  publication. Pending approval, verification, cancellation and failed/rejected
  delivery must come from current scoped receipts, not assistant claims.
- Revision conflicts, non-draft campaigns and linked delivery proposals retain
  the existing edit refusals. Never overwrite decisions or create an unrequested
  duplicate to work around a refusal.
- Publishing, sending, account changes and spending retain exact human approval
  and verification. Do not replay ambiguous external effects.
- Outcomes must fit the business: qualified enquiries, appointments, purchases,
  activation, retention or expansion. Clicks and reach may be useful leading
  indicators but do not establish revenue or campaign-caused uplift. Platform
  attribution totals are not additive.
- Tests must cover scope, replay, unchanged decisions/task IDs, old brief
  compatibility, plan persistence, current run states, queue coverage and an
  agent turn that saves actual work. Stand-in tests are not a claim of live
  provider or end-to-end marketing effectiveness.

Next implementation priority: verified prelaunch tracking and campaign-bound
outcome evidence, followed by durable review scheduling. Finish the web loop
before starting Rune desktop development.

## Campaign-bound LinkedIn distribution

LinkedIn now uses `prepare_campaign_distribution`: current run + SOCIAL task +
exact SOCIAL_POST artifact binding + WEBSITE task with an observed live destination.
It returns the tracked URL first when missing from the copy; the agent edits and
rebinds the artifact, then prepares the post. The operator reviews the exact post,
author and optional schedule through the existing account-action approval card.
Approval does not come from the agent. Existing durable publishing and read-back
produce the receipt. Campaign/ artifact changes are checked before approval and
before claiming a write; the binding and prepared values are immutable.

`read_campaign_distribution` reports saved states and available LinkedIn company
page statistics. Profiles have no post statistics. `read_campaign_results` reads
tagged GA4 sessions/key events starting no earlier than the observed distribution.
A descriptive review needs seven days, 100 tagged sessions and no withheld counts;
this is an operational review threshold, not statistical significance, qualified
customers, revenue attribution or causal lift. Unknown measurements remain unknown.
The native campaign view links to approval, the published post and an agent-led
results review. Email and other social platforms remain manual handoffs. Scheduled
campaign review automation and live customer outcomes are not established by this
implementation. The integration proof uses a disposable database and scripted
LinkedIn; no real account is posted to by the test.

## Native UGC library

The desktop post library opens an in-page portrait player with provider-reported
engagement, caption, creator and timed transcript. Related posts use the same hook.
Brands lists public catalog aggregates and opens exact brand-filtered posts.
`ugc.catalog_brands`, `ugc.catalog_search` (including `category`) and
`ugc.catalog_post` expose the same source metadata to the agent through saved
research observations. Missing transcripts and metrics remain unavailable.
Public post and brand searches retain the provider's signed-out limit of 24 per search;
a total count does not imply all results are accessible. Catalog views and
engagement are inspiration evidence, not customer acquisition or ROI.

## Direct local-business research

OpenRecord implements its own orchestration over documented provider APIs; it
neither embeds Treg code nor calls Treg's hosted service. Treg's current license
requires prior written authorization for commercial embedded use. Reference:
https://raw.githubusercontent.com/superdesigndev/treg/main/LICENSE.

`local_business.read` includes MapsData category search/validation, region names,
usage and `bulk_validate`, which pins `dry_run=true` and creates no job. Inspect
these before bounded `bulk_discovery` (at most 50 rows across five named cities).
MapsData currently documents US, Canada, UK and Australia. Serper Maps search is
a separate source; neither establishes an owned global business index or a fixed
$0.08 cost. Job reads require a saved submission observation for the same account
and business. A results response supplies a short-lived download link, not an
imported or verified prospect list. Provider data, inferred fit, email verification,
and permission to send outreach remain distinct. Sources:
https://mapsdata.ai/api and https://mapsdata.ai/api/v1/openapi.json.

## Prospect workspace and approved email

The native Prospects workspace keeps named lists, paginated business records,
contact permission, team-recorded stages and dated research evidence. Imports
accept a saved `local_business.read` Maps-search observation from the same account
and business; repeated imports reuse identities and retain observation snapshots.
Each list is bounded to 1,000 prospects, displayed in pages of 100. MapsData signed
download links remain downloads, not automatically imported CSVs.

Daily monitors are created disabled. An operator enables the exact query in the
workspace, authorizing provider charges. At most ten enabled monitors per business
run once per 24 hours, within existing research quotas. Signals distinguish low
ratings (3.5 or below), fewer than ten reviews, a rating decline and no listed
website. A missing field does not prove the business has no website. Interrupted
runs are recorded rather than replayed; pausing stops future calls but cannot
recall one already in flight.

The email queue uses the business's encrypted Resend connection and a verified
sender. Resend prohibits cold outreach to scraped contacts; an operator must record
opt-in and its evidence before approving an exact message. An agent can prepare
copy, but cannot grant consent, enable monitoring, approve or send. Sender/contact
changes invalidate pending approval. At most 20 messages can be approved per
business per 24 hours. Unsubscribe, bounce and complaint suppression is checked
again when a send is claimed. Once sending starts, cancellation cannot recall it.
A provider timeout is UNKNOWN and is not automatically sent again. ACCEPTED means
provider acceptance; DELIVERED is provider-reported delivery, never a reply or sale.
Delivery readback checks the exact sender, recipient, subject and body. Monitoring
and email delivery run as a scoped API scheduler; deployment must migrate `0124`
before starting the updated server. No new worker process is required.

Set `PUBLIC_API_BASE_URL` to the publicly reachable HTTPS API origin for email
unsubscribe links (falls back to `APP_BASE_URL`). Local HTTP drafts can be reviewed,
but cannot be approved for sending. If the origin changes, prepare fresh drafts.
The public unsubscribe GET only presents confirmation; POST applies suppression.
Neither route exposes the recipient or business. Credentials are entered through
the native connection form and are never included in agent observations.

Sources: https://resend.com/docs/api-reference/emails/send-email,
https://resend.com/docs/api-reference/emails/retrieve-email,
https://resend.com/legal/acceptable-use.
