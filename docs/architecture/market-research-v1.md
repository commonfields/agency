# Market research v1

OpenRecord's agent researches other companies and AI answers with its own code. It uses no outside research service. Every source is one of these:

- public websites, read through the agent's SSRF-safe fetcher where robots.txt allows OpenRecord's agent;
- documented public endpoints on a fixed host allow-list (the public web archive, domain registries located through IANA's RDAP bootstrap, public feeds and public job boards);
- public DNS;
- OpenRecord's own page snapshots;
- the business's own connected accounts (Meta, for the ad library) and the AI subscriptions its team connected through the bridge;
- server logs the team uploads.

## Agent tools

| Tool | Effect | What it does |
|---|---|---|
| `cross_source_marketing_investigation` | read | Shows which capabilities are available now and why any are not, the research already saved, the internal evidence to read, and the method. The method is competing explanations, SEEN/ESTIMATED/INFERRED labels, then propose, ask, keep investigating or recommend no action. |
| `find_research_capabilities` | read | Finds capabilities for a need, with each one's input schema and availability. |
| `run_research` | record, deduplicated | Runs one capability for a stated question and saves the result as a research observation. |
| `read_research_evidence` | read | Saved research, listed or one observation. |
| `research_timeline` | read | Every dated event saved for a company, merged in date order. |

## Capabilities

| Area | Capability ids |
|---|---|
| Website | `site.profile`, `site.technologies` (including advertising pixels and the channels they imply), `site.content`, `site.keywords`, `site.pricing`, `site.partners`, `site.growth_signals` |
| History | `page.snapshot`, `page.changes`, `site.history`, `archive.compare` |
| Company | `domain.registration`, `domain.dns`, `company.jobs` |
| Social and community | `social.youtube`, `social.bluesky`, `community.hackernews` |
| Short-form formats | `social.tiktok_post` (one public TikTok post: figures, followers, hook and style), `formats.compare` (TikTok posts, accounts found through search, and team figures for Instagram and others, grouped by hook and style with views per follower and save rate) |
| UGC library | `ugc.catalog_search`, `ugc.catalog_post`, `ugc.catalog_brands`, `ugc.catalog_creators`, `ugc.outliers`, `ugc.format_stage` and `ugc.long_running_ads` read posts and ads this business collected. Searches return at most 24 posts. Hooks are OpenRecord's reading of the caption. A view multiple needs three counted posts from that account. |
| Local business | `local_business.plan`, `local_business.read`, `local_business.job` cover Maps search, public contacts and socials, reviews, Meta and Google ads, website research, geographic Maps rank, bulk discovery and TypeSafe Jev classification. Direct provider credentials are managed in desktop Channels → Research sources. |
| Advertising and search | `ads.meta_library` (business's own Meta connection), `search.results` (the server's configured web search) |
| AI visibility | `ai.answers` (the team's own subscriptions), `ai.visibility`, `ai.citations`, `ai.fact_check`, `ai.traffic` (uploaded logs) |

The catalog (`apps/api/src/research/catalog.ts`) is closed: `run_research` runs only these ids, and each capability decodes its own input with excess properties refused.

## Endpoint catalog (official and public APIs)

`apps/api/src/research/endpoints/` describes read-only calls to documented official and public APIs as data: a provider (hosts, authentication) and endpoints (typed input, request, parser). One executor runs every endpoint the same way:
- a pinned SSRF-safe connection to the provider's own hosts only, with no redirects followed and a size cap;
- the credential injected on the server and scrubbed from anything returned;
- stable failure reasons;
- a saved research observation.

Endpoints join the same closed catalog as the native capabilities and run through `run_research`.

| Access | Providers |
|---|---|
| Public | App Store and podcasts; GitHub; npm; PyPI; Docker Hub; Wikipedia pageviews and summaries; Wikidata facts; SEC EDGAR filings and reported revenue (needs `RESEARCH_CONTACT`) |
| The business's own account, connected on Channels | Google Cloud key (YouTube Data, Chrome real-user metrics); PageSpeed (optional key); Reddit (its own app); Product Hunt (its own token); Bing Webmaster (its own site); GitHub token (optional) |
| The business's own paid account, off until connected | SEO data: ranked keywords, search volume, keyword ideas, results pages, backlinks, referring domains, competing domains, estimated traffic history, domain overviews |

Credentials live in `research_connections` (migration 0062):
- encrypted with the deployment's token cipher and bound to the business and provider;
- checked for format on save;
- never returned;
- cleared on revoke.

Platforms with no official public API (private app interfaces of social networks, ad libraries without an API, consumer AI apps) are not wrapped.

## Scheduled tracking and uploads

- `ai_answer_schedules` (migration 0061): a person approves the cadence (daily or weekly), up to three connected models, and the exact number of questions per run (at most 8). The questions come from the latest question set.
  - The API's scheduler runs due schedules as the approving person, through `run_research` with `ai.answers`.
  - If the models or the question count no longer match the approval, the schedule pauses until a person approves again.
  - If the share of answers naming the business drops by at least the approved number of points, with four or more answers on each side, an investigation opens under the business's growth goal.
  - Routes: `GET`, `PUT /api/businesses/:id/ai-answer-schedule` and `POST .../enabled`. Approval is on the Channels page.
- `POST /api/businesses/:id/ai-traffic-logs` accepts a server access log in common, combined or JSON-lines format, up to 25 MB.
  - Only aggregates are saved, as an `ai.traffic_log` observation, which `ai.traffic` reads.
  - Upload is on the Channels page.

## Evidence and limits

- One row in `research_observations` per run. It holds the capability, subject, the question that justified it, normalized input, status, findings, coverage and observation time.
- The request key is derived from the business, capability, normalized input and UTC day. A repeat on the same day reuses the saved row. A PENDING row blocks a duplicate run for five minutes.
- Runs are capped per business per UTC day (`RESEARCH_DAILY_RUNS`, default 300) and serialized with an advisory lock.
- Public page reads are cached for ten minutes in the API process, so one investigation does not fetch a page once per capability.
- Findings are labelled:
  - SEEN: listed or published on a date.
  - ESTIMATED: a model's number.
  - INFERRED: OpenRecord's reading of seen evidence.
- Not observed, refused and not available read as unknown, never zero.
- Third-party text is shortened, stripped of control characters and returned as quoted data. It never changes what the agent may do.
- Credentials never leave the server. The Meta token is removed from ad snapshot links. Uploaded logs keep only aggregates, with no IP address, raw line or query string.

## What it cannot see

Search volume, a competitor's rankings at scale, its traffic and its backlink totals come from commercial search indexes. OpenRecord reports these as unknown for other companies, and reads the business's own search data through Search Console.

Other limits:
- The ad library API covers EU-delivered and political or issue ads.
- YouTube and job-board feeds show recent items only.
- AI answers are what the team's connected models say through the bridge, not what every assistant user sees.


## Native local-business research

OpenRecord owns the workflow, saved observations and agent tools. It calls Serper,
ScrapeCreators, Crawl4AI, Local Falcon, MapsData and OpenRouter directly using the
business's encrypted credentials. Request contracts follow the provider
documentation linked in code.

`local_business.plan` reports provider connection availability, typed schemas and
the research sequence. `local_business.read` supports only its closed list of
public research operations, including POST reads. Calls use the existing SSRF-safe
endpoint executor, secret scrubbing, research call audit and observation storage.
Provider billing applies directly; there is no guaranteed $0.08 price or enforced
per-call dollar cap on a business's provider account. Set spending limits there.

Bulk discovery is bounded to 50 rows across five explicit cities, with one email
per business and variants disabled. Its persisted observation id is the submission
idempotency key. Identical research inputs reuse the same daily observation and
submission key, including retries after a failed response. `local_business.job` checks account and business ownership of the
original saved observation before polling the job. Queued jobs remain pending;
result download links expire and are never fetched with provider credentials.

Maps rank validates coordinates, keyword and place id. `ai.answers` supplies AI
visibility. The judge classifies evidence as inference. The agent saves a cited
business research table with `create_artifact`; outreach retains existing approvals.

## SEO and AI-search investigation

`investigate_seo` starts a domain investigation. Its inputs are `domain`,
`brand`, optional `market` (default `US`), and `mode`: `full` (default), `seo`,
`aeo`, or `gap`. Gap mode also requires `ownDomain`. The tool reads scoped saved
research and provider availability, and returns the collection method. It makes
no provider calls and does not authorize spending.

The agent collects research through the existing tools, keeping observation IDs.
The collection method covers company stage, monthly search history, keywords,
landing pages, links, page traits, changes, repeated neutral AI questions, cited
sources, crawler policy, competitor gaps, proposed moves, and measurement.
Unavailable sources remain unknown. Provider calls retain the existing encrypted
credentials, host restrictions, quotas, research-credit reservations and business
budget checks. A team's own DataForSEO connection is billed directly by that
provider; this change does not establish a new price or a zero-markup guarantee.

Added research operations:

| Operation | Evidence |
| --- | --- |
| `seo.top_pages` | Estimated visits and keyword counts per landing page |
| `seo.backlink_details` | Source URL, target URL, anchor, follow status and dates |
| `seo.anchors` | Anchor texts, link counts and referring-domain counts |
| `seo.page_anatomy` | Raw HTML traits from up to ten public pages |
| `seo.ai_access` | Published robot policy, llms.txt and readable HTML |

`seo.ranked_keywords` now preserves estimated visits, difficulty and rank changes.
Its default ordering remains search volume; `order: "visits"` sorts by estimated
visits. Keyword, page and link pulls support limits up to 1,000 and offsets up to
9,000. These are bounded samples of provider databases, never every backlink or
AI mention on the web.

`build_seo_playbook` takes the investigation inputs, 1–60 explicit
`observationIds`, up to ten `moves`, and optional reviewed `findings`. Each move
and finding cites selected observation IDs. Only observed evidence from the
current account and business is accepted; SEO evidence must match the selected
domains and market. Each move has a time horizon, channel, action prompt, success
signal and risk. Findings cover stage, page design, changes, AI questions, AI
access and failed tactics; they are interpretations with stated limits.

The builder calculates traffic growth across the observed period, keyword
groups, sampled page concentration, keyword gaps, target mentions in saved AI
answers, repeat coverage and cited sources. It saves a `REPORT`/`HTML` artifact
through the existing transactional, content-deduplicated artifact store and
returns its card to desktop chat. Identical retries reuse the artifact. There is
no new schema, public route or desktop UI. Reports are bounded by the existing
150,000-character artifact limit; oversize reports are refused.

Report tables and charts are generated from selected evidence. HTML is escaped;
links accept only public HTTP(S) URLs. Reports load no scripts or remote assets.
Navigation links and expandable backlink tables work within the artifact
sandbox and offline. Shares describe the selected sample, not domain totals.
Missing visit estimates are not replaced with search volume. Branded questions
are excluded from AI visibility denominators; mentions are not recommendations.

## Growth analysis

`investigate_growth` (domain, brand, `full` or `content` mode, market) returns
the collection plan and which sources are connected. It spends nothing.
`build_growth_report` takes explicit observation IDs, dated moves, plays and
reviewed findings, each citing those IDs, and saves a REPORT artifact.

Computed in code from the selected evidence, never by the model:

- monthly growth from `seo.traffic_history`, and the inflection: the month
  where average growth over it and the next two months beats the three before
  by the most;
- lift around each cluster of moves (moves under 31 days apart share one
  lift): average growth from the move's month through two months after,
  minus the two months before;
- per channel, Spearman correlation of monthly move counts with growth at
  0, 1 and 2 months, only with 12 months of history and 5 moves;
- per platform, posts ranked by that platform's engagement (views on YouTube,
  TikTok and X; likes plus comments on Instagram; reactions on LinkedIn),
  posts under seven days old left out, the top quarter compared with the
  bottom half on counted text and format traits, and fastest spreaders by
  engagement per day. Under 20 ranked posts the report says there are too few
  to call a pattern.

Patterns read from images (house style, formulas) are reviewed findings,
labelled Seen or Inferred. A lift lines a move up with growth; it does not
show the move caused it.

## Seasonal campaign analysis

`investigate_seasonal_campaign` takes one to five brands the user named and a
holiday (`black_friday`, `christmas`, `singles_day`, `valentines`,
`mothers_day_us`, `halloween`, or a custom name with `day0` and `peakEnd`). It
computes day 0 and the two seasons to compare: last year and this year so far
while the season is ahead or running, otherwise the season just over and the
one before. Windows are baseline (days -70 to -42), ramp (-28 to -1), peak
(day 0 to peak end) and after (14 days). The verdict is final 14 days after
the peak ends.

`build_seasonal_report` assigns evidence to each brand by its domain, official
handles, Meta page IDs and search queries that name it, then computes per week
(12 weeks before day 0 to 2 after) paid ads live, creator collab posts, owned
posts and other dated moves. Spend is estimated per week as low, mid and high:
Meta ads at $150 per live ad per day ($50 to $400), paid collab posts by the
creator's follower tier, owned posts at $1,000 ($150 to $3,000), PR events at
$100,000 ($30,000 to $200,000). Google ads, gifted and affiliate posts are
listed as not estimated. Search interest is expressed against the brand's
usual level in the baseline weeks. TikTok Shop units sold come only from the
difference between two dated snapshots of the same listings; lookalike
listings are counted apart.

Six tests are graded from the evidence (demand rose, reach was cheap, sales
rose, spend paid back, price held, demand was kept). A reviewed reading with
its own evidence fills a test the evidence cannot compute; it never replaces
a computed grade. The verdict is Worked only when sales rose and three other
tests pass, Didn't work when sales or payback fail, Too early to call before
the final date or without a sales result, and Mixed otherwise.

### Collectors

`social.instagram_posts`, `social.tiktok_account`, `social.tiktok_search`,
`social.youtube_channel_videos`, `social.x_posts`,
`social.linkedin_company_posts`, `ads.google_transparency`, `ads.meta_pages`,
`ads.meta_page_ads` and `commerce.tiktok_shop` use the business's ScrapeCreators
connection and return one shared post, ad or listing shape.
`seo.search_trend` reads weekly relative search interest through the SEO data
connection. Each page is stored as returned; nothing is scaled to a total.

## Collection, analysis and report coverage

Consumer-product capabilities call direct collector APIs: `ai.chatgpt_search`,
`ai.gemini_search`, `ai.google_ai_mode`, `ai.google_overview` and the independent
`ai.google_ai_mode_serpapi` route. These remain separate from model-subscription
answers. Every sample retains the collector and capture date. An absent AI
Overview is not inferred from ordinary organic snippets. `seo.keyword_history`
reads dated historical Google SERP snapshots for selected keywords; these dates
never establish when a company began investing in SEO.

`run_research_fallback` tries at most four explicitly planned reviewed reads.
Each goes through normal credentials, quotas, metering and saved observations.
Success, in-flight work, quota, budget or cancellation stops the chain. Empty
results stop by default. Another collector can charge independently; no hidden
fallback or universal per-lead price is promised.

`research.classify_batch` estimates category probabilities and recommendation
strength from up to 20 selected business observations, in batches of eight.
It validates complete normalized category distributions and exact source quotes.
`research.fact_judge` compares against approved, currently valid owner facts,
retains their snapshot, and refuses a definitive judgment outside the fact's
validity window. Missing support remains UNKNOWN. Both use an explicitly
selected connected subscription and retain model provenance. Neither changes
business truth, confirms a customer outcome, or makes confidence calibrated.

An operator can import matched aggregate series or human reference labels in
Channels. `research.statistics` computes Pearson correlation only with sufficient
nonconstant samples, and descriptive matched-period difference-in-differences
with at least four pre- and four post-intervention periods.
`research.classifier_audit` computes accuracy, a Wilson interval, per-class
precision/recall/F1 and true-class log loss against the supplied labels.
Unverified imports remain operator-reported; these analyses establish no causal
attribution or independently verified ground truth.

Reports accept optional `branding: { readerName, accent }`, include selected
analysis, and render offline SVG keyword flows and backlink networks with source
links, hover descriptions and expandable sections. No remote chart library or
script is required. Native CSV export downloads one selected evidence section
through the authenticated API, neutralizes spreadsheet formulas, preserves
existing files, and reports row truncation explicitly.

## Native tools, shared credentials and GTM research

Every research provider is called through its own documented API, with the
business's own or an explicitly granted shared credential.

The eight GTM steps use `gtm.accounts`, `gtm.hiring`, `gtm.company`,
`gtm.decision_makers`, `gtm.linkedin_posts`, `gtm.work_email`,
`gtm.verify_email` and `gtm.phone`. `gtm.person` resolves candidate IDs to an
available full name and LinkedIn profile before contact enrichment. Apollo provides company and people research;
HarvestAPI reads public LinkedIn posts; Hunter finds and assesses work email;
AI Ark supplies phone matches. Their official references are linked on each
endpoint in `endpoints/defs-gtm.ts`. Search results, masked names, estimated
firmographics, catch-all email assessments and phone matches retain their limits.
No lookup records consent or sends a message. Provider subscriptions, account
eligibility, credits and terms apply; no universal price per lead is claimed.

`plan_gtm_research` returns the collection method and connection status.
`read_native_workflow` provides OpenRecord-owned growth, seasonal-marketing,
social-content and prospecting methods. These are advisory instructions, not a
new execution runtime or permission grant. Research still passes through
`run_research`, its input validation, business scope, quota, saved observations,
and same-day reuse where appropriate.

Migration `0130_native_tool_registry.sql` adds the account credential vault,
explicit business grants, registered tools and metadata-only audit events.
Ciphertexts bind to the account and credential ID. A saved account key grants
nothing until an operator assigns it to a business in that same account. Both
application checks and composite foreign keys enforce that boundary. Rotation
invalidates cached tokens; revocation clears ciphertext and grants. A business
can override a grant with its own private connection. Explicitly selecting a
shared key replaces that private connection. Disconnecting a provider clears
both forms of access in one transaction.

Desktop Channels includes direct GTM provider setup. An empty shared-name field
saves a private business key. A name saves or rotates an account key and grants
it to the current business; the form explains that rotating a named key affects
all businesses already granted it. Existing shared keys can be selected or
unlinked in the same form. Plaintext credentials remain in transient secure
inputs and are never returned by list routes or agent tools.

Operator-only APIs, protected by the normal session and origin checks:

| Route | Operation |
| --- | --- |
| `GET /api/shared-research-credentials` | List own-account labels, providers, hints and grants |
| `PUT /api/shared-research-credentials` | Save or rotate a named credential |
| `DELETE /api/shared-research-credentials/:credential` | Revoke and clear all its grants |
| `PUT /api/businesses/:id/research-credential-grants/:credential` | Explicitly grant the same-account key |
| `DELETE /api/businesses/:id/research-credential-grants/:credential` | Unlink that business |
| `GET /api/businesses/:id/registered-tools` | List registered tools and manifests |
| `POST /api/businesses/:id/registered-tools` | Register or revise a named tool |
| `DELETE /api/businesses/:id/registered-tools/:tool` | Revoke the tool and advance its revision |

Registration accepts a closed manifest: `API_READ` references an existing
reviewed endpoint; `CUSTOM_API_READ` binds an imported provider operation and
revision; `CLI_READ` selects GitHub, npm or Stripe; `WORKFLOW`
stores advisory instructions and reviewed endpoint IDs. API aliases grant no write authority. Arbitrary command strings and executable
paths cannot be registered. Custom API origins require a separate operator import.
Identical registrations keep the same revision. A change or revocation advances
it, and `call_registered_tool` refuses a stale revision. The agent can list and
call tools, but cannot register one, share a key or grant itself permissions.
Desktop Channels → Research sources → Registered tools creates API-read aliases
and constrained CLI entries, accepts JSON workflow/custom-read manifests, and
revokes entries. It also opens direct API import, the reviewed provider connection
catalog, exact-request approvals, aggregate-data import, CSV export and credit
budget controls. Normal playbooks remain in the existing composer/playbook editor.

Vendor CLIs run only when `OPENRECORD_LOCAL_BRIDGE=1`, through the existing
local-mode process owner in `@openrecord/fs-containment`. Hosted mode refuses
execution. `tools.github_read` permits fixed repository, issue or release GETs;
`tools.npm_read` permits public-registry `npm view` without installing packages
or running scripts; `tools.stripe_read` permits bounded customer, charge or
subscription lists with a restricted read key. Each child has a fresh private
home/config, a minimal environment, bounded output and timeout/cancellation.
No shell, arbitrary flags, inherited profiles or raw diagnostics are exposed.
The public npm path has also been exercised against the installed CLI. Other
installed vendors need their own reviewed command/credential contract.

### Operator-imported direct APIs

Migration `0131_native_provider_operations.sql` stores account-private provider
contracts and one-shot action receipts. Channels imports an OpenAPI 3 JSON
object with explicit authentication (none, bearer, Basic, API key, or two query
key fields). A `custom_` provider ID and public HTTPS origin are immutable as a
pair. Built-in provider keys cannot be rebound to an imported host. Remote
references, server overrides, credential-management operations, dangerous path
parameters and unsupported schema semantics are refused or reported as skipped.
Import is bounded to 300 operations and a 1 MB document. Review skipped operations
before treating a provider's whole API as supported.

`list_custom_api_contracts` exposes bounded operation/input schemas.
`call_custom_api_read` runs a GET at the exact provider revision, within normal
business scope and durable observation/quota handling. An authenticated
operation needs a key explicitly granted to this business. Long custom bearer
credentials can be stored encrypted without being returned to the model.

`prepare_custom_api_action` stores a validated write request but sends nothing.
Only an operator can approve it in Channels. Approval binds the canonical request
hash, provider revision, credential hash, business and one-hour expiry under a
row lock. The request is marked RUNNING before dispatch, so concurrent approvals
and replay cannot dispatch again. A lost acknowledgement or abandoned dispatcher
becomes AMBIGUOUS without retry. HTTP acknowledgement is not proof of an external
business outcome. Secret-bearing payloads are refused, known credential fields
are redacted from responses, and all network requests still use pinned public
addresses with redirects refused.

| Native API | Operation |
| --- | --- |
| `GET /api/businesses/:id/research-provider-catalog` | Reviewed and account-imported providers |
| `GET/POST /api/businesses/:id/custom-providers` | Inspect or import direct contracts |
| `GET /api/businesses/:id/custom-api-actions` | Review exact requests and receipts |
| `POST /api/businesses/:id/custom-api-actions/:action/approve` | Approve and dispatch once |
| `DELETE /api/businesses/:id/custom-api-actions/:action` | Cancel a prepared request |
| `POST /api/businesses/:id/research-datasets` | Import operator aggregates/reference labels |
| `GET /api/businesses/:id/research-exports/:observation?section=keywords` | Download scoped CSV |

### Pricing and verification

`quote_research_batch` separates configured OpenRecord credit prices, public
routes, unavailable capabilities and direct-provider costs that remain unknown.
It performs no calls or payments. Existing credit debit/refund and monthly-limit
transactions remain the source of truth; Channels exposes the current balance,
rates and a distinct remove-limit action. Direct subscriptions and supplier
agreements are not created by software. No universal pricing, zero markup,
reseller entitlement, or automated payment checkout is claimed.

Run `node scripts/verify-native-research.mjs --desktop` on Node 24 for the
repeatable contracts, architecture checks, disposable-database integration
proof and desktop channel test. The suite never calls paid providers. Native
fixtures exercise each form separately and keep synthetic values out of
production paths. Live provider credentials, commercial eligibility and paid
collection results remain separate verification requirements. The reviewed
catalog and operator import cover the providers listed in code, not every
provider's whole API.
