import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { PartnerKind } from "../shared/partner-domains";
import { formatStopLocation } from "../shared/locations";
import { orderActionText, orderStatusText } from "../shared/transport-orders";
import type { ResourceRow } from "../shared/operations";
import type { PartnerEnv } from "./partner-portals";
import { checkVersion, OpsError } from "./ops-store";
import { configuredSettings, publishedConfigs } from "./public-config";
import { field, h, hidden, label, link, pagination, panel, select, t, table } from "./ops-view";
import { partnerForm, partnerPage } from "./partner-view";
import { dialogLink } from "./partner-dialog";
import { availablePairs, requirePair, transportCapacity } from "./transport-capacity";
import { changeOrder, getOrder, operational, orderAudit, orderBooking, orderProofs, orderSummary, parseOrderProof,
  prePickup, readProofFile, requireState, unassigned, unassignedDriver, type OrderActor, type OrderRow } from "./transport-order-store";

type Portal = Context<PartnerEnv>;
const actions = z.enum(["accept","assign","approve_assignment","decline","release","arrive","pickup","sign","issue"]);
type Action = z.infer<typeof actions>;
const db = (c:Portal)=>c.env.DB!;
const wantsJson = (c:Portal)=>c.req.header("Accept")==="application/json";
const fieldValue = (c:Portal,key:string) => {
  const field=c.get("body")[key];
  return typeof field==="string"?field:"";
};
const actor = (self:ResourceRow):OrderActor => ({id:self.id,type:self.kind==="fleet"?"fleet":"driver"});
const isCarrier = (self:ResourceRow,row:OrderRow) => row.carrier_id===self.id && row.carrier_kind===self.kind;
const isDriver = (self:ResourceRow,row:OrderRow) => self.kind==="driver" && row.driver_id===self.id
  && self.fleet_id===(row.carrier_kind==="fleet"?row.carrier_id:null);
const canBrowse = (self:ResourceRow) => self.kind==="fleet" || !self.fleet_id;
const eligibleTarget = (self:ResourceRow,row:OrderRow) => canBrowse(self) && (!row.target_fleet_id || row.target_fleet_id===self.id);
const utc = (value:string) => `${value.slice(0,16).replace("T"," ")} UTC`;
const finished = (row:OrderRow)=>["delivered","cancelled"].includes(row.status);

export function partnerOrderRoutes(kind:PartnerKind,root:string) {
  const routes=new Hono<PartnerEnv>();
  const orders=root+"/orders", pool=root+"/order-pool";
  const detail=(id:string)=>`${orders}/${id}`;
  routes.use("/orders/*",async(c,next)=>{
    if(c.get("self").status==="suspended")throw new OpsError("FORBIDDEN",403);
    await next();
  });
  routes.use("/order-pool",async(c,next)=>{
    const self=c.get("self");
    if(!canBrowse(self) || self.status==="suspended")throw new OpsError("FORBIDDEN",403);
    await next();
  });

  function title(c:Portal,action:Action) {
    const v=c.get("v");
    if(action==="sign")return t(v,["登记签收","Record delivery"]);
    return orderActionText[action][v.lang];
  }
  function viewer(self:ResourceRow,row:OrderRow) {
    return {
      carrier:isCarrier(self,row), driver:isDriver(self,row),
      privateDetails:isCarrier(self,row) || (isDriver(self,row) && row.status!=="awaiting_driver"),
    };
  }
  async function visible(c:Portal,id:string) {
    const self=c.get("self"), row=await getOrder(db(c),id);
    const scope=viewer(self,row);
    if(scope.carrier || scope.driver)return {row,scope};
    if(row.status!=="open" || !eligibleTarget(self,row) || row.window_end<=new Date().toISOString() || row.exception
      || availablePairs(await transportCapacity(db(c),self),row).length===0) throw new OpsError("NOT_FOUND",404);
    return {row,scope};
  }

  function actionAllowed(self:ResourceRow,row:OrderRow,action:Action) {
    const {carrier,driver}=viewer(self,row);
    switch(action){
      case "accept": return row.status==="open" && eligibleTarget(self,row);
      case "assign": return self.kind==="fleet" && carrier && ["awaiting_dispatch","awaiting_driver","awaiting_pickup"].includes(row.status);
      case "approve_assignment":
      case "decline": return driver && row.status==="awaiting_driver";
      case "release": return carrier && prePickup.includes(row.status as typeof prePickup[number]);
      case "arrive": return driver && row.status==="awaiting_pickup";
      case "pickup": return driver && row.status==="at_pickup";
      case "sign": return driver && row.status==="in_transit";
      case "issue": return (driver || carrier) && !row.exception && !finished(row);
    }
  }
  function checkAction(self:ResourceRow,row:OrderRow,action:Action) {
    if(!actionAllowed(self,row,action))throw new OpsError("INVALID_TRANSITION",409);
    if(["accept","assign","approve_assignment","release"].includes(action))operational(row);
    if(["arrive","pickup","sign"].includes(action) && row.exception)throw new OpsError("ORDER_EXCEPTION",409);
    if(action==="approve_assignment" && (!row.assignment_expires_at || row.assignment_expires_at<=new Date().toISOString()))throw new OpsError("ORDER_ASSIGNMENT_EXPIRED",409);
  }
  async function list(c:Portal,open:boolean) {
    const v=c.get("v"),self=c.get("self"),store=db(c);
    if(self.status==="suspended")throw new OpsError("FORBIDDEN",403);
    const page=z.coerce.number().int().min(1).max(10000).parse(c.req.query("page")??1);
    const sql=open ? `status='open' AND exception IS NULL AND window_end>? AND (target_fleet_id IS NULL OR target_fleet_id=?)`
      : "(carrier_id=? OR (driver_id=? AND (carrier_kind='driver' OR carrier_id=?)))";
    const params=open?[new Date().toISOString(),self.id]:[self.id,self.id,self.fleet_id];
    const [entries,capacity,configs]=await Promise.all([
      store.prepare(`SELECT * FROM transport_orders WHERE ${sql} ORDER BY updated_at DESC,id LIMIT 26 OFFSET ?`)
        .bind(...params,(page-1)*25).all<OrderRow>(),
      open?transportCapacity(store,self):null,
      publishedConfigs(store),
    ]);
    const {countries}=configuredSettings(configs);
    const rows=entries.results.slice(0,25).filter(row=>!open || availablePairs(capacity,row).length>0).map(row=>{
      const item=orderSummary(row);
      return [link(detail(row.id),row.reference),h(item.route.map(stop=>formatStopLocation(stop,v.lang,countries)).join(" → ")),
        h(`${row.currency} ${(row.amount_minor/100).toFixed(2)}`),h(orderStatusText[row.status][v.lang]),h(utc(row.window_start))];
    });
    const heading=open?t(v,["可接订单","Available orders"]):t(v,self.fleet_id?["我的任务","My assignments"]:["我的订单","My orders"]);
    const content= open && !capacity ? `<div class="notice">${h(t(v,["资质、证件和车辆审核就绪后可接单。","Approved qualifications, documents and vehicles are required to accept orders."]))}</div>` : "";
    return c.html(partnerPage(v,kind,heading,content+`<section class="panel">${table(v,[["订单号","Reference"],["路线","Route"],["运费","Freight"],["状态","Status"],["预约开始","Scheduled start"]],rows,["此页暂无符合条件的订单。","No eligible orders on this page."])}${pagination(v,open?pool:orders,page,entries.results.length>25)}</section>`,{
      email:c.get("account").email,section:open?"/order-pool":"/orders",
    }));
  }
  routes.get("/order-pool",c=>list(c,true));
  routes.get("/orders",c=>list(c,false));

  routes.get("/orders/:id",async c=>{
    const {row,scope}=await visible(c,c.req.param("id")),v=c.get("v"),self=c.get("self"),booking=orderBooking(row);
    const [configs,events,proofs,names]=await Promise.all([
      publishedConfigs(db(c)),scope.privateDetails?orderAudit(db(c),row.id):[],
      scope.privateDetails?orderProofs(db(c),row.id):[],
      scope.privateDetails?db(c).prepare("SELECT id,name FROM ops_resources WHERE id IN (?,?,?)").bind(row.carrier_id,row.driver_id,row.vehicle_id).all<{id:string;name:string}>():null,
    ]);
    const {countries}=configuredSettings(configs);
    const name=(id:string|null)=>names?.results.find(entry=>entry.id===id)?.name??"—";
    const details:[string,string][]=[
      [t(v,["正式运费","Freight charge"]),`${row.currency} ${(row.amount_minor/100).toFixed(2)}`],
      [t(v,["运输类型","Shipment"]),t(v,row.shipment==="ftl"?["整车","Full truckload"]:["单票零担","Single LTL shipment"])],
      [t(v,["运输时段","Transport window"]),`${utc(row.window_start)} → ${utc(row.window_end)}`],
      [t(v,["车型","Vehicle class"]),label(v,booking.vehicleId)],
      [t(v,["货物要求","Cargo requirements"]),[
        `${booking.cargo.quantity} × · ${booking.cargo.totalWeightKg} kg · ${booking.cargo.totalVolumeM3} m³ · ${booking.cargo.lengthCm} × ${booking.cargo.widthCm} × ${booking.cargo.heightCm} cm`,
        booking.cargo.fragile?t(v,["易碎","Fragile"]):"",booking.cargo.hazardous?t(v,["危险品（人工核实）","Hazardous goods (staff verified)"]):"",
        booking.loadingHelp?t(v,["装卸协助","Loading help"]):"",booking.helper?t(v,["额外搬运人员","Additional helper"]):"",
      ].filter(Boolean).join(" · ")],
      ...[booking.pickup,...booking.dropoffs].map((stop,i):[string,string]=>[i?t(v,["送达点","Drop-off"])+` ${i}`:t(v,["提货点","Pickup"]),
        [formatStopLocation(scope.privateDetails?stop:{countryCode:stop.countryCode,city:stop.city},v.lang,countries),
          scope.privateDetails?[stop.contactName,stop.phone,stop.notes].filter(Boolean).join(" · "):""].filter(Boolean).join(" · ")]),
    ];
    if(scope.privateDetails) details.push([t(v,["货物描述","Cargo description"]),booking.cargo.description],
      [t(v,["服务约定","Service terms"]),row.terms],[t(v,["承运方 / 司机 / 车辆","Carrier / driver / vehicle"]),[name(row.carrier_id),name(row.driver_id),name(row.vehicle_id)].join(" · ")]);
    if(row.assignment_expires_at && (scope.privateDetails||scope.driver))details.push([t(v,["司机确认截止","Driver confirmation deadline"]),utc(row.assignment_expires_at)]);
    if(row.exception && scope.privateDetails)details.push([t(v,["待处理异常","Open issue"]),row.exception]);
    const buttons=actions.options.filter(action=>actionAllowed(self,row,action)).map(action=>
      dialogLink(v,`${detail(row.id)}/actions/${action}`,[title(c,action),title(c,action)],"button-link")).join("");
    const back=scope.carrier||scope.driver?orders:pool;
    const content=link(back,t(v,["← 返回列表","← Back to list"]),"partner-back")
      +panel(t(v,["订单资料","Order details"]),`<dl class="detail">${details.map(([key,val])=>`<dt>${h(key)}</dt><dd>${h(val)}</dd>`).join("")}</dl>`,h(orderStatusText[row.status][v.lang]))
      +(buttons?`<div class="partner-actions">${buttons}</div><br>`:"")
      +(events.length?panel(t(v,["订单进度","Order progress"]),table(v,[["操作","Action"],["状态","Status"],["时间","Time"]],events.map(event=>[
        h(orderActionText[event.action]?.[v.lang]??event.action),h(orderStatusText[event.status][v.lang]),h(utc(event.created_at))]))):"")
      +(proofs.length?panel(t(v,["签收记录","Delivery proof"]),table(v,[["站点","Stop"],["签收人","Recipient"],["备注","Note"],["附件","File"]],proofs.map(proof=>[
        h(proof.stop_number),h(proof.recipient),h(proof.note),proof.filename?link(`${detail(row.id)}/proofs/${proof.id}`,proof.filename):"—"]))):"");
    return c.html(partnerPage(v,kind,row.reference,content,{
      email:c.get("account").email,section:back===orders?"/orders":"/order-pool",notice:c.req.query("saved")==="1"?t(v,["订单已更新","Order updated"]):undefined,
    }));
  });

  routes.get("/orders/:id/proofs/:proof",async c=>{
    const {row,scope}=await visible(c,c.req.param("id"));
    if(!scope.privateDetails)throw new OpsError("NOT_FOUND",404);
    return readProofFile(db(c),row.id,c.req.param("proof"));
  });
  routes.get("/orders/:id/actions/:action",async c=>{
    const {row}=await visible(c,c.req.param("id")),self=c.get("self"),v=c.get("v"),action=actions.parse(c.req.param("action"));
    checkAction(self,row,action);
    let fields=hidden("version",row.version);
    if(action==="assign" || (action==="accept" && kind==="driver")){
      const pairs=availablePairs(await transportCapacity(db(c),self),row);
      if(!pairs.length)throw new OpsError("ORDER_CAPACITY",409);
      fields+=select(v,"pair",["司机及车辆","Driver and vehicle"],
        pairs.map(({driver,vehicle})=>({id:`${driver.id}:${vehicle.id}`,name:`${driver.name} · ${vehicle.name}`})),"",["请选择","Select"]);
    }
    if(["issue","release","decline"].includes(action))fields+=field(v,{key:"note",label:["说明","Reason"],type:"textarea",required:true,max:500});
    if(action==="sign")fields+=`<p>${h(t(v,["当前送达点","Current drop-off"]))} ${row.next_stop}</p>`
      +field(v,{key:"recipient",label:["签收人","Recipient"],required:true,max:120})
      +field(v,{key:"note",label:["签收说明","Delivery note"],type:"textarea",max:500})
      +`<label class="field">${h(t(v,["签收照片或回单（可选，512 KiB）","Photo or delivery receipt (optional, 512 KiB)"]))}<input type="file" name="file" accept="image/jpeg,image/png,application/pdf"></label>`;
    const heading=title(c,action);
    const body=partnerForm(v,`${detail(row.id)}/actions/${action}`,fields,["确认","Confirm"],action==="sign");
    if(wantsJson(c))return c.json({title:heading,form:body});
    return c.html(partnerPage(v,kind,heading,link(detail(row.id),t(v,["← 返回订单","← Back to order"]),"partner-back")
      +`<section class="panel partner-form-page">${body}</section>`,{email:c.get("account").email,section:"/orders"}));
  });

  routes.post("/orders/:id/actions/:action",async c=>{
    const store=db(c),self=c.get("self"),row=await getOrder(store,c.req.param("id")),action=actions.parse(c.req.param("action"));
    // Resolve access before exposing a version, state, or validation error.
    if(!isCarrier(self,row) && !isDriver(self,row) && !(row.status==="open" && action==="accept" && eligibleTarget(self,row)))throw new OpsError("NOT_FOUND",404);
    checkVersion(row,fieldValue(c,"version"));
    checkAction(self,row,action);
    const write=(patch:Parameters<typeof changeOrder>[5],message="",proof?:Parameters<typeof changeOrder>[7])=>
      changeOrder(store,c.get("rev"),row,actor(self),action,patch,message,proof);
    const note=()=>z.string().trim().min(2).max(500).parse(fieldValue(c,"note"));
    const capacity=()=>transportCapacity(store,self.kind==="driver" && self.fleet_id ? {...self,kind:"fleet",id:self.fleet_id} : self);
    switch(action){
      case "accept":{
        const ready=await capacity();
        if(self.kind==="fleet"){
          if(!availablePairs(ready,row).length)throw new OpsError("ORDER_CAPACITY",409);
          await write({carrier_id:self.id,carrier_kind:"fleet",status:"awaiting_dispatch"});
        }else{
          const [driverId,vehicleId]=fieldValue(c,"pair").split(":");
          const {vehicle}=requirePair(ready,row,driverId,vehicleId);
          await write({carrier_id:self.id,carrier_kind:"driver",driver_id:self.id,vehicle_id:vehicle.id,status:"awaiting_pickup"});
        }
        break;
      }
      case "assign":{
        const [driverId,vehicleId]=fieldValue(c,"pair").split(":");
        const pair=requirePair(await capacity(),row,driverId,vehicleId);
        const deadline=new Date(Math.min(Date.now()+30*60000,Date.parse(row.window_end))).toISOString();
        await write({driver_id:pair.driver.id,vehicle_id:pair.vehicle.id,assignment_expires_at:deadline,status:"awaiting_driver"},`${pair.driver.name} · ${pair.vehicle.name}`);
        break;
      }
      case "approve_assignment":
        requirePair(await capacity(),row,self.id,row.vehicle_id??"");
        await write({assignment_expires_at:null,status:"awaiting_pickup"});break;
      case "decline": await write({...unassignedDriver,status:"awaiting_dispatch"},note());break;
      case "release": await write({...unassigned,status:"open"},note());break;
      case "arrive":{
        const active=await store.prepare(`SELECT id FROM transport_orders WHERE id<>? AND (driver_id=? OR vehicle_id=?)
          AND status IN ('at_pickup','in_transit') LIMIT 1`).bind(row.id,row.driver_id,row.vehicle_id).first();
        if(active)throw new OpsError("ORDER_ACTIVE_ASSIGNMENT",409);
        await write({status:"at_pickup"});break;
      }
      case "pickup": await write({status:"in_transit"});break;
      case "issue":{
        const message=note();
        await write({exception:message},message);break;
      }
      case "sign":{
        requireState(row,["in_transit"]);
        const proof=await parseOrderProof(row.next_stop,{recipient:fieldValue(c,"recipient"),note:fieldValue(c,"note"),file:c.get("body").file});
        const done=row.next_stop===orderBooking(row).dropoffs.length;
        await write({status:done?"delivered":"in_transit",next_stop:row.next_stop+1},`Stop ${row.next_stop}`,proof);break;
      }
    }
    const redirect=action==="release"?pool:action==="decline"?orders:undefined;
    return wantsJson(c)?c.json({saved:true,redirect}):c.redirect((redirect??detail(row.id))+"?saved=1",303);
  });
  return routes;
}
