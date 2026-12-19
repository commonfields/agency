import { isIP } from "node:net"
import { isForbiddenIp } from "@openrecord/representation"
import { Schema } from "effect"

const Text = Schema.String.pipe(Schema.minLength(1), Schema.maxLength(500))
const Limit = Schema.Int.pipe(Schema.between(1, 100))
const Url = Schema.String.pipe(Schema.maxLength(2000), Schema.filter(raw => {
  try { const u = new URL(raw); return u.protocol === "https:" && !u.username && !u.password && u.hostname.includes(".") && !/\.(?:local|localhost|internal)$/.test(u.hostname) && !(isIP(u.hostname.replace(/^\[|\]$/g, "")) && isForbiddenIp(u.hostname.replace(/^\[|\]$/g, ""))) } catch { return false }
}))
const step = <Name extends string, Fields extends Schema.Struct.Fields>(operation: Name, parameters: Fields) =>
  Schema.Struct({ operation: Schema.Literal(operation), parameters: Schema.Struct(parameters) })

const Country = Schema.Literal("us", "ca", "uk", "au")
const Category = Schema.String.pipe(Schema.minLength(1), Schema.maxLength(120))
const Discovery = {
  query: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(300)), country: Country,
  cities: Schema.Array(Schema.Struct({ city: Text, state: Text })).pipe(Schema.minItems(1), Schema.maxItems(5)),
  total_limit: Schema.Int.pipe(Schema.between(1, 50)),
}

export const LocalReadInput = Schema.Union(
  step("search", { q: Text, language: Schema.optional(Text) }),
  step("reviews", { place_id: Text, sort: Schema.optional(Schema.Literal("newest")), cursor: Schema.optional(Text) }),
  step("facebook", { url: Url.pipe(Schema.filter(raw => /(^|\.)facebook\.com$/.test(new URL(raw).hostname))) }),
  step("instagram", { username: Text }),
  step("youtube", { channel_id: Text }),
  step("meta_ads", { company_name: Schema.optional(Text), company_domain: Schema.optional(Text), page_id: Schema.optional(Text) }),
  step("google_ads", { advertiser_id: Text, cursor: Schema.optional(Text) }),
  step("google_advertisers", { query: Text, region: Schema.optional(Text) }),
  step("website", { url: Url }),
  step("web_search", { q: Text, limit: Schema.optional(Limit) }),
  step("maps_rank", {
    lat: Schema.Number.pipe(Schema.finite(), Schema.between(-90, 90)),
    lng: Schema.Number.pipe(Schema.finite(), Schema.between(-180, 180)), keyword: Text, place_id: Text,
    zoom: Schema.optional(Schema.Int.pipe(Schema.between(0, 18))),
  }),
  step("category_search", { q: Category, country: Schema.optional(Country), limit: Schema.optional(Limit) }),
  step("category_validate", { name: Category, country: Schema.optional(Country) }),
  step("regions", { country: Country }),
  step("usage", {}),
  step("bulk_validate", Discovery),
  step("bulk_discovery", Discovery),
  step("judge", {
    state: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(10_000)),
    questions: Schema.Record({ key: Schema.String.pipe(Schema.maxLength(80)), value: Schema.Struct({
      type: Schema.Literal("choice"),
      instructions: Text,
      criteria: Schema.Record({ key: Schema.String.pipe(Schema.maxLength(80)), value: Text }).pipe(Schema.filter(v => Object.keys(v).length >= 2 && Object.keys(v).length <= 10)),
    }) }).pipe(Schema.filter(v => Object.keys(v).length >= 1 && Object.keys(v).length <= 8 && JSON.stringify(v).length <= 2000)),
  }),
)
export const LocalJobInput = Schema.Union(step("job_status", { observationId: Schema.UUID }), step("job_results", { observationId: Schema.UUID }))
