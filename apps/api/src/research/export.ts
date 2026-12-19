import { Schema } from "effect"

export const ExportSection = Schema.Literal("keywords","pages","links","answers","months","snapshots","results","series","classifications")
export type ExportSection = typeof ExportSection.Type
const scalar = (value: unknown) => typeof value === "string" ? value : value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value)
/** Formula neutralization applies to strings and headers, while real numeric cells remain numeric. */
export const csvCell = (value: unknown) => {
  let text = scalar(value)
  if (typeof value !== "number" && /^[\s\u0000-\u001f]*[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g,'""')}"`
}
export const exportFindingsCsv = (findings: unknown,section: ExportSection) => {
  const root = Schema.decodeUnknownSync(Schema.Record({ key: Schema.String,value: Schema.Unknown }))(findings)
  const all = Schema.decodeUnknownSync(Schema.Array(Schema.Record({ key: Schema.String,value: Schema.Unknown })))(root[section])
  const rows = all.slice(0,1000),columns = [...new Set(rows.flatMap(row => Object.keys(row)))].sort()
  if (columns.length > 60) throw new Error("ExportTooLarge")
  const content = [columns.map(csvCell).join(","),...rows.map(row => columns.map(k => csvCell(row[k])).join(","))].join("\r\n")+"\r\n"
  if (Buffer.byteLength(content) > 2_000_000) throw new Error("ExportTooLarge")
  return { content,rows: rows.length,total: all.length,truncated: rows.length < all.length }
}
