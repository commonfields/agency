import { describe, it, expect } from "vitest";
import { Schema } from "effect";
import { Api, pairingLink, serverOrigin } from "./api";
describe("native account boundary", () => {
  it("accepts HTTPS origins and development loopback without accepting embedded credentials", () => {
    expect(serverOrigin("https://openrecord.example.test")).toBe(
      "https://openrecord.example.test",
    );
    for (const value of [
      "http://openrecord.example.test",
      "https://user:secret@example.test",
      "https://example.test/path",
      "https://example.test?redirect=evil",
    ])
      expect(serverOrigin(value)).toBeNull();
    expect(serverOrigin("http://10.0.2.2:3000", true)).toBe(
      "http://10.0.2.2:3000",
    );
    expect(serverOrigin("http://10.0.2.2:3000")).toBeNull();
  });
  it("keeps invitation credentials in fragments and never accepts a path as the API server", () => {
    const token = `ord_${"a".repeat(43)}`;
    expect(
      pairingLink(`https://openrecord.example.test/pair#token=${token}`),
    ).toEqual({ server: "https://openrecord.example.test", token });
    expect(
      pairingLink(
        `openrecord-mobile://pair?server=https%3A%2F%2Fopenrecord.example.test#token=${token}`,
      ),
    ).toEqual({ server: "https://openrecord.example.test", token });
    expect(
      pairingLink(`https://openrecord.example.test/pair?token=${token}`),
    ).toBeNull();
    expect(
      pairingLink(`https://openrecord.example.test/unrelated#token=${token}`),
    ).toBeNull();
  });
  it("refuses redirects and other hosts, validates responses, and invalidates unauthorized sessions", async () => {
    let unauthorized = false;
    let observed: RequestInit | undefined;
    const transport: typeof fetch = async (_url, init) => {
      observed = init;
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "content-type": "application/json" },
      });
    };
    const api = new Api(
      {
        server: "https://openrecord.example.test",
        token: "TEST-session-1234567890",
      },
      transport,
    );
    await expect(
      api.request("https://evil.test/api/session", Schema.Unknown),
    ).rejects.toThrow("Invalid request path");
    await expect(
      api.request("/api/test", Schema.Struct({ ok: Schema.Boolean })),
    ).resolves.toEqual({ ok: true });
    expect(observed).toMatchObject({
      redirect: "error",
      credentials: "omit",
      headers: { cookie: "or_session=TEST-session-1234567890" },
    });
    await expect(
      api.request("/api/test", Schema.Struct({ missing: Schema.String })),
    ).rejects.toThrow("incompatible response");
    const signedOut = new Api(
      api.credential,
      async () => new Response("", { status: 401 }),
      () => {
        unauthorized = true;
      },
    );
    await expect(
      signedOut.request("/api/test", Schema.Unknown),
    ).rejects.toThrow("no longer signed in");
    expect(unauthorized).toBe(true);
  });
});
