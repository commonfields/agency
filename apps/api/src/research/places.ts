// Built-in local-business research, with no data provider account:
//
//  - places.search: businesses of one kind in one city, worldwide, from
//    OpenStreetMap's open map data (read through its public query servers,
//    tried in turn): name, kind, address, phone, website, email, social
//    accounts and opening hours, as the map lists them.
//  - places.website_check: one business's own website, read with OpenRecord's
//    robots-respecting reader: whether it answers, HTTPS, how current it
//    looks, online booking, ordering, menu and checkout, the social accounts
//    and contact emails it publishes, advertising tags, and the people it
//    names (structured data and LinkedIn profile links on its own pages).
//
// Coverage is what volunteers mapped: a business missing from the map, or a
// field missing from its listing, is unknown, not absent. Ratings, review
// counts and map rankings are Google's and are not read here.
import { Effect, Schema } from "effect"
import { clean, hostOf, jsonLd, links, scriptSources, text as pageText, typesOf } from "./html.js"
import type { ResearchNetService } from "./net.js"
import { detectTechnologies } from "./signatures.js"
import { refuse, type AnyCapability, type Observed, type Refused } from "./types.js"

// ---------------------------------------------------------------- Kinds of business

/** Common kinds of business and their map tags. Anything else is matched by name. */
const KINDS: ReadonlyArray<readonly [RegExp, ReadonlyArray<readonly [string, string]>]> = [
  [/dentist|dental/, [["amenity", "dentist"]]],
  [/doctor|clinic|medical|physician/, [["amenity", "clinic"], ["amenity", "doctors"]]],
  [/pharmac|chemist|drugstore/, [["amenity", "pharmacy"]]],
  [/vet|veterinar|pet clinic/, [["amenity", "veterinary"]]],
  [/caf[eé]|coffee/, [["amenity", "cafe"]]],
  [/restaurant|diner|eatery|pizza|sushi|burger/, [["amenity", "restaurant"], ["amenity", "fast_food"]]],
  [/night ?club|club|disco/, [["amenity", "nightclub"]]],
  [/\bbars?\b|pub|brewery/, [["amenity", "bar"], ["amenity", "pub"]]],
  [/event venue|venue|banquet|wedding/, [["amenity", "events_venue"], ["amenity", "conference_centre"]]],
  [/bakery|bakeries/, [["shop", "bakery"]]],
  [/gym|fitness|crossfit/, [["leisure", "fitness_centre"]]],
  [/yoga|pilates/, [["leisure", "fitness_centre"], ["sport", "yoga"]]],
  [/hotel|motel|hostel|guest ?house/, [["tourism", "hotel"], ["tourism", "motel"], ["tourism", "hostel"], ["tourism", "guest_house"]]],
  [/salon|hairdress|barber/, [["shop", "hairdresser"]]],
  [/beauty|spa|nail/, [["shop", "beauty"], ["leisure", "spa"]]],
  [/car dealer|dealership|car sales/, [["shop", "car"]]],
  [/car repair|mechanic|auto repair|garage/, [["shop", "car_repair"]]],
  [/real estate|realtor|estate agent/, [["office", "estate_agent"]]],
  [/lawyer|law firm|attorney|solicitor/, [["office", "lawyer"]]],
  [/accountant|accounting|bookkeep/, [["office", "accountant"]]],
  [/insurance/, [["office", "insurance"]]],
  [/plumb/, [["craft", "plumber"]]],
  [/electrician/, [["craft", "electrician"]]],
  [/school|academy|tutor/, [["amenity", "school"], ["amenity", "language_school"], ["amenity", "music_school"]]],
  [/kindergarten|daycare|child ?care|nursery/, [["amenity", "kindergarten"], ["amenity", "childcare"]]],
  [/cowork/, [["amenity", "coworking_space"]]],
  [/florist|flower/, [["shop", "florist"]]],
  [/clothes|clothing|fashion|boutique/, [["shop", "clothes"], ["shop", "boutique"]]],
  [/jewel/, [["shop", "jewelry"]]],
  [/optician|optometr|eyewear/, [["shop", "optician"]]],
  [/supermarket|grocery/, [["shop", "supermarket"], ["shop", "convenience"]]],
  [/bookstore|book ?shop/, [["shop", "books"]]],
  [/furniture/, [["shop", "furniture"]]],
  [/hardware/, [["shop", "hardware"], ["shop", "doityourself"]]],
  [/pet shop|pet store/, [["shop", "pet"]]],
  [/bike|bicycle/, [["shop", "bicycle"]]],
  [/travel agen/, [["shop", "travel_agency"]]],
  [/laundr|dry clean/, [["shop", "laundry"], ["shop", "dry_cleaning"]]],
  [/photograph/, [["shop", "photo"], ["craft", "photographer"]]],
  [/tattoo/, [["shop", "tattoo"]]],
  [/startup|software|it company|agency/, [["office", "company"], ["office", "it"], ["office", "advertising_agency"]]],
]
export const kindTags = (category: string) => KINDS.find(([re]) => re.test(category.toLowerCase()))?.[1] ?? null

const q = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
/** Where to search: a city's own boundary on the map, or a radius around it when the map has it only as a point. */
export type Where = { readonly area: number } | { readonly around: { readonly lat: number; readonly lon: number; readonly radius: number } }
/** The map query: the kind's tags (or its name) inside the place. */
export const overpassQuery = (input: { category: string; where: Where; limit: number }) => {
  const scope = "area" in input.where ? `area(id:${input.where.area})->.a;` : ""
  const inside = "area" in input.where ? "(area.a)" : `(around:${input.where.around.radius},${input.where.around.lat},${input.where.around.lon})`
  const tags = kindTags(input.category)
  const body = tags ? tags.map(([k, v]) => `nwr["${k}"="${v}"]${inside};`).join("")
    : `nwr["name"~"${q(input.category.replace(/[.*+?^${}()|[\]]/g, ""))}",i]${inside};`
  return `[out:json][timeout:90];${scope}(${body});out center tags ${input.limit};`
}

const OVERPASS = "https://overpass-api.de/api/interpreter"
const NOMINATIM = "https://nominatim.openstreetmap.org/search"
export const OVERPASS_HOSTS = ["overpass-api.de", "nominatim.openstreetmap.org"]
const RADIUS: Readonly<Record<string, number>> = { city: 9000, town: 5000, municipality: 9000, village: 2500, suburb: 2500, borough: 4000, quarter: 1500, neighbourhood: 1200 }

/** The city on the map, from OpenStreetMap's own place search: its boundary, or a radius around its point. */
export const placeOf = (results: unknown): (Where & { readonly name: string }) | null => {
  const list = Array.isArray(results) ? results as Array<Record<string, unknown>> : []
  const hit = list.find(r => typeof r["addresstype"] === "string" && r["addresstype"] in RADIUS) ?? list[0]
  if (!hit) return null
  const name = typeof hit["display_name"] === "string" ? hit["display_name"].split(",").slice(0, 2).join(",").trim() : String(hit["name"] ?? "")
  const id = Number(hit["osm_id"])
  if (hit["osm_type"] === "relation" && Number.isInteger(id)) return { area: 3_600_000_000 + id, name }
  const lat = Number(hit["lat"]), lon = Number(hit["lon"])
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  return { around: { lat, lon, radius: RADIUS[String(hit["addresstype"])] ?? 6000 }, name }
}

const SOCIAL_TAGS: Readonly<Record<string, string>> = { "contact:instagram": "instagram", "contact:facebook": "facebook", "contact:tiktok": "tiktok", "contact:twitter": "x", "contact:linkedin": "linkedin", "contact:youtube": "youtube" }
const socialUrl = (network: string, v: string) => /^https?:\/\//i.test(v) ? v
  : network === "instagram" ? `https://www.instagram.com/${v.replace(/^@/, "")}` : network === "facebook" ? `https://www.facebook.com/${v}`
  : network === "tiktok" ? `https://www.tiktok.com/@${v.replace(/^@/, "")}` : network === "x" ? `https://x.com/${v.replace(/^@/, "")}` : v

export const parsePlaces = (body: unknown) => {
  const elements = Array.isArray((body as { elements?: unknown })?.elements) ? (body as { elements: Array<Record<string, unknown>> }).elements : []
  return elements.flatMap(e => {
    const t = (e["tags"] ?? {}) as Record<string, string>
    const name = clean(t["name"] ?? t["name:en"], 300)
    if (!name || typeof e["id"] !== "number" || typeof e["type"] !== "string") return []
    const center = (e["center"] ?? e) as { lat?: number; lon?: number }
    const street = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ")
    const address = clean(t["addr:full"] ?? [street, t["addr:suburb"], t["addr:city"], t["addr:postcode"]].filter(Boolean).join(", "), 300)
    const website = clean(t["website"] ?? t["contact:website"] ?? t["url"], 300)
    const socials = Object.entries(SOCIAL_TAGS).flatMap(([tag, network]) => t[tag] ? [{ network, url: clean(socialUrl(network, t[tag]), 300) }] : [])
    const kind = ["amenity", "shop", "leisure", "tourism", "office", "craft", "healthcare"].map(k => t[k]).find(Boolean) ?? null
    return [{
      osmId: `${e["type"]}/${e["id"]}`, name, kind: clean(kind?.replace(/_/g, " "), 60), address, city: clean(t["addr:city"], 120),
      phone: clean(t["phone"] ?? t["contact:phone"], 60), website: website && !/^https?:\/\//i.test(website) ? `https://${website}` : website,
      email: clean(t["email"] ?? t["contact:email"], 254), socials, openingHours: clean(t["opening_hours"], 200),
      booking: t["reservation"] ?? null, delivery: t["delivery"] ?? null, takeaway: t["takeaway"] ?? null,
      lat: typeof center.lat === "number" ? center.lat : null, lon: typeof center.lon === "number" ? center.lon : null,
      mapUrl: `https://www.openstreetmap.org/${e["type"]}/${e["id"]}`,
    }]
  })
}
export type Place = ReturnType<typeof parsePlaces>[number]

const SearchInput = Schema.Struct({
  category: Schema.String.pipe(Schema.minLength(2), Schema.maxLength(60)),
  city: Schema.String.pipe(Schema.minLength(2), Schema.maxLength(80)),
  country: Schema.optional(Schema.String.pipe(Schema.pattern(/^[A-Za-z]{2}$/))),
  limit: Schema.optional(Schema.Int.pipe(Schema.between(1, 1000))),
})
export const searchPlaces = async (net: ResearchNetService, input: typeof SearchInput.Type): Promise<Observed | Refused> => {
  const lookup = new URL(NOMINATIM)
  lookup.search = new URLSearchParams({ format: "jsonv2", limit: "5", q: input.city, ...(input.country ? { countrycodes: input.country.toLowerCase() } : {}) }).toString()
  const found = await net.api(lookup.href, "json", { timeoutMs: 20_000 })
  let where: ReturnType<typeof placeOf> = null
  try { where = found.status === 200 && found.body ? placeOf(JSON.parse(found.body)) : null } catch { where = null }
  if (!where) return found.status === 200 ? { status: "NO_DATA", findings: { count: 0, places: [] }, coverage: { note: `No place called ${input.city} on the map${input.country ? ` in ${input.country.toUpperCase()}` : ""}. Check the spelling or the country code.` } }
    : refuse("UNAVAILABLE", "The open map's place search did not answer. Try again in a minute.")
  const query = overpassQuery({ category: input.category, where, limit: input.limit ?? 300 })
  let body: unknown = null
  // The public server is shared and turns requests away when busy: three tries, a few seconds apart.
  for (let attempt = 0; attempt < 3 && body === null; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, (process.env["VITEST"] ? 1_000 : 12_000) * attempt))
    const r = await net.api(`${OVERPASS}?data=${encodeURIComponent(query)}`, "json", { timeoutMs: 100_000 })
    if (r.status === 200 && r.body) { try { body = JSON.parse(r.body) } catch { body = null } }
  }
  if (body === null) return refuse("UNAVAILABLE", "The open map server is busy. Try again in a minute; the businesses are unknown right now, not absent.")
  const served = "overpass-api.de"
  const places = parsePlaces(body)
  const area = where.name || `${input.city}${input.country ? `, ${input.country.toUpperCase()}` : ""}`
  return {
    status: places.length ? "OBSERVED" : "NO_DATA",
    citations: [{ kind: "web", id: "https://www.openstreetmap.org/copyright", text: "Map data © OpenStreetMap contributors (ODbL)" }],
    findings: { operation: "places_search", category: input.category, area, matchedBy: kindTags(input.category) ? "map tags" : "name", count: places.length, places,
      withWebsite: places.filter(p => p.website).length, withPhone: places.filter(p => p.phone).length, withEmail: places.filter(p => p.email).length },
    coverage: { source: served, note: "OpenStreetMap: what volunteers mapped, strong in Europe and big cities, thinner elsewhere. A business or field missing here is unknown, not absent. No ratings, reviews or map rankings. A city name shared by several places can match more than one; give the country code." },
  }
}

// ---------------------------------------------------------------- A business's own website

const BOOKING = /billetto\.|ticketmaster\.|eventbrite\.|dice\.fm|\bra\.co\/events|tix\.|tickets?\b|calendly\.com|acuityscheduling|booksy\.com|fresha\.com|vagaro\.com|mindbodyonline|squareup\.com\/appointments|setmore\.com|simplybook|zocdoc|opentable\.com|resy\.com|sevenrooms|tock\.com|book (an|your) appointment|book now|schedule (an|your) appointment|reserve a table|make a reservation/i
const ORDERING = /order online|order now|ubereats|doordash|grubhub|deliveroo|toasttab\.com|chownow|slice(life)?\.com|online ordering/i
const MENU = /\bmenu\b/i
const CHECKOUT = /add to cart|checkout|cdn\.shopify\.com|woocommerce|bigcommerce|squarespace-commerce|ecwid/i
const SOCIAL_HOSTS: ReadonlyArray<readonly [RegExp, string]> = [[/instagram\.com/, "instagram"], [/facebook\.com|fb\.com/, "facebook"], [/tiktok\.com/, "tiktok"], [/(twitter|x)\.com/, "x"], [/linkedin\.com\/company/, "linkedin"], [/youtube\.com/, "youtube"]]
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}/g
const FREE_MAIL = /^(gmail|googlemail|hotmail|outlook|live|yahoo|icloud|me|mac|aol|proton|protonmail|gmx|mail|yandex|zoho)\.[a-z.]{2,6}$/i
const ROLE_MAILBOX = /^(info|hello|contact|office|admin|support|sales|bookings?|reservations?|enquir(y|ies)|team|mail)@/i

export interface WebsiteCheck {
  readonly url: string; readonly reachable: boolean; readonly status: number | null; readonly https: boolean
  readonly copyrightYear: number | null; readonly booking: boolean; readonly ordering: boolean; readonly menu: boolean; readonly checkout: boolean
  readonly socials: ReadonlyArray<{ network: string; url: string }>; readonly emails: ReadonlyArray<string>
  readonly ads: ReadonlyArray<string>; readonly people: ReadonlyArray<{ name: string; role: string | null; email: string | null; linkedin: string | null; source: string }>
  readonly signals: ReadonlyArray<string>
}

/** What one page says, for the check. */
export const readPage = (html: string, url: string) => {
  const all = links(html, url)
  const body = pageText(html, 60_000)
  const years = [...body.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(\d{4})/gi)].map(m => Number(m[1])).filter(y => y > 1995 && y < 2100)
  const mailto = [...html.matchAll(/href\s*=\s*["']mailto:([^"'?\s>]+)/gi)].map(m => { try { return decodeURIComponent(m[1]!) } catch { return m[1]! } })
  const emails = [...new Set([...mailto, ...(body.match(EMAIL) ?? [])]
    .map(e => e.toLowerCase()).filter(e => !/\.(png|jpe?g|gif|webp|svg)$/.test(e) && !/example\.|sentry|wixpress|godaddy/.test(e)))].slice(0, 20)
  const socials = SOCIAL_HOSTS.flatMap(([re, network]) => { const l = all.find(x => re.test(x.href) && !/sharer|share\?|intent\//.test(x.href)); return l ? [{ network, url: l.href.slice(0, 300) }] : [] })
  const people = [
    ...jsonLd(html).flatMap(o => [o, ...(["founder", "employee", "member", "author"] as const).flatMap(k => [o[k]].flat())])
      .filter((o): o is Record<string, unknown> => !!o && typeof o === "object" && typesOf(o as Record<string, unknown>).includes("Person"))
      .flatMap(o => { const name = clean(o["name"], 120); return name ? [{ name, role: clean(o["jobTitle"], 120), email: clean(String(o["email"] ?? "").replace(/^mailto:/, ""), 254), linkedin: [o["sameAs"]].flat().map(String).find(s => /linkedin\.com\/in\//.test(s)) ?? null, source: url }] : [] }),
    ...all.filter(l => /linkedin\.com\/in\/[A-Za-z0-9_-]+/.test(l.href) && l.text && l.text.length < 80 && !/linkedin/i.test(l.text))
      .map(l => ({ name: l.text, role: null, email: null, linkedin: l.href.slice(0, 300), source: url })),
  ]
  const raw = html.slice(0, 2_000_000)
  return { all, body, years, emails, socials, people, booking: BOOKING.test(raw), ordering: ORDERING.test(raw), menu: MENU.test(body) || all.some(l => /menu/i.test(l.href)), checkout: CHECKOUT.test(raw) }
}

export const checkWebsite = async (net: ResearchNetService, url: string, now: Date): Promise<WebsiteCheck> => {
  const home = await net.page(url)
  const blank: WebsiteCheck = { url, reachable: false, status: home.status, https: url.startsWith("https://"), copyrightYear: null, booking: false, ordering: false, menu: false, checkout: false, socials: [], emails: [], ads: [], people: [], signals: [] }
  if (home.state === "BLOCKED_BY_ROBOTS") return { ...blank, reachable: true, signals: [] }
  // Down only when it does not answer, is gone, or fails on its own side; a site that turns automated readers away is unknown, not down.
  if (home.state !== "OK" || !home.body) {
    const down = home.state !== "NOT_PUBLIC" && (home.status === null || home.status === 404 || home.status === 410 || home.status >= 500)
    return { ...blank, signals: down ? ["WEBSITE_BROKEN"] : [] }
  }
  const first = readPage(home.body, home.finalUrl)
  // The team, about and contact pages, where a site names its people and addresses.
  const host = hostOf(home.finalUrl)
  const extra = [...new Set(first.all.filter(l => hostOf(l.href) === host && /\/(team|our-team|about|about-us|people|staff|contact|contact-us)\/?$/i.test(new URL(l.href).pathname)).map(l => l.href.split("#")[0]!))].slice(0, 3)
  const pages = [first, ...(await Promise.all(extra.map(async u => { const p = await net.page(u); return p.state === "OK" && p.body ? readPage(p.body, p.finalUrl) : null }))).filter(p => p !== null)]
  const ads = detectTechnologies(home.body, scriptSources(home.body, home.finalUrl), home.headers).filter(t => t.category === "Advertising").map(t => t.name)
  const year = Math.max(0, ...pages.flatMap(p => p.years)) || null
  // Only the business's own addresses: its domain, or a personal mailbox; not the web agency's credit in the footer.
  const site = (host ?? "").split(".").slice(-2).join(".")
  const emails = [...new Set(pages.flatMap(p => p.emails))].filter(e => { const d = e.split("@")[1] ?? ""; return d === site || d.endsWith(`.${site}`) || FREE_MAIL.test(d) }).slice(0, 20)
  const socials = [...new Map(pages.flatMap(p => p.socials).map(s => [s.network, s])).values()]
  const people = [...new Map(pages.flatMap(p => p.people).map(p => [p.name.toLowerCase(), p])).values()].slice(0, 30)
    .map(p => ({ ...p, email: p.email || emails.find(e => !ROLE_MAILBOX.test(e) && p.name.toLowerCase().split(/\s+/).some(part => part.length > 2 && e.startsWith(part))) || null }))
  const booking = pages.some(p => p.booking), ordering = pages.some(p => p.ordering), menu = pages.some(p => p.menu), checkout = pages.some(p => p.checkout)
  const https = home.finalUrl.startsWith("https://")
  const signals = [
    ...(!https ? ["NO_HTTPS"] : []),
    ...(year !== null && year <= now.getUTCFullYear() - 3 ? ["OUTDATED_WEBSITE"] : []),
    ...(!booking ? ["NO_ONLINE_BOOKING"] : []),
    ...(menu && !ordering ? ["NO_ONLINE_ORDERING"] : []),
    ...(socials.length === 0 ? ["NO_SOCIAL_LINKS"] : []),
    ...(ads.length ? ["RUNS_ADS"] : []),
    ...(emails.length ? ["EMAIL_FOUND"] : []),
  ]
  return { url: home.finalUrl, reachable: true, status: home.status, https, copyrightYear: year, booking, ordering, menu, checkout, socials, emails, ads, people, signals }
}

const CheckInput = Schema.Struct({ url: Schema.String.pipe(Schema.minLength(4), Schema.maxLength(300)) })
const siteUrl = (raw: string) => { try { const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); return ["http:", "https:"].includes(u.protocol) ? u.href : null } catch { return null } }

export const PLACES_CAPABILITIES: ReadonlyArray<AnyCapability> = [
  { id: "places.search", platform: "local_business", title: "Find local businesses in a city (built in, worldwide)", source: "PUBLIC_API", label: "SEEN", cache: "day",
    description: "Businesses of one kind (category, for example dentist, cafe, gym, hotel, salon, real estate) in one city anywhere, from OpenStreetMap's open map data, with no provider account: name, kind, address, phone, website, email, social accounts, opening hours. Give the two-letter country code when the city name is common. Import the result into a prospect list with import_prospects, then check_prospect_websites. No ratings, reviews or map rankings.",
    input: SearchInput, subject: (i: typeof SearchInput.Type) => `${i.category} in ${i.city}${i.country ? `, ${i.country.toUpperCase()}` : ""}`.toLowerCase(),
    run: (ctx, i: typeof SearchInput.Type) => Effect.tryPromise(() => searchPlaces(ctx.net, i)) },
  { id: "places.website_check", platform: "local_business", title: "Check a business's own website (built in)", source: "PUBLIC_WEB", label: "SEEN", cache: "day",
    description: "One business's website, read directly: whether it answers, HTTPS, the latest copyright year, online booking, ordering, menu and checkout, the social accounts and contact emails it publishes, advertising tags (Google Ads, Meta Pixel and others, a sign it runs ads), and the people it names with their roles and LinkedIn profiles. Flags such as OUTDATED_WEBSITE, NO_ONLINE_BOOKING, NO_SOCIAL_LINKS and RUNS_ADS are OpenRecord's reading of the site.",
    input: CheckInput, subject: (i: typeof CheckInput.Type) => hostOf(siteUrl(i.url) ?? i.url) ?? i.url,
    run: (ctx, i: typeof CheckInput.Type) => Effect.tryPromise(async (): Promise<Observed | Refused> => {
      const url = siteUrl(i.url)
      if (!url) return refuse("INVALID", "Give the website's address.")
      const check = await checkWebsite(ctx.net, url, ctx.now)
      return { status: "OBSERVED", citations: [{ kind: "web", id: check.url, text: hostOf(check.url) ?? check.url }], findings: { label: "SEEN", ...check },
        coverage: { read: "the home page and up to three team, about or contact pages, where robots.txt allows", note: "A feature not found on these pages may be elsewhere on the site. Emails are only those the site publishes; none is verified as deliverable or as permission to contact." } }
    }) },
]
