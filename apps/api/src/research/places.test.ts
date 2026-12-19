// The built-in business finder and website check, from hand-written map
// answers and pages. No real service is called.
import { describe, expect, it } from "vitest"
import { checkWebsite, kindTags, overpassQuery, parsePlaces, placeOf, readPage, searchPlaces } from "./places.js"
import type { ResearchNetService } from "./net.js"

const net = (pages: Record<string, string>, api: (url: string) => { status: number; body: string } = () => ({ status: 503, body: "" })): ResearchNetService => ({
  page: async url => pages[url] !== undefined
    ? { state: "OK", url, finalUrl: url, status: 200, body: pages[url]!, headers: {}, contentType: "text/html" }
    : { state: "UNREADABLE", url, finalUrl: url, status: 404, body: null, headers: {}, contentType: null },
  api: async url => ({ ...api(url), failure: null }),
  dns: async () => ({ mx: [], txt: [], ns: [], cname: [] }),
})

describe("finding businesses on the open map", () => {
  it("maps common kinds to map tags and falls back to the name", () => {
    expect(kindTags("Dentists")).toEqual([["amenity", "dentist"]])
    expect(kindTags("coffee shop")).toEqual([["amenity", "cafe"]])
    expect(kindTags("nightclubs")).toEqual([["amenity", "nightclub"]])
    expect(kindTags("escape rooms")).toBeNull()
    const q = overpassQuery({ category: "gym", where: { area: 3_607_888_990 }, limit: 50 })
    expect(q).toContain("area(id:3607888990)->.a;")
    expect(q).toContain('nwr["leisure"="fitness_centre"](area.a);')
    expect(q).toContain("out center tags 50;")
    expect(overpassQuery({ category: 'escape "rooms"', where: { around: { lat: 55.68, lon: 12.57, radius: 9000 } }, limit: 10 }))
      .toContain('nwr["name"~"escape \\"rooms\\"",i](around:9000,55.68,12.57);')
  })

  it("finds the city on the map: its boundary when it has one, else a radius around its point", () => {
    expect(placeOf([{ osm_type: "relation", osm_id: 113314, addresstype: "city", display_name: "Austin, Travis County, Texas" }])).toEqual({ area: 3_600_113_314, name: "Austin, Travis County" })
    expect(placeOf([{ osm_type: "node", osm_id: 1, addresstype: "city", lat: "55.68", lon: "12.57", display_name: "København, Region Hovedstaden" }]))
      .toEqual({ around: { lat: 55.68, lon: 12.57, radius: 9000 }, name: "København, Region Hovedstaden" })
    expect(placeOf([])).toBeNull()
  })

  it("reads name, address, phone, website, email and social accounts from a map listing", () => {
    const [p] = parsePlaces({ elements: [
      { type: "node", id: 1, lat: 30.2, lon: -97.7, tags: { name: "Bright Smile", amenity: "dentist", "addr:housenumber": "100", "addr:street": "Congress Ave", "addr:city": "Austin",
        phone: "+1 512 555 0101", website: "brightsmile.example", email: "hello@brightsmile.example", "contact:instagram": "brightsmile", opening_hours: "Mo-Fr 09:00-17:00" } },
      { type: "way", id: 2, tags: { amenity: "dentist" } },
    ] })
    expect(p).toMatchObject({ osmId: "node/1", name: "Bright Smile", kind: "dentist", address: "100 Congress Ave, Austin", city: "Austin", phone: "+1 512 555 0101",
      website: "https://brightsmile.example", email: "hello@brightsmile.example", socials: [{ network: "instagram", url: "https://www.instagram.com/brightsmile" }], openingHours: "Mo-Fr 09:00-17:00" })
    expect(parsePlaces({ elements: [{ type: "way", id: 2, tags: { amenity: "dentist" } }] })).toEqual([])
  })

  it("asks again when the map server is busy, and says so plainly when it stays busy or the city is unknown", async () => {
    const city = JSON.stringify([{ osm_type: "relation", osm_id: 113314, addresstype: "city", display_name: "Austin, Texas" }])
    let tries = 0
    const busyOnce = (url: string) => url.includes("nominatim") ? { status: 200, body: city }
      : ++tries === 1 ? { status: 504, body: "" } : { status: 200, body: JSON.stringify({ elements: [{ type: "node", id: 1, tags: { name: "Cafe", amenity: "cafe" } }] }) }
    expect(await searchPlaces(net({}, busyOnce), { category: "cafe", city: "Austin", country: "US" })).toMatchObject({ status: "OBSERVED", findings: { count: 1, area: "Austin, Texas", matchedBy: "map tags" } })
    expect(await searchPlaces(net({}, url => url.includes("nominatim") ? { status: 200, body: "[]" } : { status: 200, body: "{}" }), { category: "cafe", city: "Nowhere" })).toMatchObject({ status: "NO_DATA" })
  }, 20_000)
})

describe("checking a business's own website", () => {
  const home = `<html><body><a href="/team">Team</a><a href="https://www.instagram.com/brightsmile">Instagram</a>
    <script src="https://connect.facebook.net/en_US/fbevents.js"></script><p>Our menu</p><footer>© 2019 Bright Smile. <a href="mailto:hello@brightsmile.example">Email</a></footer></body></html>`
  const team = `<html><script type="application/ld+json">{"@type":"Dentist","founder":{"@type":"Person","name":"Maria Lopez","jobTitle":"Founder"}}</script>
    <a href="https://www.linkedin.com/in/johnkim">John Kim</a><p>maria@brightsmile.example</p></html>`

  it("reads emails, social accounts, booking, menu and the copyright year from a page", () => {
    const p = readPage(home, "https://brightsmile.example/")
    expect(p.emails).toEqual(["hello@brightsmile.example"])
    expect(p.socials).toEqual([{ network: "instagram", url: "https://www.instagram.com/brightsmile" }])
    expect(p).toMatchObject({ years: [2019], booking: false, menu: true, ordering: false })
  })

  it("adds flags, ad tags and the people the team page names, with their email when it matches", async () => {
    const check = await checkWebsite(net({ "https://brightsmile.example/": home, "https://brightsmile.example/team": team }), "https://brightsmile.example/", new Date("2026-12-04T00:00:00Z"))
    expect(check).toMatchObject({ reachable: true, https: true, copyrightYear: 2019, ads: ["Meta Pixel"] })
    expect(check.signals).toEqual(expect.arrayContaining(["OUTDATED_WEBSITE", "NO_ONLINE_BOOKING", "NO_ONLINE_ORDERING", "RUNS_ADS", "EMAIL_FOUND"]))
    expect(check.signals).not.toContain("NO_SOCIAL_LINKS")
    expect(check.people).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Maria Lopez", role: "Founder", email: "maria@brightsmile.example" }),
      expect.objectContaining({ name: "John Kim", linkedin: "https://www.linkedin.com/in/johnkim" }),
    ]))
  })

  it("keeps only the business's own emails, counts ticket links as booking, and does not call a site that turns readers away down", async () => {
    const page = `<html><a href="https://billetto.dk/e/party">Tickets</a><a href="mailto:booking@club.example">Book</a><footer>Made by <a href="mailto:hi@webagency.example">Web Agency</a>, contact owner@gmail.com</footer></html>`
    const check = await checkWebsite(net({ "https://club.example/": page }), "https://club.example/", new Date("2026-12-04T00:00:00Z"))
    expect(check.emails).toEqual(["booking@club.example", "owner@gmail.com"])
    expect(check.booking).toBe(true)
    const blocked: ResearchNetService = { ...net({}), page: async url => ({ state: "UNREADABLE", url, finalUrl: url, status: 403, body: null, headers: {}, contentType: null }) }
    expect(await checkWebsite(blocked, "https://shy.example/", new Date())).toMatchObject({ reachable: false, signals: [] })
  })

  it("flags a website that does not answer", async () => {
    expect(await checkWebsite(net({}), "https://gone.example/", new Date())).toMatchObject({ reachable: false, signals: ["WEBSITE_BROKEN"] })
  })
})
