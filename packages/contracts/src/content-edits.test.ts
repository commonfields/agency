import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import { ContentEdits, applyContentEdits } from "./content-edits.js"
import { executionEdit, executionKindMatchesPath, newPageMarker } from "./growth-execution.js"

describe("exact Markdown content edits", () => {
  it("applies disjoint edits against the original source, independently of order", () => {
    const edits = [{ find: "old offer", replace: "new offer" }, { find: "Before", replace: "After" }]
    expect(applyContentEdits("# Before\n\nAn old offer.\n", edits)).toBe("# After\n\nAn new offer.\n")
    expect(applyContentEdits("# Before\n\nAn old offer.\n", [...edits].reverse())).toBe("# After\n\nAn new offer.\n")
  })
  it("refuses missing, ambiguous, overlapping and no-op replacements", () => {
    expect(applyContentEdits("abc", [{ find: "missing", replace: "x" }])).toBeNull()
    expect(applyContentEdits("abc abc", [{ find: "abc", replace: "x" }])).toBeNull()
    expect(applyContentEdits("abc", [{ find: "ab", replace: "x" }, { find: "bc", replace: "y" }])).toBeNull()
    expect(applyContentEdits("abc", [{ find: "abc", replace: "abc" }])).toBeNull()
    expect(applyContentEdits("abc", [])).toBeNull()
    expect(applyContentEdits("abc", [{ find: "abc", replace: "new" }, { find: "new", replace: "later" }])).toBeNull()
  })
  it("allows deletion and preserves Unicode bytes without normalizing content", () => {
    expect(applyContentEdits("Café\nRemove this.\n", [{ find: "Remove this.\n", replace: "" }])).toBe("Café\n")
  })
  it("bounds request schemas and does not mix source formats or extra fields", () => {
    const decode = Schema.decodeUnknownEither(ContentEdits, { onExcessProperty: "error" })
    for (const bad of [[], [{ find: "", replace: "x" }], [{ find: "a", replace: "x", extra: true }], Array.from({ length: 21 }, () => ({ find: "a", replace: "b" }))]) expect(decode(bad)._tag).toBe("Left")
    expect(decode([{ find: "界".repeat(5000), replace: "界".repeat(5000) }])._tag).toBe("Left")
    expect(executionEdit("REPLACE_MARKDOWN", { title: "Wrong field" }, "https://site.test/")).toBeNull()
    expect(executionKindMatchesPath("REPLACE_MARKDOWN", "content/post.mdx")).toBe(true)
    expect(executionKindMatchesPath("REPLACE_MARKDOWN", "index.html")).toBe(false)
    expect(executionKindMatchesPath("SET_TITLE", "content/post.md")).toBe(false)
    expect(executionKindMatchesPath("REPLACE_MARKDOWN", ".github/notes.md")).toBe(false)
  })
})

describe("new pages", () => {
  it("accepts only whole page content, on HTML, Markdown or MDX paths", () => {
    expect(executionEdit("CREATE_PAGE", { content: "# Spring offer" }, "https://site.test/spring")).toEqual({ kind: "CREATE_PAGE", content: "# Spring offer\n" })
    expect(executionEdit("CREATE_PAGE", { content: "# A", title: "extra" }, "https://site.test/a")).toBeNull()
    expect(executionEdit("CREATE_PAGE", {}, "https://site.test/a")).toBeNull()
    expect(executionKindMatchesPath("CREATE_PAGE", "src/pages/spring.md")).toBe(true)
    expect(executionKindMatchesPath("CREATE_PAGE", "public/spring.html")).toBe(true)
    expect(executionKindMatchesPath("CREATE_PAGE", "src/pages/spring.astro")).toBe(false)
    expect(executionKindMatchesPath("CREATE_PAGE", ".github/workflows/x.md")).toBe(false)
  })
  it("finds the text a live new page must show, or none", () => {
    expect(newPageMarker("a.md", "---\ntitle: \"Spring offer\"\n---\n\n# Other\n")).toBe("Spring offer")
    expect(newPageMarker("a.mdx", "Intro\n\n# Book a spring visit\n")).toBe("Book a spring visit")
    expect(newPageMarker("a.html", "<html><head><title>Spring | Salon</title></head></html>")).toBe("Spring | Salon")
    expect(newPageMarker("a.md", "Just a paragraph.\n")).toBeNull()
  })
})

describe("campaign tracked links", () => {
  it("tags each email, post or ad with the campaign and its source", async () => {
    const { campaignTag, campaignTrackedUrl } = await import("./campaigns.js")
    const id = "3f2a1b9c-1111-4222-8333-444455556666"
    expect(campaignTag(id)).toBe("or-3f2a1b9c")
    expect(campaignTrackedUrl("https://salon.test/spring?ref=a", id, { title: "LinkedIn post", channel: "SOCIAL" }))
      .toBe("https://salon.test/spring?ref=a&utm_source=linkedin&utm_medium=social&utm_campaign=or-3f2a1b9c")
    expect(campaignTrackedUrl("https://salon.test/", id, { title: "Launch thread on X", channel: "SOCIAL" })).toContain("utm_source=x&")
    expect(campaignTrackedUrl("https://salon.test/", id, { title: "Customer email", channel: "EMAIL" })).toContain("utm_source=newsletter&utm_medium=email")
    expect(campaignTrackedUrl("not a url", id, { title: "Post", channel: "SOCIAL" })).toBeNull()
    expect(campaignTrackedUrl("javascript:alert(1)", id, { title: "Post", channel: "SOCIAL" })).toBeNull()
  })
})
