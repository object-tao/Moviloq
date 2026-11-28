// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "./index";
import { digest } from "./admin-auth";
import { hashPassword } from "./admin-password";
import { testDatabase } from "./admin-test-db";

const origin = "https://moviloq.com";
const email = "customer@example.test";
const password = "Fixture-only-customer-password";
const passwordHash = hashPassword(password);
let fixture: ReturnType<typeof testDatabase>;

function request(path: string, init?: RequestInit) {
  return app.fetch(new Request(`${origin}/api/customer${path}`, init), {
    DB: fixture.db,
    ENVIRONMENT: "production",
  });
}

const login = (input = { email, password }, from = origin) => request("/login", {
  method: "POST",
  headers: { Origin: from, "Content-Type": "application/json" },
  body: JSON.stringify(input),
});

beforeEach(() => {
  fixture = testDatabase("migrations");
  fixture.sqlite.prepare("INSERT INTO users (id, email) VALUES ('customer', ?)").run(email);
  fixture.sqlite.prepare("INSERT INTO customer_credentials (user_id, password_hash) VALUES ('customer', ?)").run(passwordHash);
});
afterEach(() => fixture.sqlite.close());

describe("customer accounts", () => {
  it("creates a customer-only session, restores it after reload, then revokes it on logout", async () => {
    const signedIn = await login({ email: email.toUpperCase(), password });
    expect(signedIn.status).toBe(200);
    expect(signedIn.headers.get("Cache-Control")).toBe("no-store");
    expect(await signedIn.json()).toEqual({ account: { email } });

    const header = signedIn.headers.get("Set-Cookie")!;
    expect(header).toMatch(/^__Host-moviloq-customer=[a-f0-9]{64};/);
    expect(header).toContain("HttpOnly");
    expect(header).toContain("SameSite=Strict");
    expect(header).toContain("Secure");
    const Cookie = header.split(";")[0];

    expect(await (await request("/session", { headers: { Cookie } })).json()).toEqual({ account: { email } });
    expect(await (await request("/session", { headers: { Cookie: Cookie.replace("-customer=", "-admin-session=") } })).json()).toEqual({ account: null });

    expect((await request("/logout", { method: "POST", headers: { Cookie, Origin: origin } })).status).toBe(204);
    expect(await (await request("/session", { headers: { Cookie } })).json()).toEqual({ account: null });
  });

  it("rejects cross-origin requests and applies a limit to repeated invalid credentials", async () => {
    expect((await login({ email, password }, "https://example.test")).status).toBe(403);
    fixture.sqlite.prepare("INSERT INTO customer_login_limits(key, count, expires_at) VALUES (?, 7, ?)").run(
      "email:" + digest(email), Math.floor(Date.now() / 1_000) + 900,
    );
    expect((await login({ email, password: "Wrong password" })).status).toBe(401);
    expect((await login()).status).toBe(429);
    expect(fixture.sqlite.prepare("SELECT count(*) as n FROM customer_sessions").get()?.n).toBe(0);
  });
});
