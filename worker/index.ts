import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { quoteRequestSchema } from "../shared/pricing";
import { partnerOrigins, type PartnerKind } from "../shared/partner-domains";
import { configuredSettings, publishedConfigs, configuredVehicles, publishedRouteQuote, publishedVehicleReferences, quoteWithConfig } from "./public-config";
import { drafts, expireDrafts, type DraftBindings } from "./drafts";
import { customerAuth, expireCustomerAuth } from "./customer-auth";
import { customerWorkspace } from "./customer-workspace";
import { partnerPortal } from "./partner-portals";
import { expirePartnerSessions } from "./partner-auth";

type Bindings = DraftBindings;

const app = new Hono<{ Bindings: Bindings }>();

app.use("/api/*", secureHeaders());
app.route("/api/drafts", drafts);
app.route("/api/customer", customerAuth);
app.route("/api/account", customerWorkspace);
function legacyPartner(kind: PartnerKind) {
  const prefix = `/${kind}` as const;
  const legacy = new Hono<{ Bindings: Bindings }>();
  legacy.use("*", async (c,next) => {
    if (c.env.ENVIRONMENT !== "production") return next();
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      c.header("Allow", "GET, HEAD");
      return c.json({ error: "PARTNER_PORTAL_MOVED", url: partnerOrigins[kind] }, 405);
    }
    const original = new URL(c.req.url);
    const destination = new URL(partnerOrigins[kind]);
    destination.pathname = original.pathname.slice(prefix.length) || "/";
    destination.search = original.search;
    return c.redirect(destination.href, 302);
  });
  legacy.route("/", partnerPortal(kind, prefix));
  return legacy;
}
app.route("/driver", legacyPartner("driver"));
app.route("/fleet", legacyPartner("fleet"));

app.get("/api/health", async (context) => {
  if (context.env.DB) await context.env.DB.prepare("SELECT 1 FROM visitor_sessions LIMIT 1").all();
  return context.json({
    ok: true,
    service: "moviloq",
    environment: context.env.ENVIRONMENT ?? "development",
    timestamp: new Date().toISOString(),
    storage: context.env.DB ? "ready" : "unconfigured"
  });
});

app.get("/api/settings", async c => { c.header("Cache-Control","no-store"); return c.json(configuredSettings(await publishedConfigs(c.env?.DB))); });
app.get("/api/vehicles", async c => {
  c.header("Cache-Control","no-store");
  const [configs,references]=await Promise.all([publishedConfigs(c.env?.DB),publishedVehicleReferences(c.env?.DB)]);
  return c.json({ vehicles: Object.values(configuredVehicles(configs)), references });
});
app.get("/api/content", async c => {
  const configs = await publishedConfigs(c.env?.DB);
  return c.json({ items: [...configs.values()].filter(row => row.kind === "content").map(row => ({ id: row.scope, ...JSON.parse(row.data_json) })).filter(item => item.enabled) });
});

app.post("/api/quotes", async (context) => {
  const body: unknown = await context.req.json().catch(() => null);
  const parsed = quoteRequestSchema.safeParse(body);

  if (!parsed.success) {
    return context.json(
      {
        error: "INVALID_QUOTE_REQUEST",
        message: "The quote request contains invalid values.",
        issues: parsed.error.issues
      },
      422
    );
  }

  try {
    const [configs,routeQuote]=await Promise.all([publishedConfigs(context.env?.DB),publishedRouteQuote(context.env?.DB,parsed.data)]);
    return context.json({ quote: quoteWithConfig(parsed.data,configs,routeQuote) });
  }
  catch (error) {
    if (error instanceof Error && ["SERVICE_UNAVAILABLE", "VEHICLE_UNAVAILABLE", "BOOKING_LIMIT_EXCEEDED", "ROUTE_QUOTE_UNAVAILABLE"].includes(error.message)) return context.json({ error: error.message }, 422);
    throw error;
  }
});

app.notFound((context) => {
  if (context.req.path.startsWith("/api/")) {
    return context.json({ error: "NOT_FOUND", message: "API route not found." }, 404);
  }

  return context.text("Not found", 404);
});

app.onError((error, context) => {
  console.error("Unhandled worker error", error);
  return context.json({ error: "INTERNAL_ERROR", message: "Something went wrong." }, 500);
});

export { app };
export default {
  fetch: app.fetch,
  scheduled: (_event: ScheduledController, env: Bindings, ctx: ExecutionContext) => {
    ctx.waitUntil(expireDrafts(env));
    ctx.waitUntil(expireCustomerAuth(env));
    ctx.waitUntil(expirePartnerSessions(env.DB));
  },
};
