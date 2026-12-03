import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { createBookingSchema, createStopSchema, quoteInput, restoreBookingLocations, validSchedule, type BookingInput } from "../shared/booking";
import {
  accountDraftSchema, profileSchema, quoteRoute, type AccountDraft, type CustomerAddress,
  type CustomerOverview, type CustomerProfile, type CustomerQuote,
} from "../shared/customer-workspace";
import { customerIdentity } from "./customer-auth";
import { visitorWorkspace, type DraftBindings } from "./drafts";
import { configuredSettings, configuredVehicles, publishedConfigs, publishedRouteQuote, quoteWithConfig } from "./public-config";
import { readRequestEvents, readTransportRequest, recordRequestAction, type RequestRow } from "./customer-request-store";
import { changeOrder, findRequestOrder, getOrder, orderAudit, orderBooking, orderProofs, orderSummary, readProofFile, type OrderRow } from "./transport-order-store";
import { OpsError, revision } from "./ops-store";
import type { CustomerOrder } from "../shared/transport-orders";

type Identity = NonNullable<Awaited<ReturnType<typeof customerIdentity>>>;
type AccountEnv = { Bindings: DraftBindings; Variables: { identity: Identity } };
type AccountContext = Context<AccountEnv>;
type DraftRow = Omit<RequestRow, "status">;
type QuoteRow = { id: string; route_json: string; estimate_json: string; created_at: string };
type AddressRow = { id: string; label: string; stop_json: string; version: number };

export const customerWorkspace = new Hono<AccountEnv>();
const uuid = z.string().uuid();
const version = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const pageSize = 25;
const draftLimit = 100;
const customerId = (c: AccountContext) => c.get("identity").id;
const now = () => new Date().toISOString();
const reference = (prefix: string, id: string) => `MVQ-${prefix}-${id.replaceAll("-", "").slice(0, 16).toUpperCase()}`;
function profile(identity: Identity): CustomerProfile {
  return {
    email: identity.email, displayName: identity.display_name ?? "", phone: identity.phone_e164 ?? "",
    language: identity.preferred_language === "zh" ? "zh" : "en",
  };
}

customerWorkspace.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("Vary", "Cookie");
  if (!c.env.DB) return c.json({ error: "STORAGE_UNAVAILABLE" }, 503);
  const url = new URL(c.req.url);
  if (!["GET", "HEAD"].includes(c.req.method)) {
    if (c.req.header("Origin") !== url.origin) return c.json({ error: "ORIGIN_REJECTED" }, 403);
    if (c.req.method !== "DELETE" && !c.req.header("Content-Type")?.startsWith("application/json")) {
      return c.json({ error: "JSON_REQUIRED" }, 415);
    }
  }
  const identity = await customerIdentity(c.env.DB, c.req.raw);
  if (!identity) return c.json({ error: "AUTHENTICATION_REQUIRED" }, 401);
  c.set("identity", identity);
  if (c.env.DRAFT_LIMITER && !(await c.env.DRAFT_LIMITER.limit({ key: `account:${identity.id}` })).success) {
    c.header("Retry-After", "60");
    return c.json({ error: "RATE_LIMITED" }, 429);
  }
  return next();
});
customerWorkspace.use("*", bodyLimit({ maxSize: 32 * 1024, onError: c => c.json({ error: "REQUEST_TOO_LARGE" }, 413) }));

function readDraft(row: DraftRow): AccountDraft {
  return {
    id: row.id, reference: row.reference, version: row.version,
    booking: restoreBookingLocations(JSON.parse(row.booking_json)), estimate: row.estimate_json ? JSON.parse(row.estimate_json) : null,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}
function readQuote(row: QuoteRow): CustomerQuote {
  return { id: row.id, route: JSON.parse(row.route_json), estimate: JSON.parse(row.estimate_json), createdAt: row.created_at };
}
function readAddress(row: AddressRow): CustomerAddress {
  return { id: row.id, label: row.label, stop: JSON.parse(row.stop_json), version: row.version };
}
const json = (c: AccountContext) => c.req.json().catch(() => null);
const paged = (c: AccountContext) => z.coerce.number().int().min(1).max(10000).safeParse(c.req.query("page") ?? 1);
const invalid = (c: AccountContext) => c.json({ error: "INVALID_INPUT" }, 422);
const missing = (c: AccountContext) => c.json({ error: "NOT_FOUND" }, 404);
const conflict = (c: AccountContext) => c.json({ error: "VERSION_CONFLICT" }, 409);

customerWorkspace.get("/profile", c => c.json({ profile: profile(c.get("identity")) }));
customerWorkspace.put("/profile", async c => {
  const input = profileSchema.safeParse(await json(c));
  if (!input.success) return invalid(c);
  const { displayName, phone, language } = input.data;
  await c.env.DB!.prepare("UPDATE users SET display_name=?,phone_e164=?,preferred_language=?,updated_at=? WHERE id=?")
    .bind(displayName || null, phone || null, language, now(), customerId(c)).run();
  return c.json({ profile: { ...input.data, email: c.get("identity").email } });
});

customerWorkspace.get("/overview", async c => {
  const db = c.env.DB!;
  const id = customerId(c);
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const [result, latest] = await Promise.all([
    db.prepare(`SELECT (SELECT count(*) FROM customer_drafts WHERE user_id=?) AS drafts,
      (SELECT count(*) FROM customer_transport_requests WHERE user_id=? AND status='pending') AS awaitingReply,
      (SELECT count(*) FROM customer_transport_requests WHERE user_id=? AND status='needs_info') AS needsInfo,
      (SELECT count(*) FROM customer_quotes WHERE user_id=? AND created_at>=?) AS recentQuotes`)
      .bind(id, id, id, id, since).first<Omit<CustomerOverview, "latestRequests">>(),
    db.prepare("SELECT * FROM customer_transport_requests WHERE user_id=? ORDER BY updated_at DESC,id LIMIT 5")
      .bind(id).all<RequestRow>(),
  ]);
  return c.json({ overview: { ...result!, latestRequests: latest.results.map(readTransportRequest) } satisfies CustomerOverview });
});

async function bookingRules(db: D1Database) {
  const configs = await publishedConfigs(db);
  const settings = configuredSettings(configs);
  const schema = createBookingSchema(configuredVehicles(configs), settings.countries, settings.parameters);
  return { configs, settings, schema };
}

async function matchingQuote(db: D1Database, user: string, id: string | undefined, booking: BookingInput) {
  if (!id) return null;
  const row = await db.prepare("SELECT estimate_json FROM customer_quotes WHERE id=? AND user_id=? AND route_json=?")
    .bind(id, user, JSON.stringify(quoteRoute(booking))).first<{ estimate_json: string }>();
  return row?.estimate_json ?? null;
}

customerWorkspace.get("/quotes", async c => {
  const page = paged(c);
  if (!page.success) return invalid(c);
  const rows = await c.env.DB!.prepare("SELECT * FROM customer_quotes WHERE user_id=? ORDER BY created_at DESC,id LIMIT ? OFFSET ?")
    .bind(customerId(c), pageSize + 1, (page.data - 1) * pageSize).all<QuoteRow>();
  return c.json({ quotes: rows.results.slice(0, pageSize).map(readQuote), hasMore: rows.results.length > pageSize });
});
customerWorkspace.post("/quotes", async c => {
  const db = c.env.DB!;
  const { configs, schema } = await bookingRules(db);
  const input = z.object({ booking: schema }).safeParse(await json(c));
  if (!input.success) return c.json({ error: "INVALID_BOOKING" }, 422);
  const booking = input.data.booking;
  const request = quoteInput(booking);
  let estimate;
  try {
    estimate = quoteWithConfig(request, configs, await publishedRouteQuote(db, request));
  } catch (error) {
    if (error instanceof Error && ["SERVICE_UNAVAILABLE", "VEHICLE_UNAVAILABLE", "BOOKING_LIMIT_EXCEEDED", "ROUTE_QUOTE_UNAVAILABLE"].includes(error.message)) {
      return c.json({ error: error.message }, 422);
    }
    throw error;
  }
  const record: CustomerQuote = { id: crypto.randomUUID(), route: quoteRoute(booking), estimate, createdAt: estimate.quotedAt };
  await db.prepare("INSERT INTO customer_quotes(id,user_id,route_json,estimate_json,created_at) VALUES(?,?,?,?,?)")
    .bind(record.id, customerId(c), JSON.stringify(record.route), JSON.stringify(estimate), record.createdAt).run();
  return c.json({ quote: record }, 201);
});

customerWorkspace.get("/drafts", async c => {
  const result = await c.env.DB!.prepare("SELECT * FROM customer_drafts WHERE user_id=? ORDER BY updated_at DESC,id LIMIT ?")
    .bind(customerId(c), draftLimit).all<DraftRow>();
  return c.json({ drafts: result.results.map(readDraft) });
});
customerWorkspace.post("/drafts/import", async c => {
  const body = z.object({ id: uuid }).safeParse(await json(c));
  if (!body.success) return invalid(c);
  const db = c.env.DB!;
  const workspace = await visitorWorkspace(db, c.req.raw);
  if (!workspace) return missing(c);
  const owner = customerId(c);
  const sourceId = body.data.id;
  const id = crypto.randomUUID();
  const key = `visitor:${sourceId}`;
  const row = await db.prepare(`INSERT INTO customer_drafts(id,user_id,idempotency_key,reference,booking_json,estimate_json,created_at,updated_at)
    SELECT ?,?,?,?,draft.request_json,draft.estimate_json,draft.created_at,?
    FROM booking_drafts draft JOIN visitor_sessions session ON session.token_hash=draft.session_hash
    WHERE draft.id=? AND draft.session_hash=? AND session.expires_at>?
      AND (SELECT count(*) FROM customer_drafts WHERE user_id=?)<?
    ON CONFLICT(user_id,idempotency_key) DO NOTHING RETURNING *`)
    .bind(id, owner, key, reference("D", id), now(), sourceId, workspace.hash, now(), owner, draftLimit).first<DraftRow>();
  if (row) return c.json({ draft: readDraft(row) }, 201);
  const source = await db.prepare("SELECT id FROM booking_drafts WHERE id=? AND session_hash=?").bind(sourceId, workspace.hash).first();
  if (!source) return missing(c);
  const existing = await db.prepare("SELECT * FROM customer_drafts WHERE user_id=? AND idempotency_key=?").bind(owner, key).first<DraftRow>();
  return existing ? c.json({ draft: readDraft(existing) }) : c.json({ error: "DRAFT_LIMIT_REACHED" }, 409);
});
customerWorkspace.get("/drafts/:id", async c => {
  const row = await c.env.DB!.prepare("SELECT * FROM customer_drafts WHERE id=? AND user_id=?")
    .bind(c.req.param("id"), customerId(c)).first<DraftRow>();
  return row ? c.json({ draft: readDraft(row) }) : missing(c);
});
const draftPayload = z.object({ booking: accountDraftSchema, quoteId: uuid.optional() });
customerWorkspace.post("/drafts", async c => {
  const db = c.env.DB!;
  const input = draftPayload.extend({ key: uuid }).safeParse(await json(c));
  if (!input.success) return invalid(c);
  const { booking, quoteId, key } = input.data;
  const owner = customerId(c);
  const id = crypto.randomUUID();
  const at = now();
  const snapshot = await matchingQuote(db, owner, quoteId, booking);
  const bookingJson = JSON.stringify(booking);
  const inserted = await db.prepare(`INSERT INTO customer_drafts(id,user_id,idempotency_key,reference,booking_json,estimate_json,created_at,updated_at)
    SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM customer_drafts WHERE user_id=?)<?
    ON CONFLICT(user_id,idempotency_key) DO NOTHING RETURNING *`)
    .bind(id, owner, key, reference("D", id), bookingJson, snapshot, at, at, owner, draftLimit).first<DraftRow>();
  if (inserted) return c.json({ draft: readDraft(inserted) }, 201);
  const existing = await db.prepare("SELECT * FROM customer_drafts WHERE user_id=? AND idempotency_key=?").bind(owner, key).first<DraftRow>();
  if (!existing) return c.json({ error: "DRAFT_LIMIT_REACHED" }, 409);
  return existing.booking_json === bookingJson ? c.json({ draft: readDraft(existing) }) : conflict(c);
});
customerWorkspace.put("/drafts/:id", async c => {
  const db = c.env.DB!;
  const input = draftPayload.extend({ version }).safeParse(await json(c));
  if (!input.success) return invalid(c);
  const id = c.req.param("id");
  const owner = customerId(c);
  const { booking, quoteId } = input.data;
  const snapshot = await matchingQuote(db, owner, quoteId, booking);
  const bookingJson = JSON.stringify(booking);
  const row = await db.prepare(`UPDATE customer_drafts
    SET estimate_json=CASE WHEN ? IS NOT NULL THEN ? WHEN booking_json=? THEN estimate_json ELSE NULL END,
      booking_json=?,updated_at=?,version=version+1 WHERE id=? AND user_id=? AND version=? RETURNING *`)
    .bind(snapshot, snapshot, bookingJson, bookingJson, now(), id, owner, input.data.version).first<DraftRow>();
  if (row) return c.json({ draft: readDraft(row) });
  return await db.prepare("SELECT id FROM customer_drafts WHERE id=? AND user_id=?").bind(id, owner).first() ? conflict(c) : missing(c);
});
customerWorkspace.delete("/drafts/:id", async c => {
  const db = c.env.DB!;
  const id = c.req.param("id");
  const owner = customerId(c);
  const rev = version.safeParse(Number(c.req.header("If-Match")));
  if (!rev.success) return invalid(c);
  const row = await db.prepare("DELETE FROM customer_drafts WHERE id=? AND user_id=? AND version=? RETURNING id")
    .bind(id, owner, rev.data).first();
  if (row) return c.body(null, 204);
  return await db.prepare("SELECT id FROM customer_drafts WHERE id=? AND user_id=?").bind(id, owner).first() ? conflict(c) : missing(c);
});

customerWorkspace.post("/requests", async c => {
  const db = c.env.DB!;
  const { schema, settings } = await bookingRules(db);
  const input = z.object({ booking: schema, quoteId: uuid.optional(), draftId: uuid.optional(), key: uuid }).safeParse(await json(c));
  if (!input.success) return c.json({ error: "INVALID_BOOKING" }, 422);
  const { booking, quoteId, draftId, key } = input.data;
  const owner = customerId(c);
  const bookingJson = JSON.stringify(booking);
  const existing = await db.prepare("SELECT * FROM customer_transport_requests WHERE user_id=? AND idempotency_key=?")
    .bind(owner, key).first<RequestRow>();
  if (existing) return existing.booking_json === bookingJson ? c.json({ request: readTransportRequest(existing) }) : conflict(c);
  if (!validSchedule(booking, Date.now(), settings.parameters)) return c.json({ error: "INVALID_SCHEDULE" }, 422);
  const id = crypto.randomUUID();
  const at = now();
  let snapshot = await matchingQuote(db, owner, quoteId, booking);
  if (!snapshot && draftId) {
    const draft = await db.prepare("SELECT estimate_json FROM customer_drafts WHERE id=? AND user_id=? AND booking_json=?")
      .bind(draftId, owner, bookingJson).first<{ estimate_json: string | null }>();
    snapshot = draft?.estimate_json ?? null;
  }
  if (snapshot && Date.parse(JSON.parse(snapshot).expiresAt) <= Date.now()) snapshot = null;
  await db.prepare(`INSERT INTO customer_transport_requests
    (id,user_id,idempotency_key,reference,booking_json,estimate_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(user_id,idempotency_key) DO NOTHING`)
    .bind(id, owner, key, reference("R", id), bookingJson, snapshot, at, at).run();
  const row = await db.prepare("SELECT * FROM customer_transport_requests WHERE user_id=? AND idempotency_key=?")
    .bind(owner, key).first<RequestRow>();
  if (!row || row.booking_json !== bookingJson) return conflict(c);
  return c.json({ request: readTransportRequest(row) }, row.id === id ? 201 : 200);
});
customerWorkspace.get("/requests", async c => {
  const page = paged(c);
  if (!page.success) return invalid(c);
  const result = await c.env.DB!.prepare("SELECT * FROM customer_transport_requests WHERE user_id=? ORDER BY updated_at DESC,id LIMIT ? OFFSET ?")
    .bind(customerId(c), pageSize + 1, (page.data - 1) * pageSize).all<RequestRow>();
  return c.json({ requests: result.results.slice(0, pageSize).map(readTransportRequest), hasMore: result.results.length > pageSize });
});
customerWorkspace.get("/requests/:id", async c => {
  const db = c.env.DB!;
  const row = await db.prepare("SELECT * FROM customer_transport_requests WHERE id=? AND user_id=?")
    .bind(c.req.param("id"), customerId(c)).first<RequestRow>();
  if (!row) return missing(c);
  const [events,order]=await Promise.all([readRequestEvents(db,row.id,row.version),findRequestOrder(db,row.id)]);
  return c.json({ request: readTransportRequest(row), events, order:order?orderSummary(order):null });
});

customerWorkspace.get("/orders",async c=>{
  const page=paged(c);
  if(!page.success) return invalid(c);
  const {results}=await c.env.DB!.prepare("SELECT * FROM transport_orders WHERE customer_id=? ORDER BY updated_at DESC,id LIMIT ? OFFSET ?")
    .bind(customerId(c),pageSize+1,(page.data-1)*pageSize).all<OrderRow>();
  return c.json({orders:results.slice(0,pageSize).map(orderSummary),hasMore:results.length>pageSize});
});

customerWorkspace.get("/orders/:id",async c=>{
  const db=c.env.DB!, id=c.req.param("id");
  try{
    const row=await getOrder(db,id,customerId(c));
    const [events,proofs,carrier]=await Promise.all([orderAudit(db,id),orderProofs(db,id),
      row.carrier_id?db.prepare("SELECT name FROM ops_resources WHERE id=?").bind(row.carrier_id).first<{name:string}>():null]);
    const order:CustomerOrder={...orderSummary(row),booking:orderBooking(row),terms:row.terms,nextStop:row.next_stop,
      carrierName:carrier?.name??null,events,proofs};
    return c.json({order});
  }catch(error){if(error instanceof OpsError && error.status===404)return missing(c);throw error;}
});

customerWorkspace.post("/orders/:id/confirm",async c=>{
  const db=c.env.DB!, input=z.object({version}).safeParse(await json(c));
  if(!input.success) return invalid(c);
  const rev=await revision(db);
  try{
    const row=await getOrder(db,c.req.param("id"),customerId(c));
    if(row.version!==input.data.version || row.status!=="quoted") return conflict(c);
    const at=new Date().toISOString();
    if(row.quote_expires_at<=at || row.window_end<=at)return c.json({error:"QUOTE_EXPIRED"},409);
    await changeOrder(db,rev,row,{type:"customer",id:customerId(c)},"confirm",{status:"confirmed"});
    return c.body(null,204);
  }catch(error){if(error instanceof OpsError)return c.json({error:error.code},error.status);throw error;}
});

customerWorkspace.get("/orders/:id/proofs/:proof",async c=>{
  const db=c.env.DB!;
  try{
    const row=await getOrder(db,c.req.param("id"),customerId(c));
    return await readProofFile(db,row.id,c.req.param("proof"));
  }catch(error){if(error instanceof OpsError && error.status===404)return missing(c);throw error;}
});
customerWorkspace.post("/requests/:id/actions", async c => {
  const db = c.env.DB!;
  const id = c.req.param("id");
  const owner = customerId(c);
  const input = z.discriminatedUnion("action", [
    z.object({ action: z.literal("reply"), version, message: z.string().trim().min(1).max(2000) }),
    z.object({ action: z.literal("withdraw"), version }),
  ]).safeParse(await json(c));
  if (!input.success) return invalid(c);
  if (!await db.prepare("SELECT id FROM customer_transport_requests WHERE id=? AND user_id=?").bind(id, owner).first()) return missing(c);
  const action = input.data;
  const changed = await recordRequestAction(db, {
    requestId: id, version: action.version, actorType: "customer", actorId: owner,
    status: action.action === "withdraw" ? "withdrawn" : "pending", message: action.action === "reply" ? action.message : "",
  });
  return changed ? c.body(null, 204) : conflict(c);
});

customerWorkspace.get("/addresses", async c => {
  const rows = await c.env.DB!.prepare("SELECT * FROM customer_addresses WHERE user_id=? ORDER BY updated_at DESC,id")
    .bind(customerId(c)).all<AddressRow>();
  return c.json({ addresses: rows.results.map(readAddress) });
});
customerWorkspace.on(["POST", "PUT"], ["/addresses", "/addresses/:id"], async c => {
  const editing = c.req.method === "PUT";
  if (editing !== Boolean(c.req.param("id"))) return missing(c);
  const db = c.env.DB!;
  const { countries } = configuredSettings(await publishedConfigs(db));
  const input = z.object({
    label: z.string().trim().min(1).max(60),
    stop: createStopSchema(countries).refine(stop => stop.address.length > 0),
    version: version.optional(),
  }).safeParse(await json(c));
  if (!input.success) return invalid(c);
  const { label, stop } = input.data;
  const owner = customerId(c);
  const id = editing ? c.req.param("id")! : crypto.randomUUID();
  if (!editing) {
    const row = await db.prepare(`INSERT INTO customer_addresses(id,user_id,label,stop_json,updated_at)
      SELECT ?,?,?,?,? WHERE (SELECT count(*) FROM customer_addresses WHERE user_id=?)<50 RETURNING *`)
      .bind(id, owner, label, JSON.stringify(stop), now(), owner).first<AddressRow>();
    return row ? c.json({ address: readAddress(row) }, 201) : c.json({ error: "ADDRESS_LIMIT_REACHED" }, 409);
  }
  if (!input.data.version) return invalid(c);
  const row = await db.prepare("UPDATE customer_addresses SET label=?,stop_json=?,updated_at=?,version=version+1 WHERE id=? AND user_id=? AND version=? RETURNING *")
    .bind(label, JSON.stringify(stop), now(), id, owner, input.data.version).first<AddressRow>();
  if (row) return c.json({ address: readAddress(row) });
  return await db.prepare("SELECT id FROM customer_addresses WHERE id=? AND user_id=?").bind(id, owner).first() ? conflict(c) : missing(c);
});
customerWorkspace.delete("/addresses/:id", async c => {
  const db = c.env.DB!;
  const id = c.req.param("id");
  const owner = customerId(c);
  const rev = version.safeParse(Number(c.req.header("If-Match")));
  if (!rev.success) return invalid(c);
  if (await db.prepare("DELETE FROM customer_addresses WHERE id=? AND user_id=? AND version=? RETURNING id").bind(id, owner, rev.data).first()) {
    return c.body(null, 204);
  }
  return await db.prepare("SELECT id FROM customer_addresses WHERE id=? AND user_id=?").bind(id, owner).first() ? conflict(c) : missing(c);
});
