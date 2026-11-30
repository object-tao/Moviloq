// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blankBooking, blankStop, type SavedDraft } from "../shared/booking";
import type { AccountDraft, CustomerAddress, CustomerQuote, TransportRequest } from "../shared/customer-workspace";
import { digest, token } from "./admin-auth";
import { dummyPasswordHash } from "./admin-password";
import { testDatabase } from "./admin-test-db";
import { createAdminApp } from "./admin";
import { app } from "./index";

const origin = "https://moviloq.com";
const adminOrigin = "https://admin.moviloq.com";
const admin = createAdminApp();
let business: ReturnType<typeof testDatabase>;
let backOffice: ReturnType<typeof testDatabase>;
let customer: string;
let other: string;

function customerCookie(id: string) {
  business.sqlite.prepare("INSERT INTO users(id,email) VALUES(?,?)").run(id, `${id}@example.test`);
  business.sqlite.prepare("INSERT INTO customer_credentials(user_id,password_hash) VALUES(?,?)").run(id, dummyPasswordHash);
  const raw = token();
  business.sqlite.prepare("INSERT INTO customer_sessions(token_hash,user_id,credential_version,expires_at) VALUES(?,?,1,?)")
    .run(digest(raw), id, Math.floor(Date.now() / 1000) + 3600);
  return `__Host-moviloq-customer=${raw}`;
}
function staffCookie(role: "operations" | "reviewer") {
  const email = `${role}@example.test`;
  backOffice.sqlite.prepare("INSERT INTO admin_users(id,username,email_sha256,password_hash,role,created_at,updated_at) VALUES(?,?,?,?,?,1,1)")
    .run(role, email, digest(email), dummyPasswordHash, role);
  const raw = token();
  const at = Math.floor(Date.now() / 1000);
  backOffice.sqlite.prepare("INSERT INTO admin_sessions(token_hash,user_id,credential_version,created_at,last_seen_at,expires_at) VALUES(?,?,1,?,?,?)")
    .run(digest(raw), role, at, at, at + 3600);
  return `__Host-moviloq-admin-session=${raw}`;
}
beforeEach(() => {
  business = testDatabase("migrations");
  backOffice = testDatabase();
  customer = customerCookie("first");
  other = customerCookie("second");
});
afterEach(() => { business.sqlite.close(); backOffice.sqlite.close(); });

function publicRequest(path: string, cookie = customer, method = "GET", data?: unknown, headers?: Record<string, string>) {
  return app.fetch(new Request(origin + path, {
    method, headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie, ...headers },
    body: data === undefined ? undefined : JSON.stringify(data),
  }), { DB: business.db, ENVIRONMENT: "production" });
}
function staffRequest(path: string, cookie: string, form?: Record<string, string>) {
  return admin.fetch(new Request(adminOrigin + path, {
    method: form ? "POST" : "GET",
    headers: { Origin: adminOrigin, Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
    body: form ? new URLSearchParams(form) : undefined,
  }), { ADMIN_DB: backOffice.db, OPS_DB: business.db, ENVIRONMENT: "production", ADMIN_HOSTNAME: "admin.moviloq.com", ADMIN_AUTH_SECRET: "a".repeat(64) });
}
function completeBooking() {
  const booking = blankBooking();
  booking.pickup.city = "Frankfurt am Main";
  booking.dropoffs[0].city = "Berlin";
  booking.cargo.description = "Example crates";
  return booking;
}
const accountPath = "/api/account";
describe("customer workspace", () => {
  it("keeps incomplete drafts, profile and address data private and imports only a selected browser draft", async () => {
    expect((await publicRequest(accountPath + "/drafts", "")).status).toBe(401);
    expect((await publicRequest(accountPath + "/drafts", customer, "POST", {}, { Origin: "https://example.test" })).status).toBe(403);
    const created = await publicRequest(accountPath + "/drafts", customer, "POST", { key: crypto.randomUUID(), booking: blankBooking() });
    expect(created.status).toBe(201);
    const { draft } = await created.json<{ draft: AccountDraft }>();
    expect(draft.estimate).toBeNull();
    expect((await publicRequest(accountPath + "/drafts/" + draft.id, other)).status).toBe(404);
    const typedBooking = completeBooking();
    Object.assign(typedBooking.cargo, { fragile: true, hazardous: true });
    typedBooking.pickup.addressType = "commercial";
    typedBooking.dropoffs[0].addressType = "residential";
    typedBooking.dropoffs.push({ ...blankStop(), city: "Hamburg", addressType: "fba-warehouse" });
    expect((await publicRequest(accountPath + "/drafts/" + draft.id, customer, "PUT", { booking: typedBooking, version: 1 })).status).toBe(200);
    expect(await (await publicRequest(accountPath + "/drafts/" + draft.id)).json()).toMatchObject({ draft: { booking: typedBooking } });
    expect((await publicRequest(accountPath + "/drafts/" + draft.id, customer, "DELETE", undefined, { "If-Match": "1" })).status).toBe(409);

    const visitor = await publicRequest("/api/drafts", "", "POST", { booking: typedBooking }, { "Idempotency-Key": crypto.randomUUID() });
    expect(visitor.status).toBe(201);
    const visitorCookie = visitor.headers.get("Set-Cookie")!.split(";")[0];
    const { draft: visitorDraft } = await visitor.json<{ draft: SavedDraft }>();
    expect(visitorDraft.booking.cargo).toMatchObject({ fragile: true, hazardous: true });
    expect((await publicRequest(accountPath + "/drafts/import", customer, "POST", { id: visitorDraft.id })).status).toBe(404);
    const selected = await publicRequest(accountPath + "/drafts/import", customer + "; " + visitorCookie, "POST", { id: visitorDraft.id });
    expect(selected.status).toBe(201);
    const { draft: imported } = await selected.json<{ draft: AccountDraft }>();
    expect(imported.estimate).toEqual(visitorDraft.estimate);
    expect(imported.booking).toEqual(typedBooking);
    const retry = await publicRequest(accountPath + "/drafts/import", customer + "; " + visitorCookie, "POST", { id: visitorDraft.id });
    expect((await retry.json<{ draft: AccountDraft }>()).draft.id).toBe(imported.id);
    expect(await (await publicRequest(accountPath + "/drafts", other)).json()).toEqual({ drafts: [] });
    expect((await publicRequest("/api/drafts/" + visitorDraft.id, visitorCookie)).status).toBe(200);
    expect((await publicRequest(accountPath + "/drafts/" + draft.id, customer, "DELETE", undefined, { "If-Match": "2" })).status).toBe(204);

    const stop = { ...blankStop(), city: "Berlin", address: "Example House 10", addressType: "residential" };
    const address = await publicRequest(accountPath + "/addresses", customer, "POST", { label: "Berlin", stop });
    expect(address.status).toBe(201);
    const { address: saved } = await address.json<{ address: CustomerAddress }>();
    expect(saved.stop.addressType).toBe("residential");
    expect((await publicRequest(accountPath + "/addresses", customer, "POST", { label: "Invalid", stop: { ...stop, addressType: "invalid" } })).status).toBe(422);
    expect(await (await publicRequest(accountPath + "/addresses", other)).json()).toEqual({ addresses: [] });
    expect((await publicRequest(accountPath + "/addresses/" + saved.id, other, "DELETE", undefined, { "If-Match": "1" })).status).toBe(404);
    expect((await publicRequest(accountPath + "/addresses/" + saved.id, customer, "PUT", { label: "Work", stop, version: 1 })).status).toBe(200);
    expect((await publicRequest(accountPath + "/addresses/" + saved.id, customer, "DELETE", undefined, { "If-Match": "2" })).status).toBe(204);
    const profile = { displayName: "Sample customer", phone: "+491234567890", language: "zh" };
    expect((await publicRequest(accountPath + "/profile", customer, "PUT", profile)).status).toBe(200);
    expect(await (await publicRequest(accountPath + "/profile")).json()).toMatchObject({ profile });
    expect(await (await publicRequest(accountPath + "/profile", other)).json()).toMatchObject({ profile: { displayName: "", email: "second@example.test" } });
  });

  it("keeps exact USD quote history and supports a permission-checked transport conversation", async () => {
    const booking = completeBooking();
    booking.pickup = { ...blankStop(), countryCode: "CN", city: "Khorgos", addressType: "commercial" };
    booking.dropoffs = [{ ...blankStop(), countryCode: "KZ", city: "Almaty", addressType: "fba-warehouse" }];
    booking.vehicleId = "heavy-datongdao-5-axle";
    booking.distanceKm = 1800;
    Object.assign(booking.cargo, { fragile: true, hazardous: true });
    const result = await publicRequest(accountPath + "/quotes", customer, "POST", { booking });
    expect(result.status).toBe(201);
    const { quote } = await result.json<{ quote: CustomerQuote }>();
    expect(quote.estimate).toMatchObject({ total: 3952, currency: "USD", quoteMode: "fixed-route" });
    expect(await (await publicRequest(accountPath + "/quotes", other)).json()).toMatchObject({ quotes: [] });
    expect((await publicRequest(accountPath + "/quotes", customer, "POST", { booking: completeBooking() })).status).toBe(201);
    expect((await (await publicRequest(accountPath + "/quotes")).json<{ quotes: CustomerQuote[] }>()).quotes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: quote.id, estimate: quote.estimate }),
      expect.objectContaining({ estimate: expect.objectContaining({ currency: "EUR" }) }),
    ]));

    const payload = { booking, key: crypto.randomUUID(), quoteId: quote.id };
    const response = await publicRequest(accountPath + "/requests", customer, "POST", payload);
    expect(response.status).toBe(201);
    const { request } = await response.json<{ request: TransportRequest }>();
    expect(request).toMatchObject({ status: "pending", version: 1, estimate: quote.estimate, booking });
    expect((await (await publicRequest(accountPath + "/requests", customer, "POST", payload)).json<{ request: TransportRequest }>()).request.id).toBe(request.id);
    const customerPath = accountPath + "/requests/" + request.id;
    const staffPath = "/ops/transport-requests/" + request.id;
    expect((await publicRequest(customerPath, other)).status).toBe(404);
    expect((await staffRequest(staffPath, staffCookie("reviewer"))).status).toBe(403);
    const ops = staffCookie("operations");
    const detail = await staffRequest(staffPath, ops);
    expect(detail.status).toBe(200);
    const details = await detail.text();
    expect(details).toContain("USD 3952.00");
    expect(details).toContain("商业");
    expect(details).toContain("FBA仓库");
    expect(details).toContain("危险品");
    const csrfCookie = detail.headers.getSetCookie().find(cookie => cookie.startsWith("__Host-moviloq-admin-csrf="))!.split(";")[0];
    const csrf = csrfCookie.split("=")[1];
    const send = (version: string, status: string, message: string) =>
      staffRequest(staffPath + "/reply", `${ops}; ${csrfCookie}`, { version, status, message, csrf });
    expect((await send("1", "needs_info", "Please confirm pallet count.")).status).toBe(303);
    expect(await (await publicRequest(customerPath)).json()).toMatchObject({
      request: { status: "needs_info", version: 2 },
      events: [{ actor: "staff", message: "Please confirm pallet count." }],
    });
    expect((await publicRequest(customerPath + "/actions", other, "POST", { version: 2, action: "withdraw" })).status).toBe(404);
    expect((await publicRequest(customerPath + "/actions", customer, "POST", { version: 2, action: "reply", message: "One pallet." })).status).toBe(204);
    expect((await send("2", "answered", "Stale response")).status).toBe(409);
    expect((await send("3", "answered", "Details received.")).status).toBe(303);
    expect(await (await publicRequest(customerPath)).json()).toMatchObject({
      request: { status: "answered", version: 4 },
      events: [{ actor: "staff" }, { actor: "customer", message: "One pallet." }, { actor: "staff", message: "Details received." }],
    });
    expect((await publicRequest(customerPath + "/actions", customer, "POST", { version: 4, action: "withdraw" })).status).toBe(204);
    expect((await send("5", "answered", "Late reply")).status).toBe(409);
    expect(await (await publicRequest(accountPath + "/overview")).json()).toMatchObject({
      overview: { drafts: 0, awaitingReply: 0, needsInfo: 0, recentQuotes: 2, latestRequests: [{ status: "withdrawn" }] },
    });
  });
});
