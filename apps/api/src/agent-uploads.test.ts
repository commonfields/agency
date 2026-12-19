import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import { chatCompletionRequest } from "@openrecord/contracts"
import { inlineMedia, pdfText, sniff } from "./agent-uploads.js"
import { geminiContents } from "./agent-model.js"
import { samplePdf } from "./test-pdf.js"

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

describe("uploaded files", () => {
  it("decides a file's type from its bytes, not its name", () => {
    expect(sniff(samplePdf("x"))).toBe("application/pdf")
    expect(sniff(PNG)).toBe("image/png")
    expect(sniff(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg")
    expect(sniff(new TextEncoder().encode("GIF89a...."))).toBe("image/gif")
    expect(sniff(new TextEncoder().encode("RIFF\u0000\u0000\u0000\u0000WEBPVP8 "))).toBe("image/webp")
    expect(sniff(new TextEncoder().encode("<html>%PDF-"))).toBeNull()
  })
  it("reads a PDF's text page by page, and says nothing for a file that is not one", async () => {
    const read = await Effect.runPromise(pdfText(samplePdf("Starter plan 49 per month")))
    expect(read.pages).toBe(1)
    expect(read.text).toContain("[Page 1]")
    expect(read.text).toContain("Starter plan 49 per month")
    expect(await Effect.runPromise(pdfText(new TextEncoder().encode("%PDF-1.4 broken")))).toEqual({ pages: null, text: null })
  })
  it("puts each file's bytes where its reference was, for a model called directly", () => {
    const contents = [{ role: "user" as const, parts: [{ text: "Read this" }, { media: { upload: "u1", mimeType: "application/pdf", name: "deck.pdf" } }, { media: { upload: "gone", mimeType: "image/png", name: "lost.png" } }] }]
    const out = inlineMedia(contents, new Map([["u1", { mimeType: "application/pdf" as const, data: "JVBERi0=" }]]))
    expect(out[0]!.parts).toEqual([{ text: "Read this" }, { inlineData: { mimeType: "application/pdf", data: "JVBERi0=", name: "deck.pdf" } }, { text: "[lost.png could not be loaded for this step]" }])
  })
  it("sends images and PDFs in each model's own format", () => {
    const contents = [{ role: "user" as const, parts: [{ text: "Compare" }, { inlineData: { mimeType: "image/png", data: "iVBORw==", name: "shot.png" } }, { inlineData: { mimeType: "application/pdf", data: "JVBERi0=", name: "deck.pdf" } }] }]
    expect((chatCompletionRequest({ system: "S", tools: [], contents }, "m") as { messages: unknown[] }).messages.at(-1)).toEqual({ role: "user", content: [
      { type: "text", text: "Compare" },
      { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw==" } },
      { type: "file", file: { filename: "deck.pdf", file_data: "data:application/pdf;base64,JVBERi0=" } },
    ] })
    // Gemini's inline data takes only the type and the bytes.
    expect(geminiContents(contents)[0]!.parts[2]).toEqual({ inlineData: { mimeType: "application/pdf", data: "JVBERi0=" } })
  })
})

describe("cache hit rate", () => {
  it("is the share of reported input read from cache, and unknown when no model reported it", async () => {
    const { hitRate } = await import("./usage.js")
    expect(hitRate("6600", "10000")).toBeCloseTo(0.66)
    expect(hitRate(null, "10000")).toBeNull()
    expect(hitRate("10", "0")).toBeNull()
    expect(hitRate("12", "10")).toBe(1)
  })
})
