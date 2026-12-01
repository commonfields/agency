import { describe, expect, it } from "vitest"
import type { DiscoverySignals } from "@openrecord/contracts"
import { discoveredName, nameFromHost } from "./setup.js"

const signals = (siteName: string | null, organization: string | null) => ({ siteName, organization: organization === null ? null : { name: organization, telephone: null, email: null } }) as DiscoverySignals

describe("a new business's name", () => {
  it("reads as a name from its website address until the site is read", () => {
    expect(nameFromHost("ramp.com")).toBe("Ramp")
    expect(nameFromHost("www.acme-labs.co.uk")).toBe("Acme Labs")
    expect(nameFromHost("app.cueup.io")).toBe("Cueup")
    expect(nameFromHost("localhost")).toBe("Localhost")
  })

  it("takes the site's own name, never a slogan or page title", () => {
    expect(discoveredName(signals("Ramp", "Ramp Business Corporation"))).toBe("Ramp")
    expect(discoveredName(signals(null, "Ramp"))).toBe("Ramp")
    expect(discoveredName(signals("Ramp", null))).toBe("Ramp")
    expect(discoveredName(signals("Ramp | Corporate cards and spend management", null))).toBeNull()
    expect(discoveredName(signals("The finance automation platform built to save you time and money", null))).toBeNull()
  })
})
