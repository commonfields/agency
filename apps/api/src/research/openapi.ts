// Bounded OpenAPI 3 import from an operator-supplied document. No remote references or code.
import { Schema } from "effect"
import { normalizeDomain } from "./inputs.js"
import { obj,arr } from "./endpoints/defs-public.js"
import type { Provider,Request } from "./endpoints/types.js"

const Text = (max: number) => Schema.String.pipe(Schema.minLength(1),Schema.maxLength(max))
const ParameterName = Schema.String.pipe(Schema.pattern(/^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/))
const Header = Schema.String.pipe(Schema.pattern(/^[A-Za-z][A-Za-z0-9_-]{0,60}$/),Schema.filter(s => !/^(host|cookie|content-length|connection|transfer-encoding|proxy-authorization)$/i.test(s)))
export const CustomAuth = Schema.Union(Schema.Struct({ kind: Schema.Literal("none") }),Schema.Struct({ kind: Schema.Literal("bearer") }),Schema.Struct({ kind: Schema.Literal("basic") }),Schema.Struct({ kind: Schema.Literal("api_key_pair"),in: Schema.Literal("query"),names: Schema.Tuple(Header,Header) }),Schema.Struct({ kind: Schema.Literal("api_key"),in: Schema.Literal("query","header"),name: Header }))
export const ImportApi = Schema.Struct({ provider: Schema.String.pipe(Schema.pattern(/^custom_[a-z0-9_]{2,30}$/)),name: Text(100),authentication: CustomAuth,spec: Schema.Record({ key: Schema.String,value: Schema.Unknown }) })
const Method = Schema.Literal("GET","POST","PUT","PATCH","DELETE")
export const ImportedOperation = Schema.Struct({ id: Text(100),title: Text(160),path: Text(500),method: Method,parameters: Schema.Array(Schema.Record({ key: Schema.String,value: Schema.Unknown })),body: Schema.optional(Schema.Unknown) })
export const ImportedSpec = Schema.Struct({ origin: Text(500),authentication: CustomAuth,document: Schema.Record({ key: Schema.String,value: Schema.Unknown }),operations: Schema.Array(ImportedOperation).pipe(Schema.minItems(1),Schema.maxItems(300)) })
export type ImportedSpec = typeof ImportedSpec.Type
export type ImportedOperation = typeof ImportedOperation.Type

const resolve = (raw: unknown,document: Record<string,unknown>,seen: Set<string>) => {
  let value = obj(raw)
  while (typeof value["$ref"] === "string") {
    const ref = value["$ref"]
    if (!ref.startsWith("#/") || seen.has(ref) || seen.size > 12) throw new Error("UnsupportedReference")
    seen.add(ref)
    let target: unknown = document
    for (const part of ref.slice(2).split("/").map(s => s.replace(/~1/g,"/").replace(/~0/g,"~"))) {
      const r = obj(target)
      if (!Object.hasOwn(r,part) || ["__proto__","prototype","constructor"].includes(part)) throw new Error("InvalidReference")
      target = r[part]
    }
    value = obj(target)
  }
  return value
}

/** Only supported constraints are accepted. Unsupported schema semantics fail import rather than weakening validation. */
export const inputSchema = (raw: unknown,document: Record<string,unknown>,depth = 0,seen = new Set<string>()): Schema.Schema.AnyNoContext => {
  if (depth > 12) throw new Error("SchemaTooDeep")
  const s = resolve(raw,document,new Set(seen))
  if (["pattern","patternProperties","not","if","then","else","dependentSchemas","unevaluatedProperties","const","exclusiveMinimum","exclusiveMaximum","multipleOf","uniqueItems","minProperties","maxProperties","contains","prefixItems"].some(k => k in s)) throw new Error("UnsupportedSchemaConstraint")
  const enums = arr(s["enum"])
  if (enums.length) {
    if (enums.length > 100 || !enums.every(x => typeof x === "string" || typeof x === "number" || typeof x === "boolean" || x === null)) throw new Error("InvalidEnum")
    return Schema.Union(...enums.map(x => x === null ? Schema.Null : Schema.Literal(x)))
  }
  for (const key of ["anyOf","oneOf","allOf"]) if (Array.isArray(s[key])) {
    const variants = arr(s[key]); if (!variants.length || variants.length > 8) throw new Error("InvalidVariants")
    // oneOf's exclusive semantics cannot be represented by a union; reject it explicitly.
    if (key !== "anyOf") throw new Error("UnsupportedSchemaConstraint")
    return Schema.Union(...variants.map(x => inputSchema(x,document,depth+1,new Set(seen))))
  }
  if (s["nullable"] === true) return Schema.NullOr(inputSchema({ ...s,nullable: false },document,depth+1,new Set(seen)))
  switch (s["type"]) {
    case "string": {
      const min = typeof s["minLength"] === "number" ? s["minLength"] : 0,max = typeof s["maxLength"] === "number" ? Math.min(10000,s["maxLength"]) : 10000
      return Schema.String.pipe(Schema.minLength(min),Schema.maxLength(max))
    }
    case "integer": case "number": {
      let n: Schema.Schema.AnyNoContext = s["type"] === "integer" ? Schema.Int : Schema.Number.pipe(Schema.finite())
      if (typeof s["minimum"] === "number") n = n.pipe(Schema.greaterThanOrEqualTo(s["minimum"]))
      if (typeof s["maximum"] === "number") n = n.pipe(Schema.lessThanOrEqualTo(s["maximum"]))
      return n
    }
    case "boolean": return Schema.Boolean
    case "null": return Schema.Null
    case "array": return Schema.Array(inputSchema(s["items"],document,depth+1,new Set(seen))).pipe(Schema.maxItems(Math.min(1000,typeof s["maxItems"] === "number" ? s["maxItems"] : 1000)),Schema.minItems(typeof s["minItems"] === "number" ? s["minItems"] : 0))
    case "object": case undefined: {
      const properties = obj(s["properties"]),required = arr(s["required"])
      if (Object.keys(properties).length > 60) throw new Error("TooManyProperties")
      if (required.some(k => typeof k !== "string" || !Object.hasOwn(properties,k))) throw new Error("RequiredPropertyNotDeclared")
      if (!Object.keys(properties).length) {
        if (s["additionalProperties"] === false) return Schema.Struct({})
        if (s["additionalProperties"] && typeof s["additionalProperties"] === "object") return Schema.Record({ key: Text(100),value: inputSchema(s["additionalProperties"],document,depth+1,new Set(seen)) })
        if (s["type"] !== "object" && !Object.keys(s).length) return Schema.Unknown
        return Schema.Record({ key: Text(100),value: Schema.Unknown })
      }
      const fields = Object.fromEntries(Object.entries(properties).map(([key,value]) => {
        if (["__proto__","prototype","constructor"].includes(key)) throw new Error("InvalidProperty")
        const schema = inputSchema(value,document,depth+1,new Set(seen))
        return [key,required.includes(key) ? schema : Schema.optional(schema)]
      }))
      return Schema.Struct(fields)
    }
    default: throw new Error("UnsupportedSchemaType")
  }
}

export const operationInput = (operation: ImportedOperation,document: Record<string,unknown>) => {
  const fields: Record<string,Schema.Schema.AnyNoContext | ReturnType<typeof Schema.optional<Schema.Schema.AnyNoContext>>> = {}
  for (const raw of operation.parameters) {
    const p = resolve(raw,document,new Set()),name = Schema.decodeUnknownSync(ParameterName)(p["name"])
    if (p["in"] !== "path" && p["in"] !== "query") throw new Error("UnsupportedParameterLocation")
    const key = `${p["in"]}_${name}`,schema = inputSchema(p["schema"],document)
    fields[key] = p["required"] === true || p["in"] === "path" ? schema : Schema.optional(schema)
  }
  if (operation.body !== undefined) fields["body"] = inputSchema(operation.body,document)
  return Schema.Struct(fields)
}

export const importOpenApi = (input: typeof ImportApi.Type) => {
  if (JSON.stringify(input.spec).length > 1_000_000 || !String(input.spec["openapi"]).startsWith("3.")) throw new Error("OpenApi3Required")
  const server = obj(arr(input.spec["servers"])[0]),url = new URL(String(server["url"] ?? ""))
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.port || !normalizeDomain(url.hostname) || /\{|\}/.test(url.href)) throw new Error("PublicHttpsServerRequired")
  const operations: ImportedOperation[] = [],skipped: Array<{ path: string;method: string;reason: string }> = []
  for (const [path,item] of Object.entries(obj(input.spec["paths"]))) {
    if (!path.startsWith("/") || path.includes("..") || path.includes("\\") || path.startsWith("//") || path.length > 500 || /[%?#\u0000-\u001f]/.test(path)) throw new Error("InvalidOperationPath")
    const pathItem = obj(item)
    for (const [method,raw] of Object.entries(pathItem)) {
      const parsed = Schema.decodeUnknownOption(Method)(method.toUpperCase()); if (parsed._tag === "None") continue
      try {
        if (/\/(?:auth|tokens?|credentials?|passwords?|secrets?|api[_-]?keys?)(?:\/|$)/i.test(path)) throw new Error("CredentialOperationsNotAllowed")
        const operation = obj(raw)
        if (operation["servers"] || pathItem["servers"] || operation["callbacks"]) throw new Error("ServerOverrideNotAllowed")
        const id = String(operation["operationId"] ?? `${method}_${path}`).replace(/[^A-Za-z0-9_.-]/g,"_").slice(0,100)
        const requestBody = resolve(operation["requestBody"],input.spec,new Set()),content = obj(obj(requestBody["content"])["application/json"])
        if (Object.keys(requestBody).length && !content["schema"]) throw new Error("JsonBodyRequired")
        const parameters = [...arr(pathItem["parameters"]),...arr(operation["parameters"])].filter(raw => {
          const p = resolve(raw,input.spec,new Set()),name = String(p["name"]).toLowerCase(),auth = input.authentication
          if (["bearer","basic"].includes(auth.kind) && p["in"] === "header" && name === "authorization") return false
          if (auth.kind === "api_key" && p["in"] === auth.in && name === auth.name.toLowerCase()) return false
          if (auth.kind === "api_key_pair" && p["in"] === "query" && auth.names.some(n => n.toLowerCase() === name)) return false
          if (/^(password|secret|api[_-]?key|access[_-]?token|authorization|cookie|private[_-]?key)$/.test(name)) throw new Error("ConfigureAuthenticationInsteadOfSecretParameters")
          return true
        })
        const op = Schema.decodeUnknownSync(ImportedOperation)({ id,title: String(operation["summary"] ?? id).slice(0,160),path,method: parsed.value,parameters,...(content["schema"] ? { body: content["schema"] } : {}) })
        operationInput(op,input.spec)
        if (operations.some(o => o.id === id)) throw new Error("DuplicateOperationId")
        operations.push(op)
      } catch (e) { skipped.push({ path,method,reason: e instanceof Error ? e.message.slice(0,100) : "UnsupportedOperation" }) }
    }
  }
  return { imported: Schema.decodeUnknownSync(ImportedSpec)({ origin: url.href.replace(/\/$/,""),authentication: input.authentication,document: input.spec,operations }),skipped }
}

export const customProvider = (id: string,name: string,spec: ImportedSpec): Provider => ({ id,name,hosts: [new URL(spec.origin).hostname],auth: spec.authentication,paid: true,note: "Operator-imported direct API. Provider account fees and permissions apply; request and response contracts require operator review." })
export const operationRequest = (spec: ImportedSpec,operation: ImportedOperation,raw: unknown): Request => {
  if (JSON.stringify(raw).length > 50000) throw new Error("RequestTooLarge")
  const input = Schema.decodeUnknownSync(operationInput(operation,spec.document),{ onExcessProperty: "error" })(raw)
  let path = operation.path
  const query: Record<string,string> = {}
  for (const rawParam of operation.parameters) {
    const p = resolve(rawParam,spec.document,new Set()),name = String(p["name"]),value: unknown = input[`${p["in"]}_${name}`]
    if (value === undefined) continue
    if (p["in"] === "path" && (typeof value !== "string" && typeof value !== "number" || /^[.]{1,2}$|[\\/%?#\u0000-\u001f]/.test(String(value)))) throw new Error("InvalidPathParameter")
    if (p["in"] === "path") path = path.replaceAll(`{${name}}`,encodeURIComponent(String(value)))
    else query[name] = Array.isArray(value) ? value.join(",") : String(value)
  }
  if (/\{|\}/.test(path)) throw new Error("UnresolvedPath")
  return { method: operation.method,url: `${spec.origin}${path}`,query,...(input["body"] === undefined ? {} : { body: input["body"] }) }
}
