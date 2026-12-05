import type { SeoAnalysis } from "./seo-playbook.js"
import { normalizeDomain,normalizeUrl } from "./inputs.js"
const esc = (s: string) => s.replace(/[&<>"']/g,c => ({ "&": "&amp;","<": "&lt;",">": "&gt;",'"': "&quot;","'": "&#39;" })[c]!)
const label = (s: string) => esc(s.length > 38 ? `${s.slice(0,35)}…` : s)

/** Offline SVGs have accessible labels, per-edge tooltips and source links; no third-party script or network. */
export const reportCharts = (a: SeoAnalysis) => {
  const pages = a.pages.slice(0,8).flatMap(p => p.url ? [p.url] : [])
  const keywords = a.keywords.filter(k => k.url && pages.includes(k.url)).slice(0,12)
  const height = Math.max(260,keywords.length*32+50,pages.length*48+50)
  const flow = keywords.map((k,i) => { const target = pages.indexOf(k.url!),y = 35+i*32,py = 40+target*48
    return `<path d="M 265 ${y} C 390 ${y},510 ${py},620 ${py}" fill="none" stroke="#86a99a" stroke-opacity=".5" stroke-width="${Math.max(1,Math.min(12,Math.log2(1+Math.max(0,k.estimatedVisits ?? 0))))}"><title>${esc(k.keyword ?? "Unknown")} → ${esc(k.url!)}; estimated visits ${k.estimatedVisits ?? "unknown"}</title></path><text x="8" y="${y+4}">${label(k.keyword ?? "Unknown")}</text>`
  }).join("")+pages.map((p,i) => `<a href="${esc(normalizeUrl(p)!)}" target="_blank" rel="noopener noreferrer"><rect x="615" y="${26+i*48}" width="7" height="28" fill="#35684f"/><text x="635" y="${44+i*48}">${label(new URL(p).pathname)}</text><title>${esc(p)}</title></a>`).join("")
  const sources = [...new Set(a.links.flatMap(l => l.sourceUrl ? [normalizeDomain(l.sourceUrl)] : []).filter((s): s is string => !!s))].slice(0,10)
  const targets = [...new Set(a.links.flatMap(l => l.targetUrl && normalizeUrl(l.targetUrl) ? [l.targetUrl] : []))].slice(0,10)
  const edges = a.links.slice(0,100).flatMap(l => {
    const s = l.sourceUrl ? sources.indexOf(normalizeDomain(l.sourceUrl) ?? "") : -1,t = l.targetUrl ? targets.indexOf(l.targetUrl) : -1
    return s < 0 || t < 0 ? [] : [`<path d="M 270 ${30+s*32} L 610 ${30+t*32}" stroke="#8d9aab" stroke-opacity=".25"><title>${esc(l.sourceUrl!)} → ${esc(l.targetUrl!)}; ${esc(l.anchor ?? "No anchor")}</title></path>`]
  }).join("")
  const nodes = sources.map((s,i) => `<text x="8" y="${34+i*32}">${label(s)}</text><circle cx="270" cy="${30+i*32}" r="4" fill="#35684f"/>`).join("")+targets.map((t,i) => `<a href="${esc(normalizeUrl(t)!)}" target="_blank" rel="noopener noreferrer"><circle cx="610" cy="${30+i*32}" r="4" fill="#35684f"/><text x="625" y="${34+i*32}">${label(new URL(t).pathname)}</text><title>${esc(t)}</title></a>`).join("")
  return `<h2>Keyword flow and backlink network</h2><p>Bounded samples. Line widths show log-scaled estimated keyword visits when available, not measured conversions. Hover a line for its evidence and follow a landing-page link.</p><details open><summary>Keywords → landing pages</summary>${keywords.length ? `<svg role="img" aria-label="Sampled keyword to landing page flow" viewBox="0 0 960 ${height}" style="width:100%;min-width:600px;font:12px system-ui">${flow}</svg>` : "No matching keyword/page evidence"}</details><details><summary>Referring domains → linked pages</summary>${sources.length ? `<svg role="img" aria-label="Sampled backlink network" viewBox="0 0 960 ${Math.max(200,Math.max(sources.length,targets.length)*32+30)}" style="width:100%;min-width:600px;font:12px system-ui">${edges}${nodes}</svg>` : "No backlink evidence"}</details>`
}
