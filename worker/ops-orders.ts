import { Hono } from "hono";
import { z } from "zod";
import { restoreBookingLocations } from "../shared/booking";
import { formatStopLocation, type Country } from "../shared/locations";
import { orderActionText, orderCurrencies, orderStatuses, orderStatusText, shipmentTypes, type OrderStatus } from "../shared/transport-orders";
import { db, pageNumber, reason, requirePermission, value, view, type OpsContext, type OpsEnv } from "./ops-context";
import type { RequestRow } from "./customer-request-store";
import { checkVersion, getResource, OpsError } from "./ops-store";
import { configuredSettings, publishedConfigs } from "./public-config";
import { field, form, h, hidden, label, link, page, pagination, panel, reasonField, select, submit, t, table, type FormView } from "./ops-view";
import { changeOrder, findRequestOrder, getOrder, operational, orderAudit, orderBooking, orderProofs, prePickup, readProofFile,
  requireState, unassigned, writeQuote, type OrderActor, type OrderRow } from "./transport-order-store";

export const orderRoutes = new Hono<OpsEnv>();
const base = "/ops/orders";
const quoteBase = "/ops/order-quotes";
const author = (c:OpsContext):OrderActor => ({type:"staff",id:c.get("session").user_id});
export const orderState = (v:FormView,status:OrderStatus) =>
  `<span class="badge ${h(status)}">${h(orderStatusText[status][v.lang])}</span>`;
export const orderMoney = (row:OrderRow) => `${row.currency} ${(row.amount_minor/100).toFixed(2)}`;
const stopNames = (v:FormView,row:OrderRow,countries:readonly Country[])=>{
  const booking=orderBooking(row);
  return [booking.pickup,...booking.dropoffs].map(stop=>formatStopLocation({countryCode:stop.countryCode,city:stop.city},v.lang,countries)).join(" → ");
};
const utc = (value:string) => `${value.slice(0,16).replace("T"," ")} UTC`;
async function requestForQuote(c:OpsContext) {
  requirePermission(c,"transport:manage");
  const row=await db(c).prepare("SELECT * FROM customer_transport_requests WHERE id=?").bind(c.req.param("id")).first<RequestRow>();
  if(!row) throw new OpsError("NOT_FOUND",404);
  if(row.status==="withdrawn") throw new OpsError("INVALID_TRANSITION",409);
  return row;
}
function utcField(v:FormView,name:string,caption:[string,string],current?:string) {
  return `<label class="field"><span>${h(t(v,caption))} (UTC)</span>
    <input type="datetime-local" name="${name}" value="${h(current?.slice(0,16))}" required></label>`;
}
function parseUtc(value:string) {
  const input=z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/).parse(value);
  const date=new Date(input+"Z");
  if(!Number.isFinite(date.getTime()) || date.toISOString().slice(0,16)!==input) throw new OpsError("INVALID_INPUT");
  return date.toISOString();
}

orderRoutes.get(`${quoteBase}/:id`,async c=>{
  const request=await requestForQuote(c),v=view(c);
  const existing=await findRequestOrder(db(c),request.id);
  if(existing && existing.status!=="quoted") return c.redirect(`${base}/${existing.id}`,303);
  const booking=existing ? orderBooking(existing) : restoreBookingLocations(JSON.parse(request.booking_json));
  const {countries}=configuredSettings(await publishedConfigs(db(c)));
  const stops=[booking.pickup,...booking.dropoffs].map((stop,i)=>
    `<fieldset><legend>${h(i===0?t(v,["取货点","Pickup"]):t(v,["送达点","Drop-off"])+` ${i}`)} · ${h(formatStopLocation({countryCode:stop.countryCode,city:stop.city},v.lang,countries))}</legend>
      ${field(v,{key:`address${i}`,label:["详细地址","Street and building"],required:true,max:240},stop.address)}
      ${field(v,{key:`contact${i}`,label:["联系人","Contact"],required:true,max:80},stop.contactName)}
      ${field(v,{key:`phone${i}`,label:["电话","Phone"],required:true,max:30},stop.phone)}
    </fieldset>`).join("");
  const formHtml=form(v,`${quoteBase}/${request.id}`,hidden("version",existing?.version??0)
    + field(v,{key:"amount",label:["正式运费","Confirmed freight charge"],type:"number",min:0.01,max:1000000,required:true},existing?(existing.amount_minor/100).toFixed(2):undefined)
    + field(v,{key:"currency",label:["币种","Currency"],type:"select",options:orderCurrencies,required:true},existing?.currency??"EUR")
    + select(v,"shipment",["运输类型","Shipment type"],[{id:"ftl",name:t(v,["整车","Full truckload"])},{id:"ltl",name:t(v,["单票零担","Single LTL shipment"])}],existing?.shipment??"ftl")
    + utcField(v,"quote_expiry",["报价有效至","Quote valid until"],existing?.quote_expires_at)
    + utcField(v,"window_start",["预计开始","Scheduled start"],existing?.window_start??booking.scheduledAt??undefined)
    + utcField(v,"window_end",["预计结束","Scheduled end"],existing?.window_end)
    + field(v,{key:"terms",label:["费用包含范围与服务约定","Included charges and service terms"],type:"textarea",required:true,max:1200},existing?.terms)
    + stops+submit(v,["发给客户确认","Send for customer confirmation"]));
  return c.html(page(v,"orders",t(v,["正式报价","Formal quote"]),panel(request.reference,formHtml)));
});

orderRoutes.post(`${quoteBase}/:id`,async c=>{
  const request=await requestForQuote(c),database=db(c);
  const existing=await findRequestOrder(database,request.id);
  const raw=z.string().regex(/^\d{1,7}(?:\.\d{1,2})?$/).parse(value(c,"amount"));
  const [units,cents=""]=raw.split(".");
  const amount=z.number().int().min(1).max(100000000).parse(Number(units)*100+Number(cents.padEnd(2,"0")));
  const start=parseUtc(value(c,"window_start")),end=parseUtc(value(c,"window_end")),expiry=parseUtc(value(c,"quote_expiry"));
  const now=new Date().toISOString();
  if(start>=end || end<=now || expiry<=now || expiry>end) throw new OpsError("ORDER_QUOTE_TIMES");
  const original=existing ? orderBooking(existing) : restoreBookingLocations(JSON.parse(request.booking_json));
  const stops=[original.pickup,...original.dropoffs].map((stop,i)=>({...stop,
    address:z.string().trim().min(2).max(240).parse(value(c,`address${i}`)),
    contactName:z.string().trim().min(1).max(80).parse(value(c,`contact${i}`)),
    phone:z.string().trim().min(3).max(30).regex(/^[+\d ()-]+$/).parse(value(c,`phone${i}`)),
  }));
  const id=await writeQuote(database,c.get("revision"),author(c),request.id,{...original,pickup:stops[0],dropoffs:stops.slice(1)},{
    amount_minor:amount,currency:z.enum(orderCurrencies).parse(value(c,"currency")),
    shipment:z.enum(shipmentTypes).parse(value(c,"shipment")),
    terms:z.string().trim().min(2).max(1200).parse(value(c,"terms")),
    window_start:start,window_end:end,quote_expires_at:expiry,
  },existing,z.coerce.number().int().nonnegative().parse(value(c,"version")));
  return c.redirect(`${base}/${id}`,303);
});

orderRoutes.get(base,async c=>{
  requirePermission(c,"transport:manage");
  const v=view(c),num=pageNumber(c);
  const state=z.union([z.enum(orderStatuses),z.literal("")]).parse(c.req.query("status")??"");
  const {results}=await db(c).prepare(`SELECT * FROM transport_orders WHERE (?='' OR status=?) ORDER BY updated_at DESC,id LIMIT 26 OFFSET ?`)
    .bind(state,state,(num-1)*25).all<OrderRow>();
  const {countries}=configuredSettings(await publishedConfigs(db(c)));
  const filter=`<form class="toolbar" method="get">${select(v,"status",["状态","Status"],orderStatuses.map(id=>({id,name:orderStatusText[id][v.lang]})),state,["全部状态","All statuses"])}${submit(v,["筛选","Filter"])}</form>`;
  const rows=results.slice(0,25).map(row=>[link(`${base}/${row.id}`,row.reference),h(stopNames(v,row,countries)),h(orderMoney(row)),
    orderState(v,row.status)+(row.exception?` · ${h(t(v,["有异常","Open issue"]))}`:""),h(utc(row.window_start))]);
  return c.html(page(v,"orders",t(v,["订单管理","Orders"]),panel(t(v,["订单列表","Order list"]),filter
    +table(v,[["订单号","Reference"],["路线","Route"],["金额","Amount"],["状态","Status"],["预约开始","Scheduled start"]],rows)
    +pagination(v,`${base}?status=${state}`,num,results.length>25))));
});

orderRoutes.get(`${base}/:id`,async c=>{
  requirePermission(c,"transport:manage");
  const database=db(c), v=view(c), row=await getOrder(database,c.req.param("id")),booking=orderBooking(row),id=row.id;
  const [audit,proofs,carrier,driver,vehicle]=await Promise.all([orderAudit(database,id,true),orderProofs(database,id),
    row.carrier_id?getResource(database,row.carrier_id):null,row.driver_id?getResource(database,row.driver_id):null,row.vehicle_id?getResource(database,row.vehicle_id):null]);
  const {countries}=configuredSettings(await publishedConfigs(database));
  const details:[string,string][]=[
    [t(v,["路线","Route"]),stopNames(v,row,countries)],
    [t(v,["正式运费","Freight charge"]),orderMoney(row)],
    [t(v,["报价有效期","Quote expires"]),utc(row.quote_expires_at)],
    [t(v,["服务约定","Service terms"]),row.terms],
    [t(v,["运输时段","Transport window"]),`${utc(row.window_start)} → ${utc(row.window_end)}`],
    [t(v,["货物及车型","Cargo and vehicle class"]),`${booking.cargo.description} · ${label(v,booking.vehicleId)}`],
    [t(v,["承运方","Carrier"]),carrier?.name??"—"],[t(v,["司机","Driver"]),driver?.name??"—"],[t(v,["车辆","Vehicle"]),vehicle?.name??"—"],
  ];
  if(row.exception) details.push([t(v,["待处理异常","Open issue"]),row.exception]);
  const info=panel(t(v,["订单详情","Order details"]),`<dl class="detail">${details.map(([key,val])=>`<dt>${h(key)}</dt><dd>${h(val)}</dd>`).join("")}</dl>`,orderState(v,row.status));
  let actions="";
  if(row.status==="quoted") actions+=`<div class="pad">${link(`${quoteBase}/${row.request_id}`,t(v,["修改正式报价","Revise formal quote"]),"button-link")}</div>`;
  if(row.status==="confirmed") {
    const fleets=(await database.prepare("SELECT id,name FROM ops_resources WHERE kind='fleet' AND status='approved' ORDER BY name,id").all<{id:string;name:string}>()).results;
    const hazard=booking.cargo.hazardous?`<p class="notice">${h(t(v,["危险品订单须人工核实本票承运资质，并指定已核实的车队。","Verify shipment-specific qualifications and select the vetted fleet for hazardous goods."]))}</p>
      ${field(v,{key:"hazard_reviewed",label:["已核实指定车队的本票承运资质","I verified the selected fleet for this shipment"],type:"checkbox"})}`:"";
    actions+=form(v,`${base}/${id}/actions`,hidden("version",row.version)+hazard
      +select(v,"target_fleet",["发布范围","Publish to"],fleets,"",["全部符合条件的承运方","All eligible carriers"])
      +reasonField(v)+submit(v,["发布订单","Publish order"],"action","publish"));
  }
  const controls:[string,[string,string]][]=[];
  if(row.exception && !["cancelled","delivered"].includes(row.status)) controls.push(["resolve",["关闭异常","Resolve issue"]]);
  if(prePickup.includes(row.status as typeof prePickup[number]) && row.carrier_id) controls.push(["release",["退回待接单","Return to pool"]]);
  if(["quoted","confirmed",...prePickup].includes(row.status)) controls.push(["cancel",["取消订单","Cancel order"]]);
  if(controls.length) actions+=form(v,`${base}/${id}/actions`,hidden("version",row.version)+reasonField(v)
    +controls.map(([action,caption])=>submit(v,caption,"action",action)).join(" "));
  const history=table(v,[["操作","Action"],["状态","Status"],["说明","Note"],["时间","Time"]],audit.map(event=>[
    h(orderActionText[event.action]?.[v.lang]??event.action),orderState(v,event.status),h(event.message),h(utc(event.created_at))]));
  const signed=table(v,[["站点","Stop"],["签收人","Recipient"],["备注","Note"],["附件","File"]],proofs.map(proof=>[
    h(proof.stop_number),h(proof.recipient),h(proof.note),proof.filename?link(`${base}/${id}/proofs/${proof.id}`,proof.filename):"—"]));
  return c.html(page(v,"orders",row.reference,info
    +(actions?panel(t(v,["运营操作","Operations"]),actions):"")
    +panel(t(v,["签收记录","Delivery proof"]),signed)+panel(t(v,["订单时间线","Timeline"]),history),"",
    link(`/ops/transport-requests/${row.request_id}`,t(v,["查看原运输需求","View original request"]),"button-link")));
});

orderRoutes.get(`${base}/:id/proofs/:proofId`,async c=>{
  requirePermission(c,"transport:manage");
  return readProofFile(db(c),c.req.param("id"),c.req.param("proofId"));
});

orderRoutes.post(`${base}/:id/actions`,async c=>{
  requirePermission(c,"transport:manage");
  const database=db(c),row=await getOrder(database,c.req.param("id")),why=reason(c);
  checkVersion(row,value(c,"version"));
  const action=z.enum(["publish","release","resolve","cancel"]).parse(value(c,"action"));
  const change=(patch:Parameters<typeof changeOrder>[5])=>changeOrder(database,c.get("revision"),row,author(c),action,patch,why);
  switch(action){
    case "publish":{
      requireState(row,["confirmed"]);operational(row);
      const target=value(c,"target_fleet")||null;
      if(target) {
        const fleet=await getResource(database,target);
        if(fleet.kind!=="fleet" || fleet.status!=="approved") throw new OpsError("ORDER_CAPACITY",409);
      }
      if(orderBooking(row).cargo.hazardous && (!target || value(c,"hazard_reviewed")!=="on")) throw new OpsError("ORDER_HAZARD_REVIEW");
      await change({status:"open",target_fleet_id:target});break;
    }
    case "release":
      requireState(row,prePickup);operational(row);
      if(!row.carrier_id) throw new OpsError("INVALID_TRANSITION",409);
      await change({status:"open",...unassigned});break;
    case "resolve":
      if(!row.exception || ["cancelled","delivered"].includes(row.status)) throw new OpsError("INVALID_TRANSITION",409);
      await change({exception:null});break;
    case "cancel":
      requireState(row,["quoted","confirmed",...prePickup]);
      await change({status:"cancelled",assignment_expires_at:null,exception:null});break;
  }
  return c.redirect(`${base}/${row.id}`,303);
});
