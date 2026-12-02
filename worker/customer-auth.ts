import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { parse } from "hono/utils/cookie";
import { z } from "zod";
import { digest, token } from "./admin-auth";
import { dummyPasswordHash, verifyPassword } from "./admin-password";
import type { DraftBindings } from "./drafts";

export const customerAuth = new Hono<{ Bindings: DraftBindings }>();
const sessionSeconds = 8 * 60 * 60;
const limitSeconds = 15 * 60;
const now = () => Math.floor(Date.now() / 1000);
const tokenPattern = /^[a-f0-9]{64}$/;
const signInInput = z.object({
  email: z.string().trim().max(254).toLowerCase().pipe(z.email()),
  password: z.string().min(1).max(512),
});

function sessionCookie(url: URL) {
  const secure = url.protocol === "https:";
  const name = secure ? "__Host-moviloq-customer" : "moviloq-customer";
  return { name, options: { path: "/", httpOnly: true, sameSite: "Strict" as const, secure } };
}

export async function countAttempt(db: D1Database, key: string, maximum: number, at: number) {
  const attempt = await db.prepare(`
    INSERT INTO customer_login_limits (key, count, expires_at) VALUES (?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN expires_at <= ? THEN 1 ELSE count + 1 END,
      expires_at = CASE WHEN expires_at <= ? THEN excluded.expires_at ELSE expires_at END
    RETURNING count
  `).bind(key, at + limitSeconds, at, at).first<{ count: number }>();
  return !!attempt && attempt.count <= maximum;
}

customerAuth.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("Vary", "Cookie");
  const url = new URL(c.req.url);
  if (c.env.ENVIRONMENT === "production" && url.protocol !== "https:") {
    return c.json({ error: "HTTPS_REQUIRED" }, 403);
  }
  if (c.req.method === "POST" && c.req.header("Origin") !== url.origin) {
    return c.json({ error: "ORIGIN_REJECTED" }, 403);
  }
  if (!c.env.DB) return c.json({ error: "STORAGE_UNAVAILABLE" }, 503);
  return next();
});

customerAuth.post("/login", bodyLimit({ maxSize: 4096, onError: c => c.json({ error: "REQUEST_TOO_LARGE" }, 413) }), async c => {
  if (!c.req.header("Content-Type")?.startsWith("application/json")) return c.json({ error: "JSON_REQUIRED" }, 415);
  const input = signInInput.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return c.json({ error: "INVALID_CREDENTIALS" }, 401);

  const db = c.env.DB!;
  const at = now();
  const { email, password } = input.data;
  const ip = c.req.header("CF-Connecting-IP") ?? "local";
  if (!await countAttempt(db, `ip:${digest(ip)}`, 20, at)
    || !await countAttempt(db, `email:${digest(email)}`, 8, at)) {
    c.header("Retry-After", String(limitSeconds));
    return c.json({ error: "RATE_LIMITED" }, 429);
  }

  const account = await db.prepare(`
    SELECT u.id, c.password_hash, c.version
    FROM users u JOIN customer_credentials c ON c.user_id = u.id
    WHERE u.email = ? AND u.status = 'active'
  `).bind(email).first<{ id: string; password_hash: string; version: number }>();
  if (!verifyPassword(password, account?.password_hash ?? dummyPasswordHash) || !account) {
    return c.json({ error: "INVALID_CREDENTIALS" }, 401);
  }

  const raw = token();
  const session = await db.prepare(`
    INSERT INTO customer_sessions (token_hash, user_id, credential_version, expires_at)
    SELECT ?, u.id, c.version, ?
    FROM users u JOIN customer_credentials c ON c.user_id = u.id
    WHERE u.id = ? AND u.status = 'active' AND c.version = ?
  `).bind(digest(raw), at + sessionSeconds, account.id, account.version).run();
  if (session.meta.changes !== 1) return c.json({ error: "INVALID_CREDENTIALS" }, 401);

  const { name, options } = sessionCookie(new URL(c.req.url));
  setCookie(c, name, raw, { ...options, maxAge: sessionSeconds });
  return c.json({ account: { email } });
});

export async function customerIdentity(db: D1Database, request: Request) {
  const { name } = sessionCookie(new URL(request.url));
  const raw = parse(request.headers.get("Cookie") ?? "", name)[name];
  if (!raw || !tokenPattern.test(raw)) return null;
  return db.prepare(`
    SELECT u.id, u.email, u.display_name, u.phone_e164, u.preferred_language FROM customer_sessions s
    JOIN customer_credentials c ON c.user_id = s.user_id AND c.version = s.credential_version
    JOIN users u ON u.id = s.user_id AND u.status = 'active'
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).bind(digest(raw), now()).first<{
    id: string; email: string; display_name: string | null; phone_e164: string | null; preferred_language: string;
  }>();
}

customerAuth.get("/session", async c => {
  const account = await customerIdentity(c.env.DB!, c.req.raw);
  return c.json({ account: account ? { email: account.email } : null });
});

customerAuth.post("/logout", async c => {
  const { name, options } = sessionCookie(new URL(c.req.url));
  const raw = getCookie(c, name);
  if (raw && tokenPattern.test(raw)) {
    await c.env.DB!.prepare("DELETE FROM customer_sessions WHERE token_hash = ?").bind(digest(raw)).run();
  }
  setCookie(c, name, "", { ...options, maxAge: 0 });
  return c.body(null, 204);
});

export async function expireCustomerAuth(env: DraftBindings) {
  if (!env.DB) return;
  const at = now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM customer_sessions WHERE expires_at <= ?").bind(at),
    env.DB.prepare("DELETE FROM customer_login_limits WHERE expires_at <= ?").bind(at),
  ]);
}
