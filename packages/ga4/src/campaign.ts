// Visits and key events that arrived through one campaign's tagged links.
//
// A campaign's links carry utm_campaign=<tag> (see campaignTag in contracts),
// so GA4 attributes each session to that campaign name. This reads one
// runReport filtered to exactly that name, split by source and medium:
// sessions, and keyEvents (every key event the property counts, such as a
// signup or purchase). It is read-only, like every GA4 call here.
//
// What it shows is visits that came through the campaign's links and what
// those visitors did, not campaign-caused lift: people who would have come
// anyway are included, and visits without the tag are not.
import { parseJson, send, unexpected } from "./http.js"
import type { Ga4ApiConfig } from "./api.js"

export interface CampaignTrafficSource { readonly source: string; readonly medium: string; readonly sessions: number; readonly keyEvents: number }
export interface CampaignTraffic {
  readonly campaignTag: string
  readonly dateStart: string
  readonly dateEnd: string
  readonly sessions: number
  readonly keyEvents: number
  readonly sources: ReadonlyArray<CampaignTrafficSource>
  /** Google withheld small numbers to protect privacy; totals can be lower than reality. */
  readonly thresholded: boolean
}
export type CampaignTrafficParse = { readonly ok: true; readonly traffic: CampaignTraffic } | { readonly ok: false; readonly reason: "RESPONSE_SAMPLED" | "RESPONSE_DATA_LOSS" | "RESPONSE_UNEXPECTED" }

export const campaignTrafficBody = (campaignTag: string, dateStart: string, dateEnd: string) => ({
  dateRanges: [{ startDate: dateStart, endDate: dateEnd }],
  dimensions: [{ name: "sessionCampaignName" }, { name: "sessionSource" }, { name: "sessionMedium" }],
  metrics: [{ name: "sessions" }, { name: "keyEvents" }],
  dimensionFilter: { filter: { fieldName: "sessionCampaignName", stringFilter: { matchType: "EXACT", value: campaignTag, caseSensitive: false } } },
  limit: 100,
})

const COUNT = /^(0|[1-9][0-9]{0,9})$/
const header = (headers: unknown, name: string) => Array.isArray(headers) ? headers.findIndex(h => (h as { name?: unknown })?.name === name) : -1

/** Reads the answer against exactly what was asked; anything else is refused, never guessed. */
export const parseCampaignTraffic = (json: unknown, campaignTag: string, dateStart: string, dateEnd: string): CampaignTrafficParse => {
  const bad = (reason: "RESPONSE_SAMPLED" | "RESPONSE_DATA_LOSS" | "RESPONSE_UNEXPECTED"): CampaignTrafficParse => ({ ok: false, reason })
  if (!json || typeof json !== "object") return bad("RESPONSE_UNEXPECTED")
  const body = json as Record<string, unknown>
  const meta = (body["metadata"] && typeof body["metadata"] === "object" ? body["metadata"] : {}) as Record<string, unknown>
  if (Array.isArray(meta["samplingMetadatas"]) && meta["samplingMetadatas"].length > 0) return bad("RESPONSE_SAMPLED")
  if (meta["dataLossFromOtherRow"] === true) return bad("RESPONSE_DATA_LOSS")
  const at = { name: header(body["dimensionHeaders"], "sessionCampaignName"), source: header(body["dimensionHeaders"], "sessionSource"), medium: header(body["dimensionHeaders"], "sessionMedium"),
    sessions: header(body["metricHeaders"], "sessions"), keyEvents: header(body["metricHeaders"], "keyEvents") }
  const rows = Array.isArray(body["rows"]) ? body["rows"] as Array<Record<string, unknown>> : []
  if (rows.length > 0 && Object.values(at).some(i => i < 0)) return bad("RESPONSE_UNEXPECTED")
  const sources: CampaignTrafficSource[] = []
  for (const row of rows) {
    const dims = row["dimensionValues"], mets = row["metricValues"]
    if (!Array.isArray(dims) || !Array.isArray(mets)) return bad("RESPONSE_UNEXPECTED")
    const value = (list: unknown[], i: number) => String((list[i] as { value?: unknown })?.value ?? "")
    if (value(dims, at.name).toLowerCase() !== campaignTag.toLowerCase()) return bad("RESPONSE_UNEXPECTED")
    const sessions = value(mets, at.sessions), keyEvents = value(mets, at.keyEvents)
    // keyEvents may come back as a decimal string ("3.0"); only whole counts are accepted.
    const whole = (s: string) => COUNT.test(s) ? Number(s) : /^\d+\.0+$/.test(s) ? Number(s) : NaN
    if (!Number.isFinite(whole(sessions)) || !Number.isFinite(whole(keyEvents))) return bad("RESPONSE_UNEXPECTED")
    sources.push({ source: value(dims, at.source).slice(0, 100), medium: value(dims, at.medium).slice(0, 100), sessions: whole(sessions), keyEvents: whole(keyEvents) })
  }
  sources.sort((a, b) => b.sessions - a.sessions)
  return { ok: true, traffic: {
    campaignTag, dateStart, dateEnd, sources, thresholded: meta["subjectToThresholding"] === true,
    sessions: sources.reduce((n, s) => n + s.sessions, 0), keyEvents: sources.reduce((n, s) => n + s.keyEvents, 0),
  } }
}

/** One read for one campaign tag over one inclusive date range (YYYY-MM-DD). */
export const campaignTraffic = async (config: Ga4ApiConfig, token: string, property: string, campaignTag: string, dateStart: string, dateEnd: string): Promise<CampaignTrafficParse> => {
  if (!/^properties\/[0-9]{1,20}$/.test(property)) throw unexpected()
  const r = await send(config.fetch, `${config.endpoints.data}/${property}:runReport`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(campaignTrafficBody(campaignTag, dateStart, dateEnd)),
  })
  return parseCampaignTraffic(parseJson(r.text), campaignTag, dateStart, dateEnd)
}
