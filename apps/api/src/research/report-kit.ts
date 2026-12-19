// Small, script-free building blocks for saved HTML research reports. Reports
// open inside the desktop artifact viewer and offline, so every interaction is
// plain HTML (links, <details>, native tooltips) and every chart is inline SVG.
import { Schema } from "effect"
import { normalizeUrl } from "./inputs.js"

export const esc = (v: unknown, empty = "Not checked") => (v === null || v === undefined || v === "" ? empty : String(v)).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)
export const link = (url: string | null | undefined, text?: string) => { const u = url ? normalizeUrl(url) : null; return u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(text ?? u)}</a>` : esc(text ?? null) }
export const num = (n: number | null | undefined, digits = 1) => n === null || n === undefined || !Number.isFinite(n) ? "Not checked" : n.toLocaleString("en-US", { maximumFractionDigits: digits })
export const money = (n: number | null | undefined) => n === null || n === undefined || !Number.isFinite(n) ? "Not estimated" : `$${Math.round(n).toLocaleString("en-US")}`
export const pct = (n: number | null | undefined) => n === null || n === undefined || !Number.isFinite(n) ? "Not checked" : `${n > 0 ? "+" : ""}${n.toFixed(1)}%`
export const table = (heads: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>, empty = "Not checked") =>
  `<div class="scroll"><table><thead><tr>${heads.map(h => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.map(r => `<tr>${r.map(x => `<td>${x}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${heads.length}">${esc(empty)}</td></tr>`}</tbody></table></div>`
export const pill = (label: "SEEN" | "INFERRED" | "ESTIMATED") => `<span class="pill ${label.toLowerCase()}">${label === "SEEN" ? "Seen" : label === "INFERRED" ? "Inferred" : "Estimate"}</span>`
export const thumb = (image: string | null, href: string | null, alt: string) => { const src = image ? normalizeUrl(image) : null
  return src ? `<a class="thumb" href="${esc(normalizeUrl(href ?? "") ?? src)}" target="_blank" rel="noopener noreferrer"><img src="${esc(src)}" alt="${esc(alt, "Post image")}" loading="lazy" referrerpolicy="no-referrer"></a>` : `<span class="thumb none">Image not read</span>` }
export const prompt = (text: string) => `<details class="prompt"><summary>Prompt to start this</summary><pre>${esc(text)}</pre></details>`

export const ReportBranding = Schema.Struct({ readerName: Schema.String.pipe(Schema.minLength(2), Schema.maxLength(100)), accent: Schema.String.pipe(Schema.pattern(/^#[0-9a-fA-F]{6}$/)) })
export const Label = Schema.Literal("SEEN", "INFERRED")
export const Evidence = Schema.Array(Schema.UUID).pipe(Schema.minItems(1), Schema.maxItems(12))

/** A light and dark page with a sticky section nav. */
export const page = (o: { title: string; eyebrow: string; heading: string; kpis: ReadonlyArray<readonly [string, string]>; nav: ReadonlyArray<readonly [string, string]>; body: string; branding?: typeof ReportBranding.Type | undefined }) => {
  const accent = o.branding?.accent ?? "#1f7a4d"
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(o.title)}</title><style>
:root{--bg:#f7f6f2;--card:#ffffff;--ink:#1d231f;--muted:#5d6760;--line:#e2e4de;--accent:${accent};--soft:#eef2ec;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#141614;--card:#1c1f1c;--ink:#e9ece8;--muted:#a2aaa3;--line:#2e332e;--soft:#232823}}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,sans-serif}main{max-width:1120px;margin:auto;padding:32px 16px}
h1{font-size:36px;letter-spacing:-1px;margin:4px 0 16px}h2{margin:36px 0 10px;font-size:22px}h3{margin:22px 0 8px;font-size:17px}p,.muted{color:var(--muted)}a{color:var(--accent)}
nav{display:flex;gap:8px;flex-wrap:wrap;position:sticky;top:0;background:var(--bg);padding:10px 0;z-index:2;overflow-x:auto}nav a{padding:8px 12px;background:var(--card);border:1px solid var(--line);border-radius:999px;color:inherit;text-decoration:none;white-space:nowrap}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:16px;margin:20px 0}.kpis div{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}.kpis strong{font-size:26px;display:block}
.scroll{overflow:auto}table{border-collapse:collapse;width:100%;background:var(--card);font-variant-numeric:tabular-nums}th,td{text-align:left;padding:10px;border-bottom:1px solid var(--line);vertical-align:top}td{max-width:420px;overflow-wrap:anywhere}th{font-size:12px;color:var(--muted)}
.pill{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--accent);white-space:nowrap}.pill.seen{background:var(--accent);color:#fff}.pill.inferred{border-style:dashed;color:var(--accent)}.pill.estimated{border-style:dotted;color:var(--muted);border-color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px;font-size:13px}.thumb img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px;display:block}.thumb.none{display:flex;align-items:center;justify-content:center;aspect-ratio:1;background:var(--soft);border-radius:8px;color:var(--muted);font-size:12px}
details{margin:8px 0}summary{cursor:pointer;font-weight:600}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--soft);padding:12px;border-radius:8px;font:13px ui-monospace,monospace}svg text{fill:var(--muted)}svg .ink{fill:var(--ink)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:16px}@media (max-width:700px){.two{grid-template-columns:1fr}h1{font-size:28px}}.foot{font-size:12px;color:var(--muted)}
</style><main>${o.branding ? `<p>Prepared for ${esc(o.branding.readerName)}</p>` : ""}<p>${esc(o.eyebrow)}</p><h1>${esc(o.heading)}</h1><div class="kpis">${o.kpis.map(([v, l]) => `<div><strong>${esc(v)}</strong>${esc(l)}</div>`).join("")}</div><nav>${o.nav.map(([id, l]) => `<a href="#${esc(id)}">${esc(l)}</a>`).join("")}</nav>${o.body}</main></html>`
}

/** A line over time with labelled pins; values may be missing. */
export const lineChart = (o: { label: string; points: ReadonlyArray<{ x: string; y: number | null }>; pins?: ReadonlyArray<{ x: string; text: string }>; yLabel: string; baseline?: number }) => {
  const W = 960, H = 280, L = 56, R = 16, T = 20, B = 40
  const ys = o.points.flatMap(p => p.y === null ? [] : [p.y]), max = Math.max(1, ...ys, o.baseline ?? 0)
  const x = (i: number) => L + (o.points.length < 2 ? 0 : i / (o.points.length - 1) * (W - L - R)), y = (v: number) => T + (1 - v / max) * (H - T - B)
  const path = o.points.map((p, i) => p.y === null ? null : `${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).reduce<string[]>((segs, pt, i, all) => { if (pt) segs.push(`${i > 0 && all[i - 1] ? "L" : "M"}${pt}`); return segs }, []).join(" ")
  const ticks = [0, max / 2, max].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="currentColor" stroke-opacity=".12"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(num(v, 0))}</text>`).join("")
  const every = Math.max(1, Math.ceil(o.points.length / 12))
  const xs = o.points.map((p, i) => i % every === 0 ? `<text x="${x(i)}" y="${H - 18}" text-anchor="middle">${esc(p.x)}</text>` : "").join("")
  const dots = o.points.map((p, i) => p.y === null ? "" : `<circle cx="${x(i)}" cy="${y(p.y)}" r="3" fill="var(--accent)"><title>${esc(p.x)}: ${esc(num(p.y, 1))} ${esc(o.yLabel)}</title></circle>`).join("")
  const pins = (o.pins ?? []).flatMap(pin => { const i = o.points.findIndex(p => p.x === pin.x); return i < 0 ? [] : [`<line x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${H - B}" stroke="var(--accent)" stroke-dasharray="3 3" stroke-opacity=".6"><title>${esc(pin.text)}</title></line><circle cx="${x(i)}" cy="${T + 4}" r="5" fill="var(--accent)"><title>${esc(pin.text)}</title></circle>`] }).join("")
  const base = o.baseline === undefined ? "" : `<line x1="${L}" x2="${W - R}" y1="${y(o.baseline)}" y2="${y(o.baseline)}" stroke="var(--accent)" stroke-opacity=".4"/><text x="${W - R}" y="${y(o.baseline) - 4}" text-anchor="end">usual level</text>`
  return `<div class="scroll"><svg role="img" aria-label="${esc(o.label)}" viewBox="0 0 ${W} ${H}" style="width:100%;min-width:560px;font:11px system-ui"><text x="${L}" y="12" class="ink">${esc(o.yLabel)}</text>${ticks}${base}<path d="${path}" fill="none" stroke="var(--accent)" stroke-width="2"/>${dots}${pins}${xs}</svg></div>`
}

/** Stacked columns per x with a tooltip per segment. */
export const stackedColumns = (o: { label: string; xs: ReadonlyArray<string>; series: ReadonlyArray<{ name: string; color: string; values: ReadonlyArray<number> }>; yLabel: string; marks?: ReadonlyArray<{ x: string; text: string }> }) => {
  const W = 960, H = 260, L = 56, R = 16, T = 22, B = 40
  const totals = o.xs.map((_, i) => o.series.reduce((s, x) => s + (x.values[i] ?? 0), 0)), max = Math.max(1, ...totals)
  const bw = (W - L - R) / Math.max(1, o.xs.length), y = (v: number) => (v / max) * (H - T - B)
  const cols = o.xs.map((label, i) => { let top = H - B
    const segs = o.series.map(s => { const v = s.values[i] ?? 0; if (!v) return ""; const h = y(v); top -= h
      return `<rect x="${L + i * bw + 2}" y="${top}" width="${Math.max(2, bw - 4)}" height="${h}" fill="${s.color}"><title>${esc(s.name)}, ${esc(label)}: ${esc(num(v, 0))}</title></rect>` }).join("")
    return `${segs}${totals[i] ? `<text x="${L + i * bw + bw / 2}" y="${top - 4}" text-anchor="middle" class="ink">${esc(num(totals[i]!, 0))}</text>` : ""}<text x="${L + i * bw + bw / 2}" y="${H - 20}" text-anchor="middle">${esc(label)}</text>` }).join("")
  const marks = (o.marks ?? []).flatMap(m => { const i = o.xs.indexOf(m.x); return i < 0 ? [] : [`<line x1="${L + i * bw}" x2="${L + i * bw}" y1="${T}" y2="${H - B}" stroke="var(--ink)" stroke-dasharray="4 3"/><text x="${L + i * bw + 4}" y="${T + 10}" class="ink">${esc(m.text)}</text>`] }).join("")
  const legend = o.series.map(s => `<span style="display:inline-flex;align-items:center;gap:6px;margin-right:14px"><i style="width:10px;height:10px;background:${s.color};display:inline-block;border-radius:2px"></i>${esc(s.name)}</span>`).join("")
  return `<p class="muted">${legend}</p><div class="scroll"><svg role="img" aria-label="${esc(o.label)}" viewBox="0 0 ${W} ${H}" style="width:100%;min-width:560px;font:11px system-ui"><text x="${L}" y="12" class="ink">${esc(o.yLabel)}</text><line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="currentColor" stroke-opacity=".2"/>${cols}${marks}</svg></div>`
}

/** Spearman rank correlation; null below n or for a constant series. */
export const spearman = (a: ReadonlyArray<number>, b: ReadonlyArray<number>, min = 5) => {
  if (a.length !== b.length || a.length < min) return null
  const rank = (xs: ReadonlyArray<number>) => { const sorted = xs.map((v, i) => [v, i] as const).sort((p, q) => p[0] - q[0]), r = new Array<number>(xs.length)
    for (let i = 0; i < sorted.length;) { let j = i; while (j + 1 < sorted.length && sorted[j + 1]![0] === sorted[i]![0]) j++; for (let k = i; k <= j; k++) r[sorted[k]![1]] = (i + j) / 2 + 1; i = j + 1 }
    return r }
  const ra = rank(a), rb = rank(b), mean = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / xs.length, ma = mean(ra), mb = mean(rb)
  const cov = ra.reduce((s, v, i) => s + (v - ma) * (rb[i]! - mb), 0), va = ra.reduce((s, v) => s + (v - ma) ** 2, 0), vb = rb.reduce((s, v) => s + (v - mb) ** 2, 0)
  return va === 0 || vb === 0 ? null : cov / Math.sqrt(va * vb)
}
