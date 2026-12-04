import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import { validJudge } from "./local-business.js"
import { LocalReadInput } from "./local-business-input.js"
import { LOCAL_PROVIDERS, LOCAL_SOURCES, localRequest } from "./local-business-sources.js"

describe("native local business research", () => {
  it("rejects actions, invalid geography, private URLs and oversized discovery jobs", () => {
    const parse = Schema.decodeUnknownEither(LocalReadInput)
    expect(parse({ operation: "search", parameters: { q: "plumbers in Sydney" } })._tag).toBe("Right")
    for (const input of [
      { operation: "publish", parameters: {} },
      { operation: "maps_rank", parameters: { lat: 91, lng: 0, keyword: "plumber", place_id: "place" } },
      { operation: "website", parameters: { url: "http://localhost/" } },
      { operation: "website", parameters: { url: "https://127.0.0.1/" } },
      { operation: "facebook", parameters: { url: "https://example.com/" } },
      { operation: "bulk_discovery", parameters: { query: "Plumber", country: "au", cities: [{ city: "Sydney", state: "New South Wales" }], total_limit: 51 } },
    ]) expect(parse(input)._tag).toBe("Left")
  })
  it("calls providers directly with documented parameter mappings", () => {
    expect(localRequest({ operation: "search", parameters: { q: "plumbers in Sydney", language: "en" } })).toMatchObject({ url: "https://google.serper.dev/maps", method: "POST", body: { q: "plumbers in Sydney", hl: "en" } })
    expect(localRequest({ operation: "reviews", parameters: { place_id: "place", sort: "newest", cursor: "next" } }).body).toEqual({ placeId: "place", sortBy: "newest", nextPageToken: "next" })
    expect(localRequest({ operation: "instagram", parameters: { username: "company" } }).query).toEqual({ handle: "company" })
    expect(localRequest({ operation: "google_ads", parameters: { advertiser_id: "advertiser" } }).query).toEqual({ advertiser_id: "advertiser", get_ad_details: "false" })
    expect(localRequest({ operation: "meta_ads", parameters: { company_domain: "example.com" } }).body).toMatchObject({ page: "example.com", active_status: "active", limit: 20 })
    expect(Object.keys(LOCAL_SOURCES)).toHaveLength(20)
    expect(LOCAL_PROVIDERS.every(p => p.hosts.every(h => !h.includes("treg")))).toBe(true)
  })
  it("bounds bulk expansion and sends the durable submission identity", () => {
    const request = localRequest({ operation: "bulk_discovery", parameters: { query: "Plumber", country: "au", cities: [{ city: "Sydney", state: "New South Wales" }], total_limit: 10 } }, "observation-1")
    expect(request).toMatchObject({ url: "https://mapsdata.ai/api/v1/jobs", headers: { "Idempotency-Key": "observation-1" }, body: { total_limit: 10, limit_basis: "rows", max_emails_per_company: 1, include_variants: false } })
  })
  it("validates discovery without creating a job and exposes provider preflight reads", () => {
    const parameters = { query: "Plumber", country: "au" as const, cities: [{ city: "Sydney", state: "New South Wales" }], total_limit: 10 }
    const request = localRequest({ operation: "bulk_validate", parameters }, "observation-1")
    expect(request.body).toMatchObject({ dry_run: true, total_limit: 10, limit_basis: "rows" })
    expect(request.headers).toBeUndefined()
    expect(localRequest({ operation: "category_validate", parameters: { name: "plumber", country: "au" } })).toMatchObject({ url: "https://mapsdata.ai/api/v1/categories/validate", method: "GET", query: { name: "plumber", country: "au" } })
    expect(localRequest({ operation: "usage", parameters: {} })).toMatchObject({ url: "https://mapsdata.ai/api/v1/usage", method: "GET" })
    expect(localRequest({ operation: "regions", parameters: { country: "ca" } })).toMatchObject({ query: { country: "ca" } })
    expect(Schema.decodeUnknownEither(LocalReadInput)({ operation: "bulk_validate", parameters: { ...parameters, country: "in" } })._tag).toBe("Left")
  })
  it("rejects judge decisions outside the requested labels and probability range", () => {
    const input = { operation: "judge" as const, parameters: { state: "Public evidence", questions: { fit: { type: "choice" as const, instructions: "Evaluate fit", criteria: { yes: "Fits", no: "Does not fit" } } } } }
    const response = { model: "typesafe/jev-1.13-20260917", answers: { fit: { choice: "yes", probabilities: { yes: 0.8, no: 0.2 } } } }
    expect(validJudge(response, input)).toBe(true)
    expect(validJudge({ ...response, answers: { fit: { choice: "unknown", probabilities: { yes: 0.8, no: 0.2 } } } }, input)).toBe(false)
    expect(validJudge({ ...response, model: "unverified-model" }, input)).toBe(false)
  })

})
