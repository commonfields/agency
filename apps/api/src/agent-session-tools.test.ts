import { describe, it, expect } from "vitest"
import { Schema } from "effect"
import {
  SESSION_TOOL_DECLARATIONS,
  SESSION_TOOL_EFFECTS,
  READ_ONLY_SESSION_TOOLS,
  OrganizeSessionInput,
  ReadSessionInput,
} from "./agent-session-tools.js"
import { toolEffect, runsTogether } from "./agent-registry.js"

describe("session tool authority and wire contracts", () => {
  it("has explicit authority for every session tool and an object schema for providers", () => {
    const names = SESSION_TOOL_DECLARATIONS.map((tool) => tool.name)
    expect(new Set(names).size).toBe(names.length)
    expect(new Set(Object.keys(SESSION_TOOL_EFFECTS))).toEqual(new Set(names))
    for (const tool of SESSION_TOOL_DECLARATIONS) {
      expect(tool.parametersJsonSchema).toMatchObject({ type: "object" })
      expect(toolEffect(tool.name)).toBe(SESSION_TOOL_EFFECTS[tool.name])
      expect(READ_ONLY_SESSION_TOOLS.has(tool.name)).toBe(
        SESSION_TOOL_EFFECTS[tool.name] === "read",
      )
    }
    expect(runsTogether("organize_session")).toBe(false)
    expect(READ_ONLY_SESSION_TOOLS.has("organize_session")).toBe(false)
    expect(runsTogether("stop_scheduled_task")).toBe(false)
    expect(READ_ONLY_SESSION_TOOLS.has("stop_scheduled_task")).toBe(false)
    expect(READ_ONLY_SESSION_TOOLS.has("list_scheduled_tasks")).toBe(true)
  })
  it("requires a rename title and binds a history cursor to a revision", () => {
    const id = "00000000-0000-4000-8000-000000000001"
    const organize = Schema.decodeUnknownEither(OrganizeSessionInput, {
      onExcessProperty: "error",
    })
    expect(organize({ action: "rename", sessionId: id })._tag).toBe("Left")
    expect(
      organize({ action: "archive", sessionId: id, title: "ignored" })._tag,
    ).toBe("Left")
    expect(
      organize({ action: "rename", sessionId: id, title: "A title" })._tag,
    ).toBe("Right")
    expect(
      Schema.decodeUnknownEither(ReadSessionInput)({
        sessionId: id,
        page: { beforeMessage: 5 },
      })._tag,
    ).toBe("Left")
  })
})
