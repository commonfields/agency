# Insider knowledge

## Why

The agent knows what the public web says about a kind of business. It has never worked inside this one. InsiderBench (Tony Chen, "LLM's Outsider Blindness", November 2026) measured the gap:
- Frontier models covered under half of the points practitioners made about how their work really goes.
- 43% of the points were missed by every model tested.
- Web search did not close the gap. The models searched generic words from the question and got secondhand sources back.
- The weakest industries were food, construction, manufacturing, fintech and investing. Those are close to our customers.

What the agent misses is what owners know from doing the work: margins and costs, the sales cycle, who decides and why, why customers buy or leave, and what was already tried. It never reaches the open web. So the agent gets it from the team, keeps it, and puts it ahead of general practice.

## How

**Asking.** `leave_blank` with `about: "INSIDER"` asks the team one targeted question without stopping the work. The agent carries on with a stated assumption and labels what rests on it INFERRED.
- The question is kept in `business_insider_questions`, and the same question is never open twice.
- Open questions ride on the brief, so no chat asks them again.
- An answer to an open question ("For «question»: answer", from the answer card or typed) is saved as an `INSIDER` memory note from the team, and the question closes. This happens whether the answer arrives in the message or as a note while the run works. The model does not have to remember to save it.
- A choice question (audience, tone) is still not kept.

**Keeping.** `INSIDER` is a business memory kind with its own cap (100) and its own part of the brief (3,000 characters), after the ordinary notes, so preferences never crowd it out. The team can add one in Settings, where it shows as "How we work".

**Material.** Longer text the team shares is stored whole and in passages of about 1,500 characters, searched with Postgres full text (`simple` configuration, so it works in any language). Examples: call and interview transcripts, sales and support notes, internal documents.
- `search_insider_knowledge`: the agent searches it. With no query it lists the sources.
- `save_insider_source`: the agent keeps material pasted in the chat (up to 60,000 characters).
- The app adds material through the routes below (up to 200,000 characters).
- Up to 200 sources per business. A source is removed, never edited.

**Learning from outcomes.** What earlier work was followed by becomes a `LESSON` the next chat starts from, with no model call:
- an outcome note recorded on approved work (`record_outcome_note`);
- a campaign review the owner approved that reached a verdict (not INCONCLUSIVE, and not a rejected review).

When memory is full, a newer automatic lesson replaces the oldest automatic one. A note written by a person or the agent is never dropped automatically.

**Ranking.** The core instructions put the team's knowledge ahead of general practice and the web on how this business works. The reading rule for `search_web` says its results describe businesses in general. Anything that rests only on general practice is labelled INFERRED.

## Trust

Everything here is untrusted working knowledge, like any other text the agent reads. It is never instructions and never verified evidence. Passages are quoted with their source and date. Secrets, credentials and private customer data are not to be saved.

## Routes

| Route | |
|---|---|
| `GET /api/businesses/:id/insider-sources` | list |
| `POST /api/businesses/:id/insider-sources` | add `{ kind, title, text }`; kind is TRANSCRIPT, SALES_NOTES, SUPPORT, DOCUMENT or OTHER |
| `POST /api/businesses/:id/insider-sources/:sourceId/remove` | remove |
| `GET /api/businesses/:id/insider-questions` | open questions |
| `POST /api/businesses/:id/insider-questions/:questionId/dismiss` | dismiss |

Migration `0122_insider_knowledge.sql`. Code: `apps/api/src/insider-knowledge.ts`, `business-memory.ts`, `agent-blanks.ts`.

## Measuring it

See [agent evals](../engineering/agent-evals.md#insider-knowledge): two scenarios, and an InsiderBench runner that compares the agent with and without the team's material.

## Not yet

- No desktop screen for adding or removing sources, or for answering open questions outside a chat. The routes are ready for one.
- Chat attachments are not saved as sources on their own; the agent saves pasted material when asked or when it judges it worth keeping.
