# AI search

How a business shows up when buyers ask AI models about what it sells, and the
work that changes it. It is OpenRecord's answer to "are we being recommended by
AI, and what do we do about it", and it covers what the market calls GEO
(being named and cited in generated answers), AEO (being the answer an
assistant gives) and the SEO underneath both (the pages AI search reads).

## Where it runs

Every question is asked on the team's own connected AI subscriptions through
the bridge (Codex, Claude Code, Cursor, CLIProxy), each with its own web
search. Nothing runs on a hosted model and no third-party tracking service is
called. These are the models behind the AI apps buyers use; the consumer apps
can answer differently, so the page reads trends, not one run.

## What it measures

From the saved `ai.answers` observations (`apps/api/src/research/answers.ts`):

| Number | Definition |
|---|---|
| Visibility score (0 to 100) | Per answer: 100 when the business is the only brand named, 90 named first among several, 70 second, 55 third, 35 later, 0 not named. The score is the average over every answer in the period, zeros included. Prominence only: a critical mention scores as its place does. Computed the same way for each model, each question, each competitor and each day. |
| Named in answers | Answers that name the business, out of all answers. |
| Average position | The business's place among the brands an answer names, by first mention, averaged over the answers that name it. |
| Your site cited | Answers that use one of the business's own pages as a source. |
| Share of voice | For each brand: answers naming it, and its share of all brand mentions. |
| Sources | Every cited domain and page, by owner (yours, a competitor's, third party) and type (review site, forum, comparison, news, docs, ...). |
| Competitors found in answers | Brands the answers put forward that the business had not named: written as a name in bold or at the start of a list item, in at least two answers, or in one when a page of its own site was cited. They are counted in share of voice and positions (matched by case, so a common word is not taken for a brand), marked "found in answers", and one press asks the agent to start tracking the real ones. |
| What the AI searched for | The web searches the models ran while answering (query fan-out), most frequent first. |
| Where you are missing | Questions where competitors are named and the business is not, with the sources those answers used and the closest page of the business's own. |

## How it runs

- `GET /api/businesses/:id/ai-search?days=28` returns the page: the
  subscriptions asked, the tracking state and the report.
- `POST /api/businesses/:id/ai-search/run` asks the tracked questions now.
- Questions come from the latest question set; with none, starter questions
  are written from the setup brief (category, audience, competitors) as a
  buyer would ask, never naming the business.
- Manual checks use the business's connected subscriptions. The daily answer
  limit is set by `AI_SEARCH_DAILY_ASKS` (120 by default). Recurring checks use
  the approved AI answer schedule.

## In the desktop app

Sidebar, AI presence, Visibility tab (`apps/desktop/src/ui/ai_search.rs`; the Accuracy tab is the AI answers review): the four headline
numbers, the leaderboard of every brand named (tracked and found), the trend, each model, every question
(weakest first), the sources AI relies on, what it searched for, and the gaps.
Each gap has two actions that start the agent: write the page that answers the
question (prepared as a change to approve), and get onto the sources the
answers use (kept as citation targets).

## Next

- Questions about the competitors found in answers ("alternatives to …"), once they are tracked.
- Prompt suggestions from Search Console queries and the site's own pages; topics and personas.
- Crawl-to-citation: AI crawler visits (log feed) joined to the pages that get cited.
- AI search revenue: AI-referred visits (GA4) and the conversions and revenue they bring.
- Outreach queue for citation targets, and content drafts for every gap.
- AI shopping answers for product businesses.
