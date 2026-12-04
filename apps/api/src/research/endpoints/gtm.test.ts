import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import { GTM_ENDPOINTS, GTM_PROVIDERS } from "./defs-gtm.js"
import { prepare } from "./http.js"
import { CAPABILITIES, findCapabilities } from "../catalog.js"
import { githubReadArguments, GithubReadInput } from "../registered-cli.js"

const ep = (id: string) => GTM_ENDPOINTS.find(e => e.id === id)!
describe("direct GTM contracts", () => {
  it("implements each of the eight steps through direct, pinned provider hosts", () => {
    expect(GTM_ENDPOINTS).toHaveLength(9)
    expect(GTM_PROVIDERS.map(p => p.id)).toEqual(["apollo","hunter","harvest","aiark"])
    expect(GTM_PROVIDERS.flatMap(p => p.hosts).join(" ")).not.toContain("treg")
    for (const e of GTM_ENDPOINTS) expect(CAPABILITIES.some(c => c.id === e.id)).toBe(true)
    expect(findCapabilities("find work email").map(c => c.id)).toContain("gtm.work_email")
  })
  it("sends bounded Apollo queries and does not request personal emails, mobile reveals or outreach", () => {
    const accounts = ep("gtm.accounts").request({ keywords: "dentists", locations: ["Indonesia"], limit: 20 },new Date())
    expect(accounts.method).toBe("POST")
    const query = new URL(accounts.url)
    expect(query.origin+query.pathname).toBe("https://api.apollo.io/api/v1/mixed_companies/search")
    expect(query.searchParams.getAll("q_organization_keyword_tags[]")).toEqual(["dentists"])
    expect(query.searchParams.getAll("organization_locations[]")).toEqual(["Indonesia"])
    expect(query.searchParams.get("per_page")).toBe("20")
    const people = ep("gtm.decision_makers").request({ domain: "www.rival.com",titles: ["Founder","Owner"] },new Date())
    expect(new URL(people.url).searchParams.getAll("q_organization_domains_list[]")).toEqual(["rival.com"])
    expect(new URL(people.url).searchParams.getAll("person_titles[]")).toEqual(["Founder","Owner"])
    expect(JSON.stringify(people)).not.toMatch(/reveal|waterfall|webhook/)
    expect(Schema.decodeUnknownEither(ep("gtm.accounts").input)({ keywords: "dentists", limit: 1001 })._tag).toBe("Left")
  })
  it("resolves candidate IDs before contact enrichment without revealing personal emails or phones", () => {
    const req = ep("gtm.person").request({ personId: "507f1f77bcf86cd799439011" },new Date())
    expect(req).toMatchObject({ method: "POST",url: "https://api.apollo.io/api/v1/people/match",query: { reveal_personal_emails: false,reveal_phone_number: false,run_waterfall_email: false,run_waterfall_phone: false } })
    expect(ep("gtm.person").parse({ person: { name: "Jane Doe",linkedin_url: "https://www.linkedin.com/in/jane-doe" },match_confidence: "high" },{})).toMatchObject({ findings: { person: { name: "Jane Doe" },matchConfidence: "high" } })
    expect(ep("gtm.person").parse({ person: null },{})).toMatchObject({ status: "NO_DATA" })
  })
  it("uses official response envelopes and preserves pending or missing evidence", () => {
    expect(ep("gtm.hiring").parse({ organization_job_postings: [{ title: "Engineer" }] },{})).toMatchObject({ status: "OBSERVED", findings: { returned: 1 } })
    expect(ep("gtm.hiring").parse({ job_postings: [] },{})).toMatchObject({ failed: "MALFORMED" })
    expect(ep("gtm.work_email").parse({ data: { email: "buyer@rival.com", provenance: "inferred", verification: { status: "accept_all" } } },{})).toMatchObject({ findings: { email: "buyer@rival.com", provenance: "inferred", verification: { status: "accept_all" } } })
    expect(ep("gtm.verify_email").parse({ data: null },{})).toMatchObject({ failed: "VERIFICATION_PENDING" })
    expect(ep("gtm.verify_email").parse({ data: { email: "buyer@rival.com",status: "accept_all",accept_all: true } },{})).toMatchObject({ findings: { assessment: "accept_all",acceptAll: true } })
    expect(ep("gtm.phone").parse({ status: 200, error: null, data: null },{})).toMatchObject({ status: "NO_DATA" })
    expect(ep("gtm.phone").parse({ error: "failed" },{})).toMatchObject({ failed: "PROVIDER_FAILED" })
  })
  it("rejects masked names, private targets and non-LinkedIn profile addresses", () => {
    expect(Schema.decodeUnknownEither(ep("gtm.work_email").input)({ domain: "rival.com", firstName: "Jane",lastName: "D***" })._tag).toBe("Left")
    expect(Schema.decodeUnknownEither(ep("gtm.phone").input)({ linkedin: "http://127.0.0.1/" })._tag).toBe("Left")
    expect(Schema.decodeUnknownEither(ep("gtm.phone").input)({ domain: "localhost", name: "Jane Doe" })._tag).toBe("Left")
  })
  it("injects the exact provider auth server-side", () => {
    const hunter = GTM_PROVIDERS.find(p => p.id === "hunter")!
    const req = prepare(hunter,ep("gtm.work_email").request({ domain: "rival.com", firstName: "Jane",lastName: "Doe" },new Date()),{ secret: "TEST-HUNTER-TOKEN" },{})
    expect("url" in req && new URL(req.url).searchParams.get("api_key")).toBe("TEST-HUNTER-TOKEN")
    const phone = GTM_PROVIDERS.find(p => p.id === "aiark")!
    const p = prepare(phone,ep("gtm.phone").request({ domain: "rival.com",name: "Jane Doe" },new Date()),{ secret: "TEST-PHONE-TOKEN" },{})
    expect("headers" in p && p.headers["x-token"]).toBe("TEST-PHONE-TOKEN")
  })
  it("builds CLI argv as a fixed GET with no arbitrary flags, hosts or paths", () => {
    expect(githubReadArguments({ owner: "commonfields",repository: "openrecord",resource: "issues",limit: 4 })).toEqual(["api","--hostname","github.com","--method","GET","/repos/commonfields/openrecord/issues?per_page=4"])
    for (const owner of ["--hostname", "../private", "a;touch x", "$(whoami)"]) expect(Schema.decodeUnknownEither(GithubReadInput)({ owner,repository: "repo",resource: "issues" })._tag).toBe("Left")
  })
})
