import { describe, expect, it } from "vitest"
import {
  ChartLineIcon,
  CircleDotIcon,
  FileTextIcon,
  GlobeIcon,
  RadarIcon,
  TelescopeIcon,
  UsersIcon,
} from "lucide-react"
import { toolIcon } from "../app/lib/agent-tool-icon"

describe("toolIcon", () => {
  it("maps known tools before the generic default", () => {
    expect(toolIcon("find_research_capabilities")).toBe(RadarIcon)
    expect(toolIcon("research_company")).toBe(TelescopeIcon)
    expect(toolIcon("open_investigation")).toBe(TelescopeIcon)
    expect(toolIcon("read_business_truth")).toBe(FileTextIcon)
    expect(toolIcon("read_competitors")).toBe(ChartLineIcon)
    expect(toolIcon("delegate_task")).toBe(UsersIcon)
  })

  it("falls back to the summary when the tool name is empty", () => {
    expect(toolIcon("", "Helper 'Review competitor comparison' finished")).toBe(UsersIcon)
    expect(toolIcon("", "8 approved facts read")).toBe(FileTextIcon)
    expect(toolIcon("", "Read cueup.io landing page")).toBe(GlobeIcon)
  })

  it("uses a minimal dot for unknown steps", () => {
    expect(toolIcon("totally_unknown_tool_xyz")).toBe(CircleDotIcon)
  })
})