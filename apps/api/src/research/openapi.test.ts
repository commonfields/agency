import { describe,expect,it } from "vitest"
import { importOpenApi,operationRequest } from "./openapi.js"
const base = { provider: "custom_example",name: "Example",authentication: { kind: "bearer" as const },spec: { openapi: "3.0.3",servers: [{ url: "https://api.example.com/v1" }],paths: {
  "/items/{id}": { get: { operationId: "getItem",parameters: [{ name: "id",in: "path",required: true,schema: { type: "string" } }] } },
  "/items": { post: { operationId: "createItem",requestBody: { content: { "application/json": { schema: { type: "object",properties: { title: { type: "string",minLength: 2 },quantity: { type: "integer",minimum: 1 } },required: ["title","quantity"] } } } } } },
} } }
describe("operator OpenAPI import",() => {
  it("imports real read/write contracts, validates arguments and builds a pinned request",() => {
    const { imported,skipped } = importOpenApi(base)
    expect(skipped).toEqual([])
    expect(imported.operations).toHaveLength(2)
    expect(operationRequest(imported,imported.operations[0]!,{ path_id: "hello world" })).toEqual({ method: "GET",url: "https://api.example.com/v1/items/hello%20world",query: {} })
    expect(operationRequest(imported,imported.operations[1]!,{ body: { title: "New item",quantity: 2 } })).toMatchObject({ method: "POST",body: { title: "New item",quantity: 2 } })
    expect(() => operationRequest(imported,imported.operations[1]!,{ body: { title: "New item",quantity: 0 } })).toThrow()
    expect(() => operationRequest(imported,imported.operations[0]!,{ path_id: "../admin" })).toThrow("InvalidPathParameter")
    expect(() => operationRequest(imported,imported.operations[0]!,{ path_id: ".." })).toThrow("InvalidPathParameter")
    expect(() => operationRequest(imported,imported.operations[0]!,{ path_id: "id",extra: true })).toThrow()
  })
  it("refuses private servers, remote references and operation server overrides",() => {
    for (const url of ["http://api.example.com","https://127.0.0.1","https://user:password@api.example.com","https://api.example.com:444"]) expect(() => importOpenApi({ ...base,spec: { ...base.spec,servers: [{ url }] } })).toThrow()
    const result = importOpenApi({ ...base,spec: { ...base.spec,paths: { ...base.spec.paths,"/other": { get: { servers: [{ url: "https://evil.test" }] } },"/ref": { post: { requestBody: { $ref: "https://evil.test/schema.json" } } } } } })
    expect(result.skipped).toHaveLength(2)
    expect(result.imported.operations).toHaveLength(2)
  })
  it("reports unsupported schema constraints rather than silently accepting them",() => {
    const result = importOpenApi({ ...base,spec: { ...base.spec,paths: { ...base.spec.paths,"/regex": { get: { parameters: [{ name: "q",in: "query",schema: { type: "string",pattern: "(a+)+$" } }] } } } } })
    expect(result.skipped).toMatchObject([{ path: "/regex",reason: "UnsupportedSchemaConstraint" }])
  })
})
