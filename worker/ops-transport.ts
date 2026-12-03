import { Hono } from "hono";
import { z } from "zod";
import { stopAddressTypeLabels } from "../shared/booking";
import { formatStopLocation } from "../shared/locations";
import { requestStatuses, requestStatusText } from "../shared/customer-workspace";
import { actor, db, pageNumber, requirePermission, value, view, type OpsEnv } from "./ops-context";
import { readRequestEvents, readTransportRequest, recordRequestAction, type RequestRow } from "./customer-request-store";
import { configuredSettings, publishedConfigs } from "./public-config";
import { OpsError } from "./ops-store";
import { field, form, h, hidden, label, link, page, pagination, panel, select, submit, table, t } from "./ops-view";
import { findRequestOrder } from "./transport-order-store";

export const transportRoutes = new Hono<OpsEnv>();
const path = "/ops/transport-requests";
type AdminRow = RequestRow & { email: string; display_name: string | null; phone_e164: string | null };
const query = `SELECT r.*,u.email,u.display_name,u.phone_e164
  FROM customer_transport_requests r JOIN users u ON u.id=r.user_id`;

transportRoutes.get(path, async c => {
  requirePermission(c, "transport:manage");
  const v = view(c);
  const status = z.union([z.enum(requestStatuses), z.literal("")]).parse(c.req.query("status") ?? "");
  const num = pageNumber(c);
  const result = await db(c).prepare(`${query} WHERE (?='' OR r.status=?)
    ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'needs_info' THEN 1 ELSE 2 END,r.updated_at DESC,r.id
    LIMIT 26 OFFSET ?`).bind(status, status, (num - 1) * 25).all<AdminRow>();
  const { countries } = configuredSettings(await publishedConfigs(db(c)));
  const rows = result.results.slice(0, 25).map(row => {
    const item = readTransportRequest(row);
    const route = [item.booking.pickup, ...item.booking.dropoffs].map(stop => formatStopLocation({
      countryCode: stop.countryCode, city: stop.city,
    }, v.lang, countries)).join(" → ");
    return [link(`${path}/${row.id}`, row.reference), h(row.display_name || row.email), h(route),
      h(label(v, item.booking.vehicleId)), h(requestStatusText[row.status][v.lang]), h(row.updated_at)];
  });
  const filter = `<form method="get" action="${path}" class="toolbar">${select(v, "status", ["状态", "Status"],
    requestStatuses.map(id => ({ id, name: requestStatusText[id][v.lang] })), status, ["全部状态", "All statuses"])}
    ${submit(v, ["筛选", "Filter"])}</form>`;
  const content = filter + table(v, [["需求编号","Reference"],["客户","Customer"],["路线","Route"],["车型","Vehicle"],
    ["状态","Status"],["最近更新","Last updated"]], rows) + pagination(v, `${path}?status=${status}`, num, result.results.length > 25);
  return c.html(page(v, "transport-requests", t(v, ["运输需求","Transport requests"]), panel(t(v, ["受理队列","Request queue"]), content)));
});

transportRoutes.get(`${path}/:id`, async c => {
  requirePermission(c, "transport:manage");
  const v = view(c);
  const database = db(c);
  const row = await database.prepare(`${query} WHERE r.id=?`).bind(c.req.param("id")).first<AdminRow>();
  if (!row) throw new OpsError("NOT_FOUND", 404);
  const item = readTransportRequest(row);
  const { booking, estimate } = item;
  const order=await findRequestOrder(database,row.id);
  const orderAction=order ? link(`/ops/orders/${order.id}`,t(v,["查看订单","View order"]),"button-link")
    : row.status!=="withdrawn" ? link(`/ops/order-quotes/${row.id}`,t(v,["发出正式报价","Create formal quote"]),"button-link") : "";
  const { countries } = configuredSettings(await publishedConfigs(database));
  const pairs: [string, unknown][] = [
    [t(v, ["客户","Customer"]), [row.display_name, row.email, row.phone_e164].filter(Boolean).join(" · ")],
    [t(v, ["状态","Status"]), requestStatusText[row.status][v.lang]],
    [t(v, ["提交时间","Submitted"]), item.createdAt],
    ...[booking.pickup, ...booking.dropoffs].map((stop, index): [string, string] => [
      index === 0 ? t(v, ["提货点","Pickup"]) : `${t(v, ["送达点","Drop-off"])} ${index}`,
      [formatStopLocation(stop, v.lang, countries), stop.addressType && stopAddressTypeLabels[stop.addressType][v.lang],
        stop.contactName, stop.phone, stop.notes].filter(Boolean).join(" · "),
    ]),
    [t(v, ["车型与里程","Vehicle and distance"]), `${label(v, booking.vehicleId)} · ${booking.distanceKm} km`],
    [t(v, ["货物","Cargo"]), `${booking.cargo.description} · ${booking.cargo.quantity} × · ${booking.cargo.totalWeightKg} kg · ${booking.cargo.totalVolumeM3} m³`],
    [t(v, ["最大单件尺寸","Largest item"]), [booking.cargo.lengthCm, booking.cargo.widthCm, booking.cargo.heightCm].join(" × ") + " cm"],
    [t(v, ["预约时间","Pickup time"]), booking.scheduledAt ?? t(v, ["尽快安排","As soon as available"])],
    [t(v, ["要求","Requirements"]), [
      booking.cargo.fragile && t(v, ["易碎","Fragile"]),
      booking.cargo.hazardous && t(v, ["危险品","Hazardous goods"]),
      booking.loadingHelp && t(v, ["装卸协助","Loading help"]),
      booking.helper && t(v, ["额外搬运人员","Additional helper"]),
      booking.priority && t(v, ["优先匹配","Priority matching"]),
      booking.notes,
    ].filter(Boolean).join(" · ") || "—"],
    [t(v, ["提交时的估价","Estimate at submission"]), estimate
      ? `${estimate.currency} ${estimate.total.toFixed(2)} · ${estimate.quoteMode === "fixed-route" ? t(v, ["固定线路价","Fixed route"]) : t(v, ["测试估价","Test estimate"])}`
      : t(v, ["暂无估价","No estimate"])],
  ];
  const details = `<dl class="detail">${pairs.map(([name, data]) => `<dt>${h(name)}</dt><dd>${h(data)}</dd>`).join("")}</dl>`;
  const events = await readRequestEvents(database, row.id, row.version);
  const messages = table(v, [["时间","Time"],["来源","From"],["状态","Status"],["消息","Message"]],
    events.map(event => [h(event.createdAt), h(t(v, event.actor === "staff" ? ["运营","Operations"] : ["客户","Customer"])),
      h(requestStatusText[event.status][v.lang]), `<div class="audit-json">${h(event.message || "—")}</div>`]));
  const reply = row.status === "withdrawn" ? "" : panel(t(v, ["给客户留言","Message the customer"]),
    form(v, `${path}/${row.id}/reply`, hidden("version", row.version) +
      field(v, { key: "message", label: ["客户可见消息","Message visible to the customer"], type: "textarea", max: 2000, required: true }) +
      submit(v, ["要求补充资料","Request more information"], "status", "needs_info") + " " +
      submit(v, ["发送回复","Send reply"], "status", "answered")));
  return c.html(page(v, "transport-requests", row.reference, panel(t(v, ["运输资料","Transport details"]), details) +
    panel(t(v, ["往来记录","Conversation"]), messages) + reply, "", orderAction+" "+link(path, t(v, ["返回运输需求","Back to requests"]), "button-link")));
});

transportRoutes.post(`${path}/:id/reply`, async c => {
  requirePermission(c, "transport:manage");
  const input = z.object({ version: z.coerce.number().int().positive(), status: z.enum(["needs_info","answered"]),
    message: z.string().trim().min(1).max(2000) }).parse({
    version: value(c, "version"), status: value(c, "status"), message: value(c, "message"),
  });
  const id = z.string().uuid().parse(c.req.param("id"));
  const changed = await recordRequestAction(db(c), {
    requestId: id, actorType: "staff", actorId: actor(c).id, ...input,
  });
  if (!changed) throw new OpsError("VERSION_CONFLICT", 409);
  return c.redirect(`${path}/${id}`, 303);
});
