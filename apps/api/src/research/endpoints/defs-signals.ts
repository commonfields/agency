// Public conversations that can make a sales conversation timely: posts about a
// problem, and the people who comment on or react to them. Every source returns
// the same shape (one item per post, comment or reaction, with the person as
// the platform shows them), so the signal list can qualify and score them the
// same way. Nothing here contacts anyone.
import { Schema } from "effect"
import { normalizeUrl } from "../inputs.js"
import { arr, obj, txt, num, ok, none } from "./defs-public.js"
import type { AnyEndpoint, Parsed } from "./types.js"

const Query = Schema.String.pipe(Schema.minLength(2), Schema.maxLength(200), Schema.pattern(/^[^\r\n]+$/))
const Token = Schema.optional(Schema.String.pipe(Schema.pattern(/^[A-Za-z0-9_=:.,+/-]{1,1000}$/)))
const Page = Schema.optional(Schema.Int.pipe(Schema.between(1, 20)))
const LinkedInPost = Schema.String.pipe(Schema.maxLength(500), Schema.pattern(/^https:\/\/(www\.)?linkedin\.com\/(posts|feed\/update)\/[^\s?#]+$/))
const RedditPost = Schema.String.pipe(Schema.maxLength(500), Schema.pattern(/^https:\/\/(www\.|old\.)?reddit\.com\/r\/[A-Za-z0-9_]+\/comments\/[A-Za-z0-9]+(\/[^\s?#]*)?$/))

export const SignalPerson = Schema.Struct({ name: Schema.NullOr(Schema.String), headline: Schema.NullOr(Schema.String), url: Schema.NullOr(Schema.String) })
export const SignalItem = Schema.Struct({ kind: Schema.Literal("post", "comment", "reaction"), id: Schema.String, url: Schema.NullOr(Schema.String), at: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String), person: SignalPerson, engagement: Schema.NullOr(Schema.Number) })
export type SignalItem = typeof SignalItem.Type
export const SignalItems = Schema.Struct({ source: Schema.Literal("linkedin", "reddit"), query: Schema.NullOr(Schema.String), post: Schema.NullOr(Schema.String), items: Schema.Array(SignalItem), next: Schema.NullOr(Schema.String) })

const iso = (v: unknown): string | null => {
  const n = num(v)
  if (n !== null) return n > 1e9 && n < 1e11 ? new Date(n * 1000).toISOString() : n >= 1e11 && n < 1e14 ? new Date(n).toISOString() : null
  const s = txt(v, 80); if (!s) return null
  const t = Date.parse(s); return Number.isNaN(t) ? null : new Date(t).toISOString()
}
const url = (v: unknown) => { const s = txt(v, 2000); return s ? normalizeUrl(s) : null }
const person = (name: unknown, headline: unknown, link: unknown) => ({ name: txt(name, 120), headline: txt(headline, 300), url: url(link) })
const out = (source: "linkedin" | "reddit", query: string | null, post: string | null, items: SignalItem[], next: string | null, note: string): Parsed => items.length
  ? ok({ source, query, post, items: items.slice(0, 100), next }, { note: `${note} One page as returned; people are shown as the platform shows them, not verified.` })
  : none("Nothing on this page. That is not proof nobody talks about it.")
const failed = (j: unknown): Parsed | null => { const r = obj(j); return r["success"] === false || (typeof r["error"] === "string" && r["error"]) || r["status"] === "error" ? { failed: "PROVIDER_FAILED" } : null }
const token = (v: unknown) => { const s = txt(v, 1000); return s && /^[A-Za-z0-9_=:.,+/-]+$/.test(s) ? s : null }
const harvestNext = (j: unknown) => { const p = obj(obj(j)["pagination"]); return p["hasNextPage"] === true ? token(p["paginationToken"]) ?? String((num(p["pageNumber"]) ?? 1) + 1) : null }
const reactions = (e: Record<string, unknown>) => num(e["likes"]) ?? arr(e["reactions"]).reduce<number>((s, r) => s + (num(obj(r)["count"]) ?? 0), 0)

const endpoint = (e: Omit<AnyEndpoint, "label" | "cache" | "platform"> & { parse: (j: unknown, i: never) => Parsed }): AnyEndpoint =>
  ({ ...e, platform: "signals", label: "SEEN", cache: "day", parse: (j: unknown, i: unknown) => failed(j) ?? e.parse(j, i as never) })

const LinkedInSearch = Schema.Struct({ query: Query, period: Schema.optional(Schema.Literal("24h", "week", "month")), sort: Schema.optional(Schema.Literal("relevance", "date")), page: Page, paginationToken: Token })
const LinkedInComments = Schema.Struct({ post: LinkedInPost, page: Page, paginationToken: Token })
const LinkedInReactions = Schema.Struct({ post: LinkedInPost, page: Page })
const RedditSearch = Schema.Struct({ query: Query, timeframe: Schema.optional(Schema.Literal("day", "week", "month", "year")), sort: Schema.optional(Schema.Literal("relevance", "new", "top", "comment_count")), after: Token })
const RedditComments = Schema.Struct({ post: RedditPost, cursor: Token })
const H = "https://api.harvestapi.io/linkedin"
const SC = "https://api.scrapecreators.com"

export const SIGNAL_ENDPOINTS: readonly AnyEndpoint[] = [
  endpoint({ id: "signals.linkedin_posts", provider: "harvest", title: "LinkedIn posts about a problem or competitor", docs: "https://docs.harvestapi.io/linkedin-api-reference/post/search",
    description: "Search public LinkedIn posts by keyword in the last day, week or month: text, date, author and profile link, reactions and comments. Use it to find people describing the problem you solve or naming a competitor. Page on with paginationToken.",
    input: LinkedInSearch, subject: (i: typeof LinkedInSearch.Type) => i.query.toLowerCase(),
    request: (i: typeof LinkedInSearch.Type) => ({ method: "GET", url: `${H}/post-search`, query: { search: i.query, postedLimit: i.period ?? "week", sortBy: i.sort ?? "date", page: i.page ?? 1, paginationToken: i.paginationToken } }),
    parse: (j: unknown, i: typeof LinkedInSearch.Type) => out("linkedin", i.query, null, arr(obj(j)["elements"]).flatMap(x => { const r = obj(x), a = obj(r["author"]), id = txt(r["id"], 80)
      return id ? [{ kind: "post" as const, id, url: url(r["linkedinUrl"]), at: iso(obj(r["postedAt"])["date"]) ?? iso(obj(r["postedAt"])["timestamp"]), text: txt(r["content"], 1200),
        person: person(a["name"], a["position"] ?? a["info"], a["linkedinUrl"]), engagement: reactions(obj(r["engagement"])) + (num(obj(r["engagement"])["comments"]) ?? 0) }] : [] }), harvestNext(j), "LinkedIn post search.") }),
  endpoint({ id: "signals.linkedin_comments", provider: "harvest", title: "People who commented on a LinkedIn post", docs: "https://docs.harvestapi.io/linkedin-api-reference/post/post-comments",
    description: "Read the comments on one public LinkedIn post: comment text, date, and each commenter's name, headline and profile link. Commenting is a stronger signal than reacting.",
    input: LinkedInComments, subject: (i: typeof LinkedInComments.Type) => i.post,
    request: (i: typeof LinkedInComments.Type) => ({ method: "GET", url: `${H}/post-comments`, query: { post: i.post, sortBy: "relevance", page: i.page ?? 1, paginationToken: i.paginationToken } }),
    parse: (j: unknown, i: typeof LinkedInComments.Type) => out("linkedin", null, i.post, arr(obj(j)["elements"]).flatMap(x => { const r = obj(x), a = obj(r["actor"]), id = txt(r["id"], 80)
      return id ? [{ kind: "comment" as const, id, url: url(r["linkedinUrl"]), at: iso(r["createdAt"]) ?? iso(r["createdAtTimestamp"]), text: txt(r["commentary"], 1200), person: person(a["name"], a["position"], a["linkedinUrl"]), engagement: null }] : [] }), harvestNext(j), "LinkedIn post comments.") }),
  endpoint({ id: "signals.linkedin_reactions", provider: "harvest", title: "People who reacted to a LinkedIn post", docs: "https://docs.harvestapi.io/linkedin-api-reference/post/post-reactions",
    description: "Read the reactions on one public LinkedIn post: reaction type and each person's name, headline and profile link (often an ID link rather than a vanity name).",
    input: LinkedInReactions, subject: (i: typeof LinkedInReactions.Type) => i.post,
    request: (i: typeof LinkedInReactions.Type) => ({ method: "GET", url: `${H}/post-reactions`, query: { post: i.post, page: i.page ?? 1 } }),
    parse: (j: unknown, i: typeof LinkedInReactions.Type) => out("linkedin", null, i.post, arr(obj(j)["elements"]).flatMap((x, n) => { const r = obj(x), a = obj(r["actor"]), link = url(a["linkedinUrl"])
      return link || txt(a["name"], 120) ? [{ kind: "reaction" as const, id: link ?? `${i.post}#${n}`, url: null, at: null, text: txt(r["reactionType"], 30), person: person(a["name"], a["position"], a["linkedinUrl"]), engagement: null }] : [] }),
      obj(obj(j)["pagination"])["hasNextPage"] === true ? String((i.page ?? 1) + 1) : null, "LinkedIn post reactions.") }),
  endpoint({ id: "signals.reddit_posts", provider: "scrapecreators", title: "Reddit posts about a problem or competitor", docs: "https://docs.scrapecreators.com/v1/reddit/search",
    description: "Search public Reddit posts by keyword in the last day, week, month or year: title and text, community, author, score, comments and link. Reddit names are pseudonyms; read the thread before treating one as a buyer.",
    input: RedditSearch, subject: (i: typeof RedditSearch.Type) => i.query.toLowerCase(),
    request: (i: typeof RedditSearch.Type) => ({ method: "GET", url: `${SC}/v1/reddit/search`, query: { query: i.query, filter: "posts", sort: i.sort ?? "new", timeframe: i.timeframe ?? "week", after: i.after, trim: true } }),
    parse: (j: unknown, i: typeof RedditSearch.Type) => out("reddit", i.query, null, arr(obj(j)["posts"]).flatMap(x => { const r = obj(x), id = txt(r["id"], 40), permalink = txt(r["permalink"], 500)
      return id ? [{ kind: "post" as const, id, url: permalink ? normalizeUrl(`https://www.reddit.com${permalink}`) : url(r["url"]), at: iso(r["created_at_iso"]) ?? iso(r["created_utc"]),
        text: [txt(r["title"], 300), txt(r["selftext"], 900)].filter(Boolean).join("\n") || null, person: person(r["author"], txt(r["subreddit"], 60) ? `r/${txt(r["subreddit"], 60)}` : null, txt(r["author"], 60) ? `https://www.reddit.com/user/${txt(r["author"], 60)}` : null),
        engagement: (num(r["score"]) ?? 0) + (num(r["num_comments"]) ?? 0) }] : [] }), token(obj(j)["after"]), "Reddit post search.") }),
  endpoint({ id: "signals.reddit_comments", provider: "scrapecreators", title: "Comments on a Reddit post", docs: "https://docs.scrapecreators.com/v1/reddit/post/comments",
    description: "Read the top-level comments on one Reddit post: author, text, date, score and link. Use it on threads where people ask for recommendations or describe the problem.",
    input: RedditComments, subject: (i: typeof RedditComments.Type) => i.post,
    request: (i: typeof RedditComments.Type) => ({ method: "GET", url: `${SC}/v1/reddit/post/comments`, query: { url: i.post, cursor: i.cursor, trim: true } }),
    parse: (j: unknown, i: typeof RedditComments.Type) => out("reddit", null, i.post, arr(obj(j)["comments"]).flatMap(x => { const r = obj(x), id = txt(r["id"], 40), author = txt(r["author"], 60)
      return id && author && author !== "[deleted]" ? [{ kind: "comment" as const, id, url: url(r["url"]) ?? (txt(r["permalink"], 500) ? normalizeUrl(`https://www.reddit.com${txt(r["permalink"], 500)}`) : null), at: iso(r["created_at_iso"]) ?? iso(r["created_utc"]),
        text: txt(r["body"], 1200), person: person(author, null, `https://www.reddit.com/user/${author}`), engagement: num(r["score"]) }] : [] }), obj(obj(j)["more"])["has_more"] === true ? token(obj(obj(j)["more"])["cursor"]) : null, "Reddit comments.") }),
]
