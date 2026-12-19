import { describe,expect,it } from "vitest"
import { artifactDocument,markdownToHtml } from "./artifacts.js"

describe("report Markdown tables",()=>{
 it("renders the research report as semantic columns and cells",()=>{
  const html=markdownToHtml("# Research\n\n| Name | Finding | Source | Fit |\n|---|---|---|---|\n| LejDJ | **SEEN:** DJs for events | [Homepage](https://example.test) | **INFERRED:** potential partner |\n| Lejanlæg | Historical lead | Older source | Verify current activity |\n\n## Next step\nVerify the findings.")
  expect(html).toContain('<table>')
  expect(html).toContain('<thead><tr><th scope="col">Name</th>')
  expect(html).toContain('<td><strong>SEEN:</strong> DJs for events</td>')
  expect(html).toContain('<a href="https://example.test" rel="noreferrer noopener">Homepage</a>')
  expect(html.match(/<td>/g)).toHaveLength(8)
  expect(html).toContain('</table></div>')
  expect(html).toContain('<h2>Next step</h2>')
  expect(html).not.toContain('|---|')
 })
 it("supports alignment, optional edge pipes, empty and uneven rows",()=>{
  const html=markdownToHtml("Name | Views | Fit\n:--- | ---: | :---:\nA | 42\nB | | yes | extra")
  expect(html).toContain('style="text-align:right"')
  expect(html).toContain('style="text-align:center"')
  expect(html.match(/<td(?: style="[^"]*")?>/g)).toHaveLength(6)
  expect(html).not.toContain('extra')
 })
 it("keeps escaped pipes and inline code inside one cell",()=>{
  const html=markdownToHtml('| Name | Details |\n|---|---|\n| A \\| B | `x\\|y` |')
  expect(html).toContain('<td>A | B</td>')
  expect(html).toContain('<td><code>x|y</code></td>')
 })
 it("does not turn code fences, ordinary pipes or invalid separators into tables",()=>{
  for(const md of ['```\n| A | B |\n|---|---|\n```','~~~\n| A | B |\n|---|---|\n~~~','A | B\nthis is a sentence','| A | B |\n|---|','| A | B |\n|-|-|','# Heading | Text\n|---|---|','- Item | Text\n|---|---|'])expect(markdownToHtml(md)).not.toContain('<table>')
 })
 it("escapes malicious content in headers and cells without executing HTML",()=>{
  const html=markdownToHtml('| <script>bad()</script> | Link |\n|---|---|\n| <img src=x onerror=bad()> | [bad](javascript:bad()) |')
  expect(html).toContain('&lt;script&gt;')
  expect(html).not.toMatch(/<script|<img|href="javascript/i)
 })
 it("renders tables in the same preview document used by the desktop",()=>{
  const html=artifactDocument({format:"MARKDOWN",title:"Report",content:'| Name | Result |\n|---|---|\n| A | Seen |'})
  expect(html).toContain('<table>')
  expect(html).toContain('table-scroll')
  expect(html).toContain('overflow-x:auto')
 })
})
