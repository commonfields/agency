import { createHash, randomBytes } from "node:crypto";
import { HttpRouter, HttpServerRequest } from "@effect/platform";
import { SqlClient } from "@effect/sql";
import { AuthRepository } from "@openrecord/db";
import { Config, Effect, Schema } from "effect";
import {
  authThrottle,
  clientAddress,
  retryAfterSeconds,
} from "./auth-throttle.js";
import { sessionCookieHeader, parseCookies, SESSION_COOKIE } from "./auth.js";
import {
  decode,
  json,
  operatorSessionFor,
  readJson,
  Text,
  type WithSession,
} from "./record-routes.js";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const headers = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
};
export function remoteOrigin(value: string): string | null {
  try {
    const u = new URL(value);
    return !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      (u.pathname === "/" || !u.pathname) &&
      (u.protocol === "https:" ||
        (u.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)))
      ? u.origin
      : null;
  } catch {
    return null;
  }
}
export const remoteDevicesApi = (withSession: WithSession) => {
  const operator = operatorSessionFor(withSession);
  const protect = <A, E, R>(fx: Effect.Effect<A, E, R>) =>
    fx.pipe(
      Effect.catchAll((e) =>
        json(
          typeof e === "object" &&
            e !== null &&
            "_tag" in e &&
            e._tag === "NotAuthenticated"
            ? 401
            : 500,
          { _tag: "DevicesUnavailable" },
          headers,
        ),
      ),
    );
  return HttpRouter.empty.pipe(
    HttpRouter.get(
      "/api/devices",
      protect(
        operator((s) =>
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const origin = remoteOrigin(
              yield* Config.string("APP_BASE_URL").pipe(
                Config.withDefault("http://localhost:3000"),
              ),
            );
            const devices =
              yield* sql`SELECT d.id,d.label,d.created_at,d.revoked_at,(s.id IS NOT NULL AND s.expires_at>now() AND d.revoked_at IS NULL) AS active FROM account_devices d LEFT JOIN sessions s ON s.id=d.session_id WHERE d.account_id=${s.accountId} AND d.user_id=${s.userId} ORDER BY d.created_at DESC LIMIT 100`;
            const invitations =
              yield* sql`SELECT id,created_at,expires_at FROM device_invitations WHERE account_id=${s.accountId} AND user_id=${s.userId} AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at>now() ORDER BY created_at DESC LIMIT 5`;
            return yield* json(
              200,
              {
                origin,
                remoteReady: origin?.startsWith("https:") ?? false,
                devices,
                invitations,
                note: "The server must already be reachable over HTTPS. A pairing link grants this user's full account access to one device. It expires in five minutes and can be used once. Never send it to someone else.",
              },
              headers,
            );
          }),
        ),
      ),
    ),
    HttpRouter.post(
      "/api/devices/invitations",
      protect(
        operator((s) =>
          Effect.gen(function* () {
            const origin = remoteOrigin(
              yield* Config.string("APP_BASE_URL").pipe(
                Config.withDefault("http://localhost:3000"),
              ),
            );
            if (!origin)
              return yield* json(
                503,
                { _tag: "SecureOriginRequired" },
                headers,
              );
            const sql = yield* SqlClient.SqlClient;
            return yield* sql.withTransaction(
              Effect.gen(function* () {
                yield* sql`SELECT account_id FROM account_users WHERE account_id=${s.accountId} AND user_id=${s.userId} FOR UPDATE`;
                const n = Number(
                  (yield* sql`SELECT count(*)::int AS n FROM device_invitations WHERE account_id=${s.accountId} AND user_id=${s.userId} AND created_at>now()-interval '1 hour'`)[0]?.[
                    "n"
                  ] ?? 0,
                );
                if (n >= 20)
                  return yield* json(429, { _tag: "PairingLimit" }, headers);
                const token = `ord_${randomBytes(32).toString("base64url")}`;
                const r =
                  (yield* sql`INSERT INTO device_invitations(account_id,user_id,token_sha256) VALUES(${s.accountId},${s.userId},${hash(token)}) RETURNING id,expires_at`)[0]!;
                return yield* json(
                  201,
                  {
                    id: r["id"],
                    expiresAt: r["expires_at"],
                    url: `${origin}/pair#token=${token}`,
                  },
                  headers,
                );
              }),
            );
          }),
        ),
      ),
    ),
    HttpRouter.del(
      "/api/devices/invitations/:invite",
      protect(
        operator((s) =>
          Effect.gen(function* () {
            const { params } = yield* HttpRouter.RouteContext;
            const id = decode(Schema.UUID, params["invite"]);
            if (!id)
              return yield* json(422, { _tag: "InvalidRequest" }, headers);
            const sql = yield* SqlClient.SqlClient;
            const rows =
              yield* sql`UPDATE device_invitations SET revoked_at=now() WHERE id=${id} AND account_id=${s.accountId} AND user_id=${s.userId} AND redeemed_at IS NULL AND revoked_at IS NULL RETURNING id`;
            return yield* json(
              rows.length ? 200 : 404,
              { revoked: rows.length > 0 },
              headers,
            );
          }),
        ),
      ),
    ),
    HttpRouter.del(
      "/api/devices/:device",
      protect(
        operator((s) =>
          Effect.gen(function* () {
            const { params } = yield* HttpRouter.RouteContext;
            const id = decode(Schema.UUID, params["device"]);
            if (!id)
              return yield* json(422, { _tag: "InvalidRequest" }, headers);
            const sql = yield* SqlClient.SqlClient;
            return yield* sql.withTransaction(
              Effect.gen(function* () {
                const r =
                  (yield* sql`UPDATE account_devices SET revoked_at=now() WHERE id=${id} AND account_id=${s.accountId} AND user_id=${s.userId} AND revoked_at IS NULL RETURNING session_id`)[0];
                if (!r) return yield* json(404, { _tag: "NotFound" }, headers);
                if (r["session_id"])
                  yield* sql`DELETE FROM sessions WHERE id=${r["session_id"]}`;
                return yield* json(200, { revoked: true }, headers);
              }),
            );
          }),
        ),
      ),
    ),
    HttpRouter.post(
      "/api/devices/inspect",
      protect(
        Effect.gen(function* () {
          const req = yield* HttpServerRequest.HttpServerRequest;
          const origin = remoteOrigin(
            yield* Config.string("APP_BASE_URL").pipe(
              Config.withDefault("http://localhost:3000"),
            ),
          );
          if (
            req.headers["origin"] !== undefined &&
            req.headers["origin"] !== origin
          )
            return yield* json(403, { _tag: "OriginRefused" }, headers);
          const address = yield* clientAddress;
          const limit = { max: 30, windowMs: 15 * 60000 };
          const key = `device-inspect:${address}`;
          const blocked = authThrottle.blockedFor(key, limit);
          if (blocked)
            return yield* json(
              429,
              { _tag: "PairingLimit" },
              { ...headers, "retry-after": retryAfterSeconds(blocked) },
            );
          authThrottle.hit(key, limit);
          const body = decode(
            Schema.Struct({
              token: Schema.String.pipe(
                Schema.pattern(/^ord_[A-Za-z0-9_-]{43}$/),
              ),
            }),
            yield* readJson,
          );
          if (!body)
            return yield* json(422, { _tag: "InvalidRequest" }, headers);
          const sql = yield* SqlClient.SqlClient;
          const row =
            (yield* sql`SELECT a.name,i.expires_at FROM device_invitations i JOIN accounts a ON a.id=i.account_id JOIN account_users u ON u.account_id=i.account_id AND u.user_id=i.user_id WHERE token_sha256=${hash(body.token)} AND redeemed_at IS NULL AND revoked_at IS NULL AND i.expires_at>now()`)[0];
          return yield* json(
            row ? 200 : 404,
            row
              ? {
                  accountName: String(row["name"]),
                  expiresAt: row["expires_at"],
                }
              : { _tag: "PairingUnavailable" },
            headers,
          );
        }),
      ),
    ),
    // Token is supplied in POST body after the recipient reviews the host; it
    // never appears in HTTP paths, referrers, redirects or query-string logs.
    HttpRouter.post(
      "/api/devices/redeem",
      protect(
        Effect.gen(function* () {
          const address = yield* clientAddress;
          const limit = { max: 30, windowMs: 15 * 60000 };
          const key = `device-redeem:${address}`;
          const blocked = authThrottle.blockedFor(key, limit);
          if (blocked)
            return yield* json(
              429,
              { _tag: "PairingLimit" },
              { ...headers, "retry-after": retryAfterSeconds(blocked) },
            );
          authThrottle.hit(key, limit);
          const req = yield* HttpServerRequest.HttpServerRequest;
          const configured = remoteOrigin(
            yield* Config.string("APP_BASE_URL").pipe(
              Config.withDefault("http://localhost:3000"),
            ),
          );
          if (
            (req.headers["origin"] !== undefined &&
              req.headers["origin"] !== configured) ||
            (req.headers["origin"] === undefined &&
              ["cross-site", "same-site"].includes(
                req.headers["sec-fetch-site"] ?? "",
              ))
          )
            return yield* json(403, { _tag: "OriginRefused" }, headers);
          const body = decode(
            Schema.Struct({
              token: Schema.String.pipe(
                Schema.pattern(/^ord_[A-Za-z0-9_-]{43}$/),
              ),
              label: Text(80),
              delivery: Schema.optional(Schema.Literal("native", "cookie")),
            }),
            yield* readJson,
          );
          if (!body)
            return yield* json(422, { _tag: "InvalidRequest" }, headers);
          const sql = yield* SqlClient.SqlClient;
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              const candidate =
                (yield* sql`SELECT account_id,user_id FROM device_invitations WHERE token_sha256=${hash(body.token)}`)[0];
              if (!candidate)
                return yield* json(
                  404,
                  { _tag: "PairingUnavailable" },
                  headers,
                );
              const member =
                (yield* sql`SELECT account_id FROM account_users WHERE account_id=${candidate["account_id"]} AND user_id=${candidate["user_id"]} FOR UPDATE`)[0];
              if (!member)
                return yield* json(
                  404,
                  { _tag: "PairingUnavailable" },
                  headers,
                );
              const count = Number(
                (yield* sql`SELECT count(*)::int AS n FROM account_devices d JOIN sessions s ON s.id=d.session_id WHERE d.account_id=${candidate["account_id"]} AND d.user_id=${candidate["user_id"]} AND d.revoked_at IS NULL AND s.expires_at>now()`)[0]?.[
                  "n"
                ] ?? 0,
              );
              if (count >= 20)
                return yield* json(
                  409,
                  {
                    _tag: "DeviceLimit",
                    message: "Revoke an unused device before pairing another.",
                  },
                  headers,
                );
              const invite =
                (yield* sql`SELECT i.* FROM device_invitations i JOIN account_users u ON u.account_id=i.account_id AND u.user_id=i.user_id WHERE i.token_sha256=${hash(body.token)} AND i.redeemed_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>now() FOR UPDATE OF i`)[0];
              if (!invite)
                return yield* json(
                  404,
                  { _tag: "PairingUnavailable" },
                  headers,
                );
              const currentToken = parseCookies(req.headers["cookie"] ?? null)[
                SESSION_COOKIE
              ];
              const current = currentToken
                ? yield* (yield* AuthRepository).getSession(currentToken)
                : null;
              if (
                current &&
                (current.accountId !== String(invite["account_id"]) ||
                  current.userId !== String(invite["user_id"]))
              )
                return yield* json(
                  409,
                  {
                    _tag: "DifferentAccount",
                    message: "Sign out before pairing a different account.",
                  },
                  headers,
                );
              const token = yield* (yield* AuthRepository).createSession({
                accountId: String(invite["account_id"]),
                userId: String(invite["user_id"]),
              });
              const session =
                (yield* sql`SELECT id FROM sessions WHERE token_digest=${hash(token)}`)[0]!;
              const device =
                (yield* sql`INSERT INTO account_devices(account_id,user_id,session_id,invitation_id,label) VALUES(${invite["account_id"]},${invite["user_id"]},${session["id"]},${invite["id"]},${body.label.trim()}) RETURNING id`)[0]!;
              yield* sql`UPDATE device_invitations SET redeemed_at=now() WHERE id=${invite["id"]}`;
              const origin = remoteOrigin(
                yield* Config.string("APP_BASE_URL").pipe(
                  Config.withDefault("http://localhost:3000"),
                ),
              );
              return yield* json(
                200,
                {
                  connected: true,
                  ...(body.delivery === "native"
                    ? { token, deviceId: device["id"] }
                    : {}),
                },
                {
                  ...headers,
                  "set-cookie": sessionCookieHeader(
                    token,
                    origin?.startsWith("https:") ?? true,
                  ),
                },
              );
            }),
          );
        }),
      ),
    ),
  );
};
