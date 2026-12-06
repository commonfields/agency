import { Schema } from "effect";
import { parse, type Credential } from "./contracts";
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly tag: string,
  ) {
    super(
      status === 401
        ? "This device is no longer signed in. Pair it again."
        : status === 409
          ? "This changed on another device or is still running. Refresh before trying again."
          : status === 429
            ? "The account or provider limit was reached. Try again later."
            : status === 422
              ? "Check the fields and try again."
              : status === 404
                ? "This item is no longer available."
                : "The server could not complete this request. Your work has not been marked successful.",
    );
  }
}
/** Same explicit host for every request; no relative-path or redirect escape. */
export function serverOrigin(raw: string, development = false): string | null {
  try {
    const u = new URL(raw.trim());
    const local = ["localhost", "127.0.0.1", "[::1]", "10.0.2.2"].includes(
      u.hostname,
    );
    return !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.pathname === "/" &&
      (u.protocol === "https:" ||
        (development && local && u.protocol === "http:"))
      ? u.origin
      : null;
  } catch {
    return null;
  }
}
export class Api {
  constructor(
    readonly credential: Credential,
    readonly fetcher: typeof fetch = fetch,
    readonly onUnauthorized?: () => void,
  ) {}
  async request<A, I>(
    path: string,
    schema: Schema.Schema<A, I>,
    options: {
      method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
      body?: unknown;
      signal?: AbortSignal;
    } = {},
  ): Promise<A> {
    if (
      !/^\/api\//.test(path) ||
      path.includes("\\") ||
      path.includes("#") ||
      path
        .split("?")[0]!
        .split("/")
        .some((p) => p === ".." || p === ".")
    )
      throw new Error("Invalid request path");
    const target = new URL(path, this.credential.server);
    if (target.origin !== this.credential.server)
      throw new Error("Invalid request destination");
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 30000);
    const cancel = () => abort.abort();
    options.signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (options.signal?.aborted) throw new Error("Request cancelled");
      const r = await this.fetcher(target.toString(), {
        method: options.method ?? "GET",
        redirect: "error",
        credentials: "omit",
        headers: {
          accept: "application/json",
          ...(this.credential.token
            ? { cookie: `or_session=${this.credential.token}` }
            : {}),
          ...(options.body === undefined
            ? {}
            : { "content-type": "application/json" }),
        },
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
        signal: abort.signal,
      });
      if (r.status === 401) {
        this.onUnauthorized?.();
        throw new ApiFailure(401, "NotAuthenticated");
      }
      if (!r.ok) throw new ApiFailure(r.status, "RequestRefused");
      const text = await r.text();
      if (text.length > 4_000_000)
        throw new Error("The server response was too large");
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error("The server returned an invalid response");
      }
      try {
        return parse(schema, raw);
      } catch {
        throw new Error(
          "This server returned an incompatible response. Update OpenRecord and try again.",
        );
      }
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", cancel);
    }
  }
}
export const Ack = Schema.Unknown;
export const agentBase = (business: string | null) =>
  business
    ? `/api/businesses/${encodeURIComponent(business)}/agent`
    : "/api/agent";
export function pairingLink(
  raw: string,
  development = false,
): { server: string; token: string } | null {
  try {
    const u = new URL(raw.trim());
    let server: string | null = null;
    let token: string | null = null;
    if (u.protocol === "https:" || (development && u.protocol === "http:")) {
      server = serverOrigin(u.origin, development);
      if (u.pathname !== "/pair") return null;
      token = new URLSearchParams(u.hash.slice(1)).get("token");
    } else if (u.protocol === "openrecord-mobile:" && u.hostname === "pair") {
      server = serverOrigin(u.searchParams.get("server") ?? "", development);
      token = new URLSearchParams(u.hash.slice(1)).get("token");
    }
    return server && token && /^ord_[A-Za-z0-9_-]{43}$/.test(token)
      ? { server, token }
      : null;
  } catch {
    return null;
  }
}
