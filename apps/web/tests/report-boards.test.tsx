import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { describe, expect, it, vi } from "vitest"
import { NeedsYouBoard, WorkBoard } from "@/components/report-boards"

const state = vi.hoisted(() => ({ error: new Error("offline") as Error | null }))
vi.mock("@/lib/use-api", () => ({ useApi: () => ({ data: null, loading: false, error: state.error, reload: vi.fn() }) }))

describe("Report load failures", () => {
  it("does not claim an empty queue when decisions could not load", () => {
    const html = renderToStaticMarkup(<MemoryRouter><NeedsYouBoard businessId="business" /></MemoryRouter>)
    expect(html).toContain("Decisions could not load")
    expect(html).not.toContain("Nothing is waiting on you")
  })
  it("keeps failed work reads visible", () => {
    const html = renderToStaticMarkup(<WorkBoard businessId="business" />)
    expect(html).toContain("Work status could not load")
    expect(html).toContain('role="alert"')
  })
})
