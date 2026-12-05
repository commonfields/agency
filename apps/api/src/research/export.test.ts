import { describe,expect,it } from "vitest"
import { csvCell,exportFindingsCsv } from "./export.js"
describe("research CSV export",() => {
  it("escapes quotes, newlines and spreadsheet formulas without changing numeric values",() => {
    expect(csvCell(' =HYPERLINK("https://bad.test")')).toBe('"\' =HYPERLINK(""https://bad.test"")"')
    expect(csvCell(-12)).toBe('"-12"')
    expect(csvCell("line 1\nline 2")).toBe('"line 1\nline 2"')
    expect(csvCell("@SUM(A1)")).toBe('"\'@SUM(A1)"')
  })
  it("exports deterministic columns and makes truncation explicit",() => {
    const result = exportFindingsCsv({ keywords: Array.from({ length: 1001 },(_,i) => ({ keyword: `item-${i}`,volume: i })) },"keywords")
    expect(result).toMatchObject({ rows: 1000,total: 1001,truncated: true })
    expect(result.content.startsWith('"keyword","volume"\r\n')).toBe(true)
    expect(() => exportFindingsCsv({ keywords: [{ huge: "x".repeat(2100000) }] },"keywords")).toThrow("ExportTooLarge")
    expect(() => exportFindingsCsv({ other: [] },"keywords")).toThrow()
  })
})
