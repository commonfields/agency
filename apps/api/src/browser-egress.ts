// Every browser connection goes through this authenticated loopback proxy.
// DNS is checked once and the socket is opened to that exact numeric address.
// Checking a URL in Playwright alone leaves a second, unchecked DNS lookup.
import { randomBytes, timingSafeEqual } from "node:crypto"
import { lookup } from "node:dns/promises"
import { createServer, request, type IncomingHttpHeaders } from "node:http"
import { connect, type Socket } from "node:net"
import type { Duplex } from "node:stream"
import { isForbiddenIp } from "@openrecord/representation"

export type ResolveHost = (host: string) => Promise<ReadonlyArray<string>>
const resolveHost: ResolveHost = async host => (await lookup(host, { all: true })).map(a => a.address)
export async function publicDestination(raw: string, resolve: ResolveHost = resolveHost) {
  let url: URL
  try { url = new URL(raw) } catch { throw new Error("INVALID_DESTINATION") }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error("INVALID_DESTINATION")
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80))
  if (port !== 80 && port !== 443) throw new Error("PORT_REFUSED")
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase()
  if (!host || host === "localhost" || /\.(localhost|local|internal)$/.test(host)) throw new Error("NOT_PUBLIC")
  const addresses = await resolve(host)
  if (!addresses.length || addresses.some(isForbiddenIp)) throw new Error("NOT_PUBLIC")
  return { url, host, port, address: addresses[0]! }
}

export async function browserEgress() {
  const password = randomBytes(32).toString("base64url")
  const authorization = Buffer.from(`Basic ${Buffer.from(`openrecord:${password}`).toString("base64")}`)
  const sockets = new Set<Socket | Duplex>()
  const authorized = (raw: string | undefined) => {
    const value = Buffer.from(raw ?? "")
    return value.length === authorization.length && timingSafeEqual(value, authorization)
  }
  const track = <S extends Socket | Duplex>(socket: S) => {
    sockets.add(socket); socket.once("close", () => sockets.delete(socket)); return socket
  }
  const server = createServer(async (req, res) => {
    if (!authorized(req.headers["proxy-authorization"])) { res.writeHead(407, { "proxy-authenticate": 'Basic realm="OpenRecord browser"' }); res.end(); return }
    try {
      const destination = await publicDestination(req.url ?? "")
      if (destination.url.protocol !== "http:") throw new Error("CONNECT_REQUIRED")
      const headers:IncomingHttpHeaders = { ...req.headers, host: destination.url.host }
      delete headers["proxy-authorization"]; delete headers["proxy-connection"]
      const upstream = request({ hostname: destination.address, port: destination.port, method: req.method,
        path: destination.url.pathname + destination.url.search, headers, agent: false, timeout: 30_000 }, response => {
        res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res)
        response.on("error", () => res.destroy())
      })
      upstream.on("socket", track)
      upstream.on("timeout", () => upstream.destroy())
      upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end() })
      req.on("aborted", () => upstream.destroy()); res.on("close", () => upstream.destroy()); req.pipe(upstream)
    } catch { res.writeHead(403); res.end() }
  })
  server.on("connection", track)
  server.on("connect", async (req, downstream, head) => {
    if (!authorized(req.headers["proxy-authorization"])) { downstream.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="OpenRecord browser"\r\nConnection: close\r\n\r\n'); return }
    try {
      const destination = await publicDestination(`https://${req.url ?? ""}`)
      if (destination.url.pathname !== "/" || destination.url.search || destination.port !== 443) throw new Error("INVALID_TUNNEL")
      const upstream = track(connect({ host: destination.address, port: destination.port }))
      upstream.setTimeout(60_000, () => upstream.destroy())
      upstream.once("connect", () => { downstream.write("HTTP/1.1 200 Connection Established\r\n\r\n"); if (head.length) upstream.write(head); upstream.pipe(downstream); downstream.pipe(upstream) })
      upstream.on("error", () => downstream.destroy()); downstream.on("error", () => upstream.destroy()); downstream.on("close", () => upstream.destroy())
    } catch { downstream.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n") }
  })
  server.on("clientError", (_error, socket) => socket.destroy())
  server.maxConnections = 128
  server.headersTimeout = 15_000
  server.requestTimeout = 60_000
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve() }) })
  const address = server.address()
  if (!address || typeof address === "string") { server.close(); throw new Error("PROXY_UNAVAILABLE") }
  let closed = false
  return {
    proxy: { server: `http://127.0.0.1:${address.port}`, username: "openrecord", password },
    close: async () => { if (closed) return; closed = true; for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())) },
  }
}
