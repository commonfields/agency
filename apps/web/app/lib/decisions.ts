import type { DecisionItem } from "@/lib/api"

/**
 * Decisions waiting on a person, in the same words and with the same calls as
 * the desktop Inbox (`apps/desktop/src/decisions.rs`). Every kind the API sends
 * is read here; one this file does not know is skipped instead of breaking the page.
 */

type V = Record<string, unknown>

export type Act =
  | { kind: "Publication"; version: number; digest: string; destination: string; tested: boolean; stale: boolean; blocking: number }
  | { kind: "Review" }
  | { kind: "Strategy" }
  | { kind: "Growth"; status: string; revision: number }
  | { kind: "WordPress" }
  | { kind: "Webflow" }
  | { kind: "GitHub"; sha: string; revision: number }
  | { kind: "Account" }
  | { kind: "Draft" }
  | { kind: "Acquisition"; cost: number | null; blocked: boolean }
  | { kind: "Check" }
  | { kind: "Connect"; channel: string; key: boolean; help: { url: string; example: string } | null }

export type Section = { label: string; before: string | null; text: string }
export type Sender = { provider: string | null; model: string | null; session: string | null; text: string }

export type Decision = {
  key: string
  id: string
  kind: string
  businessId: string
  businessName: string
  conversationId: string | null
  createdAt: string | null
  label: string
  title: string
  summary: string
  sections: Section[]
  body: string | null
  artifact: string | null
  note: string | null
  act: Act
  approve: string
  decline: string
  feedbackTitle: string
  feedbackKind: string
  agent: Sender | null
}

const obj = (v: unknown): V => (v && typeof v === "object" && !Array.isArray(v) ? (v as V) : {})
const s = (v: unknown, k: string): string => {
  const x = obj(v)[k]
  return typeof x === "string" ? x : typeof x === "number" ? String(x) : ""
}
const opt = (v: unknown, k: string): string | null => s(v, k) || null
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [])
const clip = (x: string, n: number) => ([...x].length <= n ? x : [...x].slice(0, n).join("") + "…")
const money = (v: unknown, currency: string) => {
  const n = num(v)
  return n === null ? "" : `${currency || "USD"} ${n.toFixed(2)}`
}

/** HTML as the words a person reads. */
export function plain(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " [structured data] ")
    .replace(/<[^>]*>/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
}

const sec = (label: string, text: string): Section => ({ label, before: null, text })

export function parseDecision(item: DecisionItem | V): Decision | null {
  const v = item as V
  const kind = s(v, "type")
  const business = obj(v["business"])
  const agentRaw = v["agent"]
  const d: Decision = {
    key: "",
    id: "",
    kind,
    businessId: s(business, "id"),
    businessName: s(business, "name"),
    conversationId: opt(v, "conversationId"),
    createdAt: opt(v, "createdAt"),
    label: "",
    title: "",
    summary: "",
    sections: [],
    body: null,
    artifact: null,
    note: null,
    act: { kind: "Draft" },
    approve: "Approve",
    decline: "Reject",
    feedbackTitle: "",
    feedbackKind: "AGENT_PROPOSAL",
    agent: agentRaw && typeof agentRaw === "object" ? { provider: opt(agentRaw, "provider"), model: opt(agentRaw, "model"), session: opt(agentRaw, "session"), text: s(agentRaw, "text") } : null,
  }
  switch (kind) {
    case "MARKETING_STRATEGY": {
      const r = v["strategy"]
      if (!r) return null
      const rr = obj(r)
      d.id = s(r, "id")
      d.label = "Marketing strategy"
      d.title = `Strategy version ${num(rr["version"]) ?? 0}`
      d.summary = s(r, "rationale")
      const replaces = obj(rr["replaces"])
      for (const [label, key] of [["Audience", "audience"], ["Positioning", "positioning"], ["Offer", "offer"], ["Voice", "voice"], ["Budget limit", "budgetLimit"]] as const) {
        const text = s(r, key)
        const before = typeof replaces[key] === "string" ? (replaces[key] as string) : null
        if (text) d.sections.push({ label, before: before !== null && before !== text ? before : null, text })
      }
      const bets = strings(rr["priorityBets"]).join("\n")
      if (bets) d.sections.push(sec("Priority bets", bets))
      const avoid = strings(rr["avoidPhrases"]).join("\n")
      if (avoid) d.sections.push(sec("Phrases to avoid", avoid))
      d.note = "Approving makes this the strategy every campaign and draft follows. The budget limit is for planning and never approves spending."
      d.approve = "Approve strategy"
      d.act = { kind: "Strategy" }
      d.feedbackKind = "MARKETING_STRATEGY"
      d.feedbackTitle = d.title
      break
    }
    case "CAMPAIGN_REVIEW": {
      const r = v["review"]
      if (!r) return null
      d.id = s(r, "id")
      d.label = "Campaign review"
      d.title = s(r, "campaignTitle")
      const verdict = ({ KEEP: "Keep it running", CHANGE: "Change it", STOP: "Stop it" } as Record<string, string>)[s(r, "verdict")] ?? "Too early to judge"
      d.summary = `Proposed verdict: ${verdict}.`
      const e = obj(obj(r)["evidence"])
      const totals = obj(e["totals"])
      let evidence = `${num(totals["views"]) ?? 0} views and ${num(totals["inquiries"]) ?? 0} recorded inquiries on the live pages.`
      for (const reason of strings(obj(e["sufficiency"])["reasons"])) evidence += `\n${reason}`
      d.sections = [sec("What the agent found", s(r, "summary")), sec("Recorded evidence", evidence)]
      const next = [s(r, "nextHypothesis"), s(r, "nextChange")].filter(Boolean)
      if (next.length) d.sections.push(sec("Next experiment", next.join("\n")))
      d.note = "Approving records this verdict and the next experiment. Nothing is published, changed or spent. Inquiries are recorded submissions, not qualified leads."
      d.approve = "Record review"
      d.act = { kind: "Review" }
      d.feedbackKind = "CAMPAIGN_REVIEW"
      d.feedbackTitle = d.title
      break
    }
    case "CAMPAIGN_PUBLICATION": {
      const p = v["publication"]
      if (!p) return null
      const pp = obj(p)
      d.id = s(p, "id")
      d.label = "Campaign publication"
      d.title = s(p, "title")
      d.summary = "Publish this exact saved artifact as an OpenRecord-hosted campaign page with an inquiry form."
      d.artifact = opt(p, "artifactId")
      const version = num(pp["artifactVersion"]) ?? 0
      d.sections = [sec("Destination", s(p, "destination")), sec("Artifact revision", `Version ${version}`), sec("Inquiry button", s(p, "ctaLabel")), sec("Privacy notice", s(p, "privacyNotice"))]
      const findings = Array.isArray(pp["checks"]) ? (pp["checks"] as unknown[]).map(obj) : []
      const lines = (severity: string) => findings.filter((f) => f["severity"] === severity).map((f) => `- ${s(f, "message")}`).join("\n")
      const blocking = lines("BLOCKING")
      if (blocking) d.sections.push(sec("Must fix before publishing", blocking))
      const warnings = lines("WARNING")
      if (warnings) d.sections.push(sec("Check before approving", warnings))
      if (!findings.length && pp["checked"] === true) d.sections.push(sec("Pre-launch checks", "Links, placeholders, headings and claims checked. Nothing found."))
      d.note = "Approval makes this exact revision public. Inquiries appear in this campaign; no email notification is sent. Test inquiries do not count as results."
      d.approve = "Approve and publish"
      d.act = { kind: "Publication", version, digest: s(p, "contentDigest"), destination: s(p, "destination"), tested: pp["trackingTested"] === true, stale: pp["stale"] !== false, blocking: num(pp["blocking"]) ?? 0 }
      d.feedbackKind = "CAMPAIGN_PUBLICATION"
      d.feedbackTitle = d.title
      break
    }
    case "GROWTH_OPPORTUNITY": {
      const o = v["opportunity"]
      if (!o) return null
      const oo = obj(o)
      d.id = s(o, "id")
      d.label = "Proposed work"
      d.title = s(o, "title")
      d.summary = s(o, "problemStatement")
      const suggested = Array.isArray(oo["evidence"]) && (oo["evidence"] as unknown[]).some((x) => s(x, "type") === "MODEL_SUGGESTION")
      d.sections = [
        sec("The change", s(o, "proposedChange")),
        sec("Why it could help", s(o, "expectedMechanism")),
        sec("What we don't know", s(o, "uncertainty")),
        sec("Where this came from", suggested ? "Suggested by OpenRecord from your brief and homepage. An idea to try, not a measured result." : s(o, "source")),
      ]
      d.note = "Approving starts the work: the agent makes the finished change in a chat. Nothing goes live on your site until you approve that too."
      d.approve = "Approve and start"
      d.act = { kind: "Growth", status: s(o, "status"), revision: num(oo["revision"]) ?? 1 }
      d.decline = "Not now"
      d.feedbackTitle = d.title
      d.feedbackKind = "GROWTH_OPPORTUNITY"
      if (s(o, "status") !== "PROPOSED") return null
      break
    }
    case "WORDPRESS_CHANGE": {
      const c = v["change"]
      if (!c) return null
      const cc = obj(c)
      d.id = s(c, "id")
      const ck = s(c, "kind")
      const target = s(c, "targetTitle")
      const what =
        ck === "UPDATE_COPY" ? `Update the copy of "${target}"`
        : ck === "SET_SEO" ? `New search title and description for "${target}"`
        : ck === "ADD_FAQ" ? `Add an FAQ to "${target}"`
        : `Publish a new ${s(c, "postType") === "pages" ? "page" : "post"}`
      d.label = "Website change"
      d.title = `Website change: ${target}`
      d.summary = s(c, "rationale")
      const after = obj(cc["after"])
      const before = obj(cc["before"])
      if (ck === "ADD_FAQ") {
        const b = s(before, "content")
        const a = s(after, "content")
        d.sections.push(sec("Added at the end of the page", clip(plain(a.slice(Math.min(b.trimEnd().length, a.length))), 1200)))
      } else {
        const t = opt(after, "title")
        if (t) d.sections.push({ label: "Title", before: ck !== "CREATE_POST" ? s(before, "title") : null, text: t })
        const meta = obj(after["meta"])
        const keys = Object.keys(meta).sort((x, y) => Number(!x.includes("title")) - Number(!y.includes("title")))
        for (const k of keys) {
          const old = before["meta"] ? s(before["meta"], k) : null
          d.sections.push({ label: k.includes("title") ? "Search title" : "Search description", before: old, text: s(meta, k) })
        }
        const body = opt(after, "content")
        if (body) d.body = clip(plain(body), 3000)
      }
      const link = opt(c, "targetLink")
      if (link) d.sections.push(sec("Page", link))
      d.note = "Approving publishes this to your WordPress site. You can undo it afterwards."
      d.act = { kind: "WordPress" }
      d.approve = "Approve and publish"
      d.feedbackTitle = what
      d.feedbackKind = "WORDPRESS_CHANGE"
      if (s(c, "status") !== "PROPOSED") return null
      break
    }
    case "WEBFLOW_CHANGE": {
      const c = v["change"]
      if (!c) return null
      const cc = obj(c)
      d.id = s(c, "id")
      const ck = s(c, "kind")
      const target = s(c, "targetTitle")
      const after = obj(cc["after"])
      const before = obj(cc["before"])
      d.label = "Website change"
      d.title = ck === "SET_PAGE_SEO" ? `Search title and description: ${target}` : ck === "CREATE_CMS_ITEM" ? `New post: ${target}` : `Website change: ${target}`
      d.summary = s(c, "rationale")
      if (after["seo"]) {
        for (const [key, name] of [["title", "Search title"], ["description", "Search description"]] as const) {
          const text = opt(after["seo"], key)
          if (text) d.sections.push({ label: name, before: before["seo"] ? s(before["seo"], key) : null, text })
        }
      }
      const fields = obj(after["fieldData"])
      for (const [k, val] of Object.entries(fields)) {
        const text = typeof val === "string" ? plain(val) : ""
        if (!text) continue
        const old = ck !== "CREATE_CMS_ITEM" && before["fieldData"] ? plain(s(before["fieldData"], k)) : null
        const name = k.replace(/-/g, " ")
        d.sections.push({ label: name.charAt(0).toUpperCase() + name.slice(1), before: old, text: clip(text, 1200) })
      }
      const link = opt(c, "targetLink")
      if (link) d.sections.push(sec("Page", link))
      d.note = "Approving publishes this to your Webflow site. You can undo it afterwards."
      d.act = { kind: "Webflow" }
      d.approve = "Approve and publish"
      d.feedbackTitle = d.title
      d.feedbackKind = "WEBFLOW_CHANGE"
      if (s(c, "status") !== "PROPOSED") return null
      break
    }
    case "GITHUB_CHANGE": {
      const c = v["change"]
      if (!c) return null
      d.id = s(c, "id")
      d.label = "Website change"
      d.title = `Website change: ${s(c, "filePath")}`
      d.summary = s(c, "rationale")
      d.sections.push(sec("Repository", `${s(c, "owner")}/${s(c, "repository")} on ${s(c, "baseBranch")}`))
      const initiative = opt(c, "initiative")
      if (initiative) d.sections.push(sec("Part of", initiative))
      d.sections.push(sec("Page", s(c, "liveUrl")))
      d.body = clip(s(c, "diff"), 6000)
      d.note = "Approving opens a pull request with exactly this change. It goes live when the pull request is merged and your site deploys; OpenRecord then checks the live page."
      d.act = { kind: "GitHub", sha: s(c, "patchSha256"), revision: num(obj(c)["revision"]) ?? 1 }
      d.approve = "Approve and open pull request"
      d.decline = "Not now"
      d.feedbackTitle = d.title
      d.feedbackKind = "GITHUB_CHANGE"
      if (s(c, "state") !== "PREPARED") return null
      break
    }
    case "CONNECTION_REQUEST": {
      const r = v["request"]
      if (!r) return null
      d.id = s(r, "id")
      d.label = "Needs a connection"
      d.title = `Connect ${s(r, "name")}`
      d.summary = s(r, "purpose")
      const key = obj(r)["key"]
      const help = key && typeof key === "object" ? { url: s(key, "url"), example: s(key, "example") } : null
      d.act = { kind: "Connect", channel: s(r, "channel"), key: help !== null, help }
      d.approve = "Connect"
      d.decline = "Not now"
      d.feedbackTitle = d.title
      d.feedbackKind = "CONNECTION_REQUEST"
      break
    }
    case "ACCOUNT_ACTION": {
      const a = v["action"]
      if (!a) return null
      const aa = obj(a)
      d.id = s(a, "id")
      const target = obj(aa["target"])
      const after = obj(aa["after"])
      const before = obj(aa["before"])
      const campaign = `"${s(target, "campaignName")}"`
      const currency = s(target, "currency")
      const ak = s(a, "kind")
      const rating = s(target, "rating")
      d.title =
        ak === "REPLY_TO_REVIEW" ? `Reply to ${s(target, "reviewer")}'s ${rating ? `${rating}-star ` : ""}review`
        : ak === "PAUSE_CAMPAIGN" ? `Pause the campaign ${campaign}`
        : ak === "ENABLE_CAMPAIGN" ? `Turn on the campaign ${campaign}`
        : ak === "SET_DAILY_BUDGET" ? `Daily budget of ${campaign}: ${money(before["daily"], currency)} to ${money(after["daily"], currency)}`
        : ak === "CREATE_SEARCH_AD" ? `New search ad in "${s(target, "adGroupName")}" (${campaign})`
        : ak === "PUBLISH_POST" ? `LinkedIn post as ${s(target, "authorName")}`
        : ak.replace(/_/g, " ").toLowerCase()
      d.label = "Account change"
      d.summary = s(a, "rationale")
      d.approve = "Approve and apply"
      if (ak === "REPLY_TO_REVIEW") {
        d.sections.push(sec("The review", s(target, "comment") || "(no text)"))
        d.sections.push({ label: "Your reply", before: opt(before, "reply"), text: s(after, "reply") })
        d.note = "The reply is public on Google, under the review."
        d.approve = "Approve and post"
      } else if (ak === "PUBLISH_POST") {
        d.sections.push(sec("The post", s(after, "text")))
        d.note = s(target, "authorKind") === "PAGE"
          ? "Published publicly on LinkedIn as soon as you approve. Undo deletes it. Its results show up in later reports."
          : "Published publicly on LinkedIn as soon as you approve. Undo deletes it. LinkedIn shares no results for profile posts."
        d.approve = "Approve and post"
      } else if (ak === "CREATE_SEARCH_AD") {
        d.sections.push(sec("Headlines", strings(after["headlines"]).join(" | ")))
        d.sections.push(sec("Descriptions", strings(after["descriptions"]).join(" ")))
        d.sections.push(sec("Goes to", s(after, "finalUrl")))
        d.note = "Created paused: it doesn't run or spend until someone turns it on."
      } else if (ak === "SET_DAILY_BUDGET") {
        d.note = "Google can spend up to twice the daily budget on a single day; the monthly total stays within about 30 times it."
      } else if (ak === "ENABLE_CAMPAIGN") {
        const micros = num(after["budgetDailyMicros"])
        d.note = `Enabling can spend from the existing ${after["budgetShared"] === true ? "shared " : ""}daily budget of ${money(micros === null ? null : micros / 1_000_000, currency)}. Google may spend more than the daily amount on an individual day.`
      }
      const scheduled = s(a, "scheduledFor")
      const at = scheduled ? new Date(scheduled) : null
      if (at && !Number.isNaN(at.getTime()) && at.getTime() > Date.now()) {
        const when = `${at.toLocaleDateString(undefined, { weekday: "long" })} ${at.toLocaleDateString(undefined, { day: "numeric", month: "short" })} at ${at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`
        d.note = d.note ? `Goes out ${when}, once approved. ${d.note}` : `Goes out ${when}, once approved.`
        d.approve = "Approve and schedule"
      }
      d.act = { kind: "Account" }
      d.feedbackTitle = d.title
      d.feedbackKind = "ACCOUNT_ACTION"
      if (s(a, "status") !== "PROPOSED") return null
      break
    }
    case "AGENT_PROPOSAL": {
      const p = v["proposal"]
      if (!p) return null
      d.id = s(p, "id")
      d.title = s(p, "message")
      const payload = obj(p)["payload"]
      const text = payload ? opt(payload, "text") : null
      const pk = s(p, "kind")
      if (pk === "REQUEST_CHECK") {
        d.label = "Re-check"
        d.summary = "Proposed re-check"
        d.note = "Approval queues one external measurement call using 9Router and the model you choose. Estimated cost is unavailable; provider charges may apply. No fact or judgment is approved."
        d.act = { kind: "Check" }
        d.approve = "Approve and queue check"
        d.feedbackTitle = `Re-check: ${d.title}`
      } else if (pk === "REQUEST_ACQUISITION_BATCH") {
        const plan = payload ? obj(payload)["measurementPlan"] : null
        const cost = plan ? num(obj(plan)["estimatedMaxCostUsd"]) : null
        const missing = plan ? strings(obj(plan)["missingRequirements"]) : []
        d.label = "Measurement"
        d.summary = "Proposed acquisition measurement"
        d.body = text ?? "Measurement plan unavailable"
        d.approve = cost !== null ? `Approve estimated USD ${cost.toFixed(2)} and queue` : "Approve and queue"
        d.act = { kind: "Acquisition", cost, blocked: !plan || missing.length > 0 }
        d.feedbackTitle = "Acquisition measurement"
      } else {
        d.label = pk === "PREPARE_CLIENT_REPORT" ? "Client report" : pk === "PROPOSE_QUESTION_SET" ? "Buyer questions" : "Draft"
        d.summary = pk === "PREPARE_CLIENT_REPORT" ? "Private client report, awaiting review" : pk === "PROPOSE_QUESTION_SET" ? "Buyer-question proposal, awaiting review" : "Suggested fix, waiting for you"
        d.body = text ?? "Sources not available"
        d.note = "Accepting saves the draft. Nothing is published or sent."
        d.approve = "Accept draft"
        d.act = { kind: "Draft" }
        d.feedbackTitle = d.title
        d.feedbackKind = "AGENT_DRAFT"
      }
      if (s(p, "status") !== "PROPOSED") return null
      break
    }
    default:
      return null
  }
  if (!d.id) return null
  if (!d.title) d.title = "A decision is waiting"
  d.sections = d.sections.filter((x) => x.text.trim())
  d.key = `${kind}:${d.id}`
  return d
}

export function parseDecisions(items: readonly (DecisionItem | V)[]): Decision[] {
  return items.map(parseDecision).filter((d): d is Decision => d !== null)
}

/** Why approving is not possible here, if it isn't. */
export function blocked(d: Decision, model: string | null): string | null {
  const a = d.act
  if (a.kind === "Publication") {
    if (a.stale) return "The campaign or artifact changed. Ask the agent to prepare the current revision."
    if (a.blocking > 0) return "The pre-launch checks found problems that must be fixed first. Ask the agent to fix them in a new version."
    if (!a.tested) return "Open the prelaunch test and submit a test inquiry, then refresh this decision."
  }
  if (a.kind === "Acquisition") {
    if (a.cost === null) return "Approval is blocked until a measurement cost bound is configured and a new proposal is prepared."
    if (a.blocked) return "The measurement plan is missing something it needs, so it can't run yet."
  }
  if (a.kind === "Check" && !model) return "Choose the measurement model the re-check runs on."
  return null
}

const enc = encodeURIComponent
const uuid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`)

export function approveCall(d: Decision, model: string | null): [string, unknown] {
  const b = enc(d.businessId)
  const id = enc(d.id)
  const a = d.act
  switch (a.kind) {
    case "Publication": return [`/api/businesses/${b}/campaign-publications/${id}/approve`, { artifactVersion: a.version, contentDigest: a.digest, destination: a.destination }]
    case "Review": return [`/api/businesses/${b}/campaign-reviews/${id}/approve`, {}]
    case "Strategy": return [`/api/businesses/${b}/marketing-strategy/${id}/approve`, {}]
    case "Growth": return [`/api/growth/clients/${b}/opportunities/${id}/approve`, { expectedStatus: a.status, expectedRevision: a.revision, idempotencyKey: uuid(), reason: "Approved in OpenRecord" }]
    case "WordPress": return [`/api/businesses/${b}/wordpress/changes/${id}/approve`, {}]
    case "Webflow": return [`/api/businesses/${b}/webflow/changes/${id}/approve`, {}]
    case "GitHub": return [`/api/growth/clients/${b}/connected-executions/${id}/approve`, { reviewedPatchSha256: a.sha, expectedRevision: a.revision, reason: "Approved in the Inbox", idempotencyKey: uuid() }]
    case "Account": return [`/api/businesses/${b}/account-actions/${id}/approve`, {}]
    case "Connect": return [`/api/businesses/${b}/connection-requests/${id}/connected`, {}]
    case "Draft": return [`/api/businesses/${b}/agent/proposals/${id}/approve`, { draftOnly: true }]
    case "Acquisition": return [`/api/businesses/${b}/agent/proposals/${id}/approve`, { approveAcquisition: true, maxCostUsd: a.cost ?? 0 }]
    case "Check": return [`/api/businesses/${b}/agent/proposals/${id}/approve`, { provider: "9router", requestedModel: model ?? "" }]
  }
}

export function declineCall(d: Decision, reason: string | null): [string, unknown] {
  const b = enc(d.businessId)
  const id = enc(d.id)
  const a = d.act
  const why = (fallback: string) => (reason ? `Declined: ${reason}` : fallback).slice(0, 500)
  switch (a.kind) {
    case "Publication": return [`/api/businesses/${b}/campaign-publications/${id}/reject`, {}]
    case "Review": return [`/api/businesses/${b}/campaign-reviews/${id}/reject`, {}]
    case "Strategy": return [`/api/businesses/${b}/marketing-strategy/${id}/reject`, {}]
    case "Growth": return [`/api/growth/clients/${b}/opportunities/${id}/cancel`, { expectedStatus: a.status, expectedRevision: a.revision, idempotencyKey: uuid(), reason: why("Declined in OpenRecord") }]
    case "WordPress": return [`/api/businesses/${b}/wordpress/changes/${id}/reject`, {}]
    case "Webflow": return [`/api/businesses/${b}/webflow/changes/${id}/reject`, {}]
    case "GitHub": return [`/api/growth/clients/${b}/connected-executions/${id}/cancel`, { expectedRevision: a.revision, reason: why("Declined in the Inbox"), idempotencyKey: uuid() }]
    case "Account": return [`/api/businesses/${b}/account-actions/${id}/reject`, {}]
    case "Connect": return [`/api/businesses/${b}/connection-requests/${id}/decline`, { reason: reason ?? "" }]
    case "Draft":
    case "Acquisition":
    case "Check": return [`/api/businesses/${b}/agent/proposals/${id}/reject`, {}]
  }
}

/** What the person did, saved for the agent. */
export function feedbackCall(d: Decision, approved: boolean, reason: string | null): [string, unknown] {
  const title = d.feedbackTitle.slice(0, 300) || "Untitled"
  const r = reason?.trim()
  return [`/api/businesses/${enc(d.businessId)}/decision-feedback`, { kind: d.feedbackKind, itemId: d.id, verdict: approved ? "APPROVED" : "REJECTED", title, ...(r ? { reason: r.slice(0, 500) } : {}) }]
}

/** What the agent is asked to do once proposed work is approved. */
export function workRequest(d: Decision): string | null {
  if (d.act.kind !== "Growth") return null
  const change = d.sections.find((x) => x.label === "The change")?.text.trim()
  let r = `I approved "${d.title.trim()}". Do it now.`
  if (change) r += ` The change: ${change}`
  r += " Make the finished work in this turn with create_artifact: the actual page, copy or file, not a plan. If our site is connected, prepare the exact change for my approval. If it isn't, end with a handoff I can apply myself: where it goes and the exact text. Then say what to measure, and when to check it."
  return r
}

export function doneMessage(d: Decision, approved: boolean): string {
  const a = d.act.kind
  if (!approved) return a === "Connect" ? "Skipped. The agent will go on without it." : a === "Growth" ? "Declined." : "Rejected."
  switch (a) {
    case "Publication": return "Published the approved campaign page."
    case "Review": return "Recorded the campaign review."
    case "Strategy": return "This is now the strategy every campaign follows."
    case "WordPress": return "Published to WordPress."
    case "Webflow": return "Published to Webflow."
    case "GitHub": return "Approved. OpenRecord is opening the pull request."
    case "Account": return d.approve.includes("post") ? "Reply posted." : "Change made in Google Ads."
    case "Draft": return "Draft accepted."
    case "Acquisition":
    case "Check": return "Approved and queued."
    case "Growth": return "Approved. The agent is making it now."
    case "Connect": return "Connected. The agent is carrying on."
  }
}

const REFUSALS: Record<string, string> = {
  StaleBinding: "The campaign or artifact changed. Prepare the current revision before publishing.",
  TrackingNotTested: "Submit a prelaunch test inquiry before publishing.",
  ChecksBlocking: "The pre-launch checks found problems that must be fixed in a new version first.",
  ChecksMissing: "This page wasn't checked before launch. Ask the agent to prepare it again.",
  NotAWebsiteDeliverable: "Only a website deliverable can become a campaign page. Send or post this one yourself.",
  PublishingNotConfigured: "Campaign publishing needs a public server address and encrypted inquiry storage. Ask the workspace administrator to enable it.",
  ChangedSincePrepared: "This changed after it was prepared, so it wasn't overwritten. Ask the agent to prepare it again.",
  NotStoredAsApproved: "The change wasn't stored exactly as approved, so it isn't counted as done.",
  SeoNotWritable: "The site's SEO plugin didn't accept the new title or description through WordPress's API. Set it in WordPress, or allow API writes in the plugin.",
  WordPressCredentialRefused: "WordPress no longer accepts the connected application password. Reconnect it on the Channels page.",
  WordPressNotConnected: "No WordPress site is connected. Connect it on the Channels page.",
  ChangeNotPending: "This was already decided.",
  ActionNotPending: "This was already decided.",
  SiteUNAVAILABLE: "The WordPress site didn't answer. Try again in a moment.",
  SiteRATE_LIMITED: "The WordPress site is limiting requests. Try again in a few minutes.",
  SiteFORBIDDEN: "WordPress refused: the connected user can't make this change.",
  SiteNOT_FOUND: "That page or post no longer exists in WordPress.",
  AdsReauthorizationRequired: "The Google connection needs a new sign-in. Reconnect it on the Channels page.",
  ProviderUnavailable: "Google didn't answer. Inspect the account before making another change; the outcome may be unknown.",
  ProviderQuota: "Google is limiting requests. Try again in a few minutes.",
  AdAccountNotAccessible: "The connected Google sign-in can't change this account.",
  ProviderRejected: "Google refused this change.",
  CampaignNotFound: "That campaign no longer exists.",
}

export function refusal(body: unknown): string | null {
  const reason = s(body, "reason")
  return REFUSALS[reason] ?? null
}

/** What a waiting decision is, in the words the inbox and the overview share. */
export function decisionLabel(item: DecisionItem): { kind: string; title: string; summary: string } {
  const d = parseDecision(item)
  return d ? { kind: d.label, title: d.title, summary: d.summary } : { kind: "Decision", title: "A decision is waiting", summary: "" }
}
