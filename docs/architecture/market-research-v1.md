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
| UGC library | `ugc.catalog_search`, `ugc.catalog_post` read UGC Formats metadata and media links with attribution. Public searches expose at most 24 results. The desktop renders portrait covers and opens playback in the side panel. |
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
business's encrypted credentials. No treg token, relay or runtime catalog is used.
The provider request contracts were checked against the Apache-2.0 reference
snapshot at `vendor/treg` commit `8e402a0` and provider documentation linked in code.
No upstream service code is required at runtime.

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

## SEO and AEO reverse engineering

`reverse_engineer_seo` starts a domain investigation. Its inputs are `domain`,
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

### Upstream scope and remaining parity

The reference was treg's `skills/rea-seo/SKILL.md` at upstream commit
`b80e3bb9dba371f7495be2982c916e9da3db9c79`, inspected on 2026-12-04.
This is an independent implementation using OpenRecord's infrastructure; no treg
source or skill text is embedded. Treg's current `LICENSE` includes a restriction
on hosted or embedded services for third parties without prior written permission.

This implementation is not full treg parity. Remaining differences include:

- Consumer ChatGPT, Gemini, Google AI Mode and AI Overview scraping, and treg's
  provider fallback routes. Existing AI checks use connected model subscriptions.
- Historical keyword snapshots for dating the start of an SEO push; today's
  ranked keywords and archive capture dates cannot establish that date.
- Bulk probabilistic classification, recommendation scoring, fact-judging quality
  audits and automatic correlation/control analyses. Reviewed findings can record
  evidence and limitations, but do not implement these statistical operations.
- Treg's exact dashboard, ECharts Sankeys and network charts, CSV exports and
  reader-brand generator. The current report uses script-free tables, a traffic
  chart and expandable backlink rows under the existing artifact policy.
- Live paid-provider and installed-desktop verification. Fixture tests do not
  establish provider credentials, consumer-product coverage or customer outcomes.

The broader treg registry, CLI execution, team credential sharing and non-SEO
provider catalog are separate products and are not imported by this change.

## Native tools, shared credentials and GTM research

These capabilities are OpenRecord implementations. They do not connect to treg,
embed its source, require its CLI, or use its account or billing. Existing
research providers continue to call their own documented APIs directly.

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

Registration accepts one closed manifest: `API_READ` references an existing
reviewed endpoint; `CLI_READ` selects the restricted GitHub driver; `WORKFLOW`
stores advisory instructions and reviewed endpoint IDs. Arbitrary hosts, HTTP
write actions, command strings and executable paths cannot be registered.
Identical registrations keep the same revision. A change or revocation advances
it, and `call_registered_tool` refuses a stale revision. The agent can list and
call tools, but cannot register one, share a key or grant itself permissions.
Desktop Channels → Research sources → Registered tools creates API-read aliases
and the constrained GitHub CLI entry, and revokes existing entries. Custom
workflow manifests use the operator API; normal playbooks remain in the existing
composer and playbook editor.

`tools.github_read` runs only fixed `gh api --method GET` commands for repository,
issue or release data. It uses the business's resolved GitHub credential, a
fresh temporary home and a minimal environment; ambient server logins and
unrelated keys are not inherited. No shell or caller-supplied flags are used.
Output is capped, timeouts and cancellation stop the child, diagnostics are
withheld, returned credentials are scrubbed, and the temporary home is removed.
The default executable is `/usr/local/bin/gh`. This is a constrained vendor CLI
adapter, not a general command runner. Other CLI drivers require their own
reviewed argument and credential contracts.

This adds native platform building blocks, not every endpoint or provider in
another product's catalog. Generic write adapters, arbitrary vendor CLIs,
reseller account agreements, universal pricing, and a custom-workflow manifest editor
are not implemented. Live paid-provider results require real connected accounts;
fixture tests establish contracts and isolation, not data coverage or lead quality.
