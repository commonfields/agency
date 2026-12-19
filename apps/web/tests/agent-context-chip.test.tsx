import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { WorkspaceProvider } from "../app/lib/workspace"
import { TooltipProvider } from "@/components/ui/tooltip"
import { AgentContextChip, chatContext, type AgentChatContext } from "../app/components/agent-chat"

const context = (overrides: Partial<AgentChatContext> = {}): AgentChatContext => ({ kind: "business", name: "Northstar", ...overrides })

describe("composer context chip", () => {
  it("shows the chosen business or client name with the shared folder icon", () => {
    const markup = renderToStaticMarkup(<WorkspaceProvider><TooltipProvider><AgentContextChip context={context()} /></TooltipProvider></WorkspaceProvider>)
    expect(markup).toContain("Northstar")
    expect(markup).toContain("lucide-folder")
    const client = renderToStaticMarkup(<WorkspaceProvider><TooltipProvider><AgentContextChip context={context({ kind: "client", name: "Acme" })} /></TooltipProvider></WorkspaceProvider>)
    expect(client).toContain("Acme")
    expect(client).toContain("lucide-folder")
  })

  it("derives a business context from the conversation's business and none for general chats", () => {
    expect(chatContext(null, "Northstar")).toBeNull()
    expect(chatContext("b1", "Northstar")).toEqual({ kind: "business", name: "Northstar" })
  })
})
