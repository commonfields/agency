// Direct search-product measurements. These never substitute a model API for a consumer product.
import { Schema } from "effect"
import { Domain, normalizeDomain, normalizeUrl } from "../inputs.js"
import { MARKETS, taskResult } from "./defs-seo.js"
import { arr, obj, txt, num, ok, none } from "./defs-public.js"
import type { AnyEndpoint, Provider } from "./types.js"

const Market = Schema.String.pipe(Schema.filter(s => Object.hasOwn(MARKETS,s)))
const Query = Schema.String.pipe(Schema.minLength(2),Schema.maxLength(700))
const Day = Schema.String.pipe(Schema.pattern(/^\d{4}-\d{2}-\d{2}$/),Schema.filter(s => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0,10) === s))
const ProductInput = Schema.Struct({ domain: Domain, query: Query, market: Schema.optional(Market), sample: Schema.optional(Schema.Int.pipe(Schema.between(1,5))) })
const HistoryInput = Schema.Struct({ domain: Domain, keyword: Query, from: Day, to: Day, market: Schema.optional(Market) }).pipe(Schema.filter(i => i.from <= i.to))
const market = (s = "US") => { const m = MARKETS[s]!; return { location_code: m.location,language_code: m.language } }
const post = (path: string, body: unknown) => ({ method: "POST" as const,url: `https://api.dataforseo.com/v3${path}`,body: [body] })

export const SEARCH_PRODUCT_PROVIDERS: readonly Provider[] = [{ id: "serpapi",name: "SerpApi",hosts: ["serpapi.com"],auth: { kind: "api_key",in: "query",name: "api_key" },paid: true,
  connect: { how: "Add your SerpApi key for direct search-product measurements and explicit fallback reads. Each attempted search can consume credits.",url: "https://serpapi.com/manage-api-key",format: /^[A-Za-z0-9_-]{16,400}$/,example: "Your SerpApi key" },
  note: "A dated consumer-product sample collected by SerpApi. Search results vary by country, time and provider collection method. Credits and provider terms apply." }]

/** Traverse only published answer fields, with bounded depth and size. Ignore executable markup. */
export const searchProductContent = (raw: unknown) => {
  const pieces: string[] = [], links = new Set<string>()
  let visited = 0
  const walk = (v: unknown,depth: number) => {
    if (depth > 8 || ++visited > 2000) return
    if (Array.isArray(v)) { for (const child of v.slice(0,150)) walk(child,depth+1); return }
    if (!v || typeof v !== "object") return
    for (const [key,value] of Object.entries(v)) {
      if (["markdown","text","snippet","description","answer"].includes(key) && typeof value === "string") pieces.push(value.slice(0,16000))
      else if (["url","link"].includes(key) && typeof value === "string") { const u = normalizeUrl(value); if (u && links.size < 100) links.add(u) }
      else if (typeof value === "object") walk(value,depth+1)
    }
  }
  walk(raw,0)
  return { text: [...new Set(pieces)].join("\n\n").slice(0,16000),sources: [...links].map(url => ({ url })) }
}

const products = [
  { id: "ai.chatgpt_search",engine: "ChatGPT Search",path: "/ai_optimization/chat_gpt/llm_scraper/live/advanced",kind: "llm" },
  { id: "ai.gemini_search",engine: "Gemini",path: "/ai_optimization/gemini/llm_scraper/live/advanced",kind: "llm" },
  { id: "ai.google_ai_mode",engine: "Google AI Mode",path: "/serp/google/ai_mode/live/advanced",kind: "mode" },
  { id: "ai.google_overview",engine: "Google AI Overview",path: "/serp/google/organic/live/advanced",kind: "overview" },
] as const

export const SEARCH_PRODUCT_ENDPOINTS: readonly AnyEndpoint[] = [
  ...products.map(p => ({ id: p.id,provider: "seo_data",platform: "ai",title: `${p.engine} consumer search sample`,label: "SEEN" as const,input: ProductInput,cache: "none" as const,
    docs: `https://docs.dataforseo.com/v3${p.path}/`,
    description: `Collect one dated ${p.engine} answer and source links through DataForSEO, not a connected model subscription. Use a different sample number for explicit repeated measurements. Paid credits apply; unavailable or absent answers stay unknown.`,
    subject: (i: typeof ProductInput.Type) => normalizeDomain(i.domain)!,
    request: (i: typeof ProductInput.Type) => post(p.path,{ keyword: i.query,...market(i.market),...(p.id === "ai.chatgpt_search" ? { force_web_search: true } : {}),...(p.kind === "overview" ? { load_async_ai_overview: true,depth: 10 } : {}) }),
    parse: (j: unknown,i: typeof ProductInput.Type) => {
      const t = taskResult(j)
      if ("failed" in t) return t
      if (!t.result) return none("No consumer answer returned.")
      const source = p.kind === "overview" ? t.items.filter(x => obj(x)["type"] === "ai_overview") : t.result
      const content = searchProductContent(source)
      if (!content.text) return none("No answer text was returned for this query. This is not a zero visibility score.")
      const answeredAt = txt(t.result["datetime"],60)
      if (!answeredAt) return { failed: "MALFORMED" }
      return ok({ product: p.engine,answers: [{ engine: p.engine,model: txt(t.result["model"],100) ?? "consumer search",prompt: i.query,answeredAt,text: content.text,sources: content.sources }],sample: i.sample ?? 1 },{ note: "One dated consumer-product sample collected by DataForSEO. Results vary; repeat neutral queries and retain source/provider labels. This is not a model API answer or proof of acquisition." })
    } })),
  { id: "seo.keyword_history",provider: "seo_data",platform: "search",title: "Historical keyword ranking snapshots",label: "ESTIMATED",input: HistoryInput,docs: "https://docs.dataforseo.com/v3/dataforseo_labs/google/historical_serps/live/",
    description: "Read dated historical Google SERP snapshots for a selected keyword and domain, up to the provider's last 12 months. Missing snapshots and absence in sampled results do not establish an SEO investment start date.",
    subject: (i: typeof HistoryInput.Type) => normalizeDomain(i.domain)!,
    request: (i: typeof HistoryInput.Type) => post("/dataforseo_labs/google/historical_serps/live",{ keyword: i.keyword,date_from: i.from,date_to: i.to,...market(i.market) }),
    parse: (j: unknown,i: typeof HistoryInput.Type) => {
      const t = taskResult(j); if ("failed" in t) return t
      const domain = normalizeDomain(i.domain)!
      const snapshots = t.items.slice(0,366).map(x => { const row = obj(x)
        return { date: txt(row["datetime"],60),matches: arr(row["items"]).filter(y => { const host = normalizeDomain(txt(obj(y)["url"],2000) ?? ""); return host === domain || host?.endsWith(`.${domain}`) === true }).slice(0,20).map(y => { const r = obj(y); return { url: txt(r["url"],2000),position: num(r["rank_group"]),type: txt(r["type"],50),estimatedVisits: num(r["etv"]) } }) }
      }).filter(x => x.date)
      return snapshots.length ? ok({ keyword: i.keyword,snapshots },{ note: "Provider-collected historical SERPs. Dates show a ranking observation, never when a company began SEO work. No match means absent in this sample, not absent from Google." }) : none("No historical snapshots in this range.")
    } },
  { id: "ai.google_ai_mode_serpapi",provider: "serpapi",platform: "ai",title: "Google AI Mode through SerpApi",label: "SEEN",input: ProductInput,cache: "none",docs: "https://serpapi.com/google-ai-mode-api",
    description: "An independently collected Google AI Mode sample, available as an explicit paid fallback. Preserves the collector's identity and credits used; never treats failed collection as no mentions.",
    subject: (i: typeof ProductInput.Type) => normalizeDomain(i.domain)!,
    request: (i: typeof ProductInput.Type) => ({ method: "GET",url: "https://serpapi.com/search.json",query: { engine: "google_ai_mode",q: i.query,gl: (i.market ?? "US").toLowerCase(),hl: MARKETS[i.market ?? "US"]!.language } }),
    parse: (j: unknown,i: typeof ProductInput.Type) => {
      const root = obj(j), metadata = obj(root["search_metadata"])
      if (root["error"] || metadata["status"] !== "Success") return { failed: "PROVIDER_FAILED" }
      const content = searchProductContent({ text_blocks: root["text_blocks"],references: root["references"] })
      const at = txt(metadata["processed_at"],60) ?? txt(metadata["created_at"],60)
      if (!at) return { failed: "MALFORMED" }
      return content.text ? ok({ product: "Google AI Mode",answers: [{ engine: "Google AI Mode",model: "consumer search via SerpApi",prompt: i.query,answeredAt: at,...content }] },{ note: "SerpApi-collected consumer sample, with separate provider charges. Not interchangeable with another collector's results." }) : none("No AI Mode answer text returned.")
    } },
]
