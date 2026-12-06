import { it, expect } from "vitest";
import type { HttpTransport } from "@openrecord/representation";
import { withSession, toolsOf } from "./mcp-client.js";
it("negotiates the MCP protocol, sends a notification without id and follows catalog cursors", async () => {
  const seen: Array<{
    body: Record<string, unknown>;
    headers: Readonly<Record<string, string>>;
  }> = [];
  const http: HttpTransport = {
    lookup: async () => ["93.184.216.34"],
    fetch: async (_url, init) => {
      const body: Record<string, unknown> = JSON.parse(init.body ?? "{}");
      seen.push({ body, headers: init.headers });
      const result =
        body["method"] === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: { tools: {} } }
          : body["method"] === "tools/list"
            ? seen.filter((s) => s.body["method"] === "tools/list").length === 1
              ? { tools: [{ name: "read_one" }], nextCursor: "second" }
              : { tools: [{ name: "read_two" }] }
            : {};
      return {
        status: body["method"] === "notifications/initialized" ? 202 : 200,
        headers: {
          "content-type": "application/json",
          "mcp-session-id": "session",
        },
        body: new TextEncoder().encode(
          JSON.stringify({ jsonrpc: "2.0", id: body["id"], result }),
        ),
        peerIp: "93.184.216.34",
      };
    },
  };
  const response = await withSession(
    "https://mcp.atlassian.com/v2/mcp",
    "you@example.test:TEST-api-key-123",
    "tools/list",
    {},
    http,
    "BASIC",
  );
  expect(response).toMatchObject({
    ok: true,
    result: {
      tools: [{ name: "read_one" }, { name: "read_two" }],
      _openrecordTruncated: false,
    },
  });
  expect(seen[1]!.body).toEqual({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  expect(seen[2]!.headers["mcp-protocol-version"]).toBe("2025-06-18");
  expect(seen[0]!.headers["authorization"]).toBe(
    `Basic ${Buffer.from("you@example.test:TEST-api-key-123").toString("base64")}`,
  );
});
it("recognizes only the exact provider-enforced Linear read-only endpoint", () => {
  const result = {
    tools: [{ name: "read_issue", inputSchema: { type: "object" } }],
  };
  expect(
    toolsOf(result, "https://mcp.linear.app/mcp/readonly")[0]?.readOnly,
  ).toBe(true);
  expect(
    toolsOf(result, "https://mcp.linear.app.evil.test/mcp/readonly")[0]
      ?.readOnly,
  ).toBe(false);
  expect(toolsOf(result, "https://mcp.linear.app/mcp")[0]?.readOnly).toBe(
    false,
  );
});
it("ignores malformed descriptors and keeps unknown tool effects unavailable",()=>{
 expect(toolsOf({tools:[null,{}, {name:"bad",annotations:null},{name:"unknown",inputSchema:{type:"object"}},{name:"read",annotations:{readOnlyHint:true}}]})).toEqual([
  {name:"unknown",description:"",inputSchema:{type:"object"},readOnly:false},
  {name:"read",description:"",inputSchema:{type:"object"},readOnly:true}
 ])
})
