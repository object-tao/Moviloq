import { z } from "zod";
import { restoreBookingLocations, type BookingInput } from "../shared/booking";
import { orderRoute, type OrderProof, type OrderStatus, type OrderSummary } from "../shared/transport-orders";
import { guard, OpsError } from "./ops-store";

export type OrderRow = {
  id:string; request_id:string; customer_id:string; reference:string; booking_json:string;
  shipment:OrderSummary["shipment"]; amount_minor:number; currency:OrderSummary["currency"]; terms:string;
  quote_expires_at:string; window_start:string; window_end:string; status:OrderStatus;
  target_fleet_id:string|null; carrier_id:string|null; carrier_kind:"driver"|"fleet"|null;
  driver_id:string|null; vehicle_id:string|null; assignment_expires_at:string|null; next_stop:number;
  exception:string|null; version:number; created_at:string; updated_at:string;
};
export type OrderActor = {id:string; type:"staff"|"customer"|"driver"|"fleet"|"system"};
type MutableOrder = Pick<OrderRow,"status"|"target_fleet_id"|"carrier_id"|"carrier_kind"|"driver_id"|"vehicle_id"|"assignment_expires_at"|"next_stop"|"exception">;
type Quote = Pick<OrderRow,"shipment"|"amount_minor"|"currency"|"terms"|"quote_expires_at"|"window_start"|"window_end">;
type Proof = {recipient:string; note:string; filename:string|null; mimeType:string|null; content:ArrayBuffer|null; stop:number};
export const prePickup = ["open","awaiting_dispatch","awaiting_driver","awaiting_pickup","at_pickup"] as const;
export const unassigned = {
  carrier_id:null, carrier_kind:null, driver_id:null, vehicle_id:null, assignment_expires_at:null,
} as const;
export const unassignedDriver = {driver_id:null, vehicle_id:null, assignment_expires_at:null} as const;
export const orderBooking = (row:OrderRow) => restoreBookingLocations(JSON.parse(row.booking_json));
export const requireState = (row:OrderRow, allowed:readonly OrderStatus[]) => {
  if (!allowed.includes(row.status)) throw new OpsError("INVALID_TRANSITION",409);
};
export const operational = (row:OrderRow, at=new Date().toISOString()) => {
  if (row.exception) throw new OpsError("ORDER_EXCEPTION",409);
  if (row.window_end<=at) throw new OpsError("ORDER_WINDOW_ENDED",409);
};
export function orderSummary(row:OrderRow):OrderSummary {
  return {id:row.id,requestId:row.request_id,reference:row.reference,status:row.status,version:row.version,
    amountMinor:row.amount_minor,currency:row.currency,shipment:row.shipment,route:orderRoute(orderBooking(row)),
    windowStart:row.window_start,windowEnd:row.window_end,quoteExpiresAt:row.quote_expires_at,
    exception:!!row.exception,updatedAt:row.updated_at};
}
export async function getOrder(db:D1Database,id:string,customer?:string) {
  const order=await db.prepare("SELECT * FROM transport_orders WHERE id=? AND (? IS NULL OR customer_id=?)")
    .bind(id,customer??null,customer??null).first<OrderRow>();
  if(!order) throw new OpsError("NOT_FOUND",404);
  return order;
}
export const findRequestOrder = (db:D1Database,id:string) =>
  db.prepare("SELECT * FROM transport_orders WHERE request_id=?").bind(id).first<OrderRow>();

export async function orderAudit(db:D1Database, id:string, includeMessages=false) {
  return (await db.prepare(`SELECT action,status,created_at,${includeMessages ? "message" : "'' AS message"}
    FROM transport_order_events WHERE order_id=? ORDER BY version`).bind(id)
    .all<{action:string;status:OrderStatus;created_at:string;message:string}>()).results;
}
export async function orderProofs(db:D1Database,id:string) {
  return (await db.prepare("SELECT id,stop_number,recipient,note,filename,created_at FROM transport_order_proofs WHERE order_id=? ORDER BY stop_number")
    .bind(id).all<OrderProof>()).results;
}
export async function readProofFile(db:D1Database,id:string,proofId:string) {
  const proof=await db.prepare(`SELECT mime_type,content FROM transport_order_proofs
    WHERE id=? AND order_id=? AND content IS NOT NULL`).bind(proofId,id).first<{mime_type:string;content:ArrayBuffer|number[]}>();
  if(!proof) throw new OpsError("NOT_FOUND",404);
  const extension=proof.mime_type==="application/pdf" ? "pdf" : proof.mime_type==="image/png" ? "png" : "jpg";
  return new Response(new Uint8Array(proof.content),{headers:{"Content-Type":proof.mime_type,
    "Content-Disposition":`attachment; filename="proof.${extension}"`,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}
export async function parseOrderProof(stop:number,input:{recipient:unknown;note:unknown;file:unknown}):Promise<Proof>{
  const recipient=z.string().trim().min(1).max(120).parse(input.recipient);
  const note=z.string().trim().max(500).parse(input.note);
  const {file}=input;
  if(file===undefined || file==="" || (file instanceof File && !file.name && file.size===0)) {
    return {recipient,note,stop,filename:null,mimeType:null,content:null};
  }
  if(!(file instanceof File) || file.size<8 || file.size>524288) throw new OpsError("DOCUMENT_INVALID",413);
  const content=await file.arrayBuffer();
  const bytes=new Uint8Array(content);
  const png=[137,80,78,71,13,10,26,10].every((byte,i)=>byte===bytes[i]);
  const jpeg=bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
  const pdf=new TextDecoder().decode(bytes.slice(0,5))==="%PDF-";
  const mimeType=png?"image/png":jpeg?"image/jpeg":pdf?"application/pdf":null;
  if(!mimeType || mimeType!==file.type) throw new OpsError("DOCUMENT_INVALID");
  return {recipient,note,stop,filename:file.name.slice(0,120),mimeType,content};
}

function event(db:D1Database, id:string, eventId:string, actor:OrderActor, action:string, message:string) {
  return db.prepare(`INSERT INTO transport_order_events(id,order_id,version,actor_type,actor_id,action,status,message,created_at)
    SELECT ?,id,version,?,?,?,status,?,updated_at FROM transport_orders WHERE id=? AND last_event_id=?`)
    .bind(eventId,actor.type,actor.id,action,message,id,eventId);
}
const revisionWrite = (db:D1Database, rev:number, id:string) => db.prepare(
  "UPDATE ops_meta SET revision=revision+1,last_event_id=? WHERE id=1 AND revision=?",
).bind(id,rev);
const conflict = () => new OpsError("VERSION_CONFLICT",409);

export async function writeQuote(db:D1Database, rev:number, actor:OrderActor, requestId:string, booking:BookingInput, quote:Quote, previous:OrderRow|null, version:number) {
  if(previous && (previous.version!==version || previous.status!=="quoted")) throw conflict();
  if(!previous && version!==0) throw conflict();
  const id=previous?.id??crypto.randomUUID();
  const ref=`MVQ-O-${id.replaceAll("-","").slice(0,16).toUpperCase()}`;
  const at=new Date().toISOString(), eventId=crypto.randomUUID();
  const values=[JSON.stringify(booking),quote.shipment,quote.amount_minor,quote.currency,quote.terms,
    quote.quote_expires_at,quote.window_start,quote.window_end,at,eventId];
  const statement=previous
    ? db.prepare(`UPDATE transport_orders SET booking_json=?,shipment=?,amount_minor=?,currency=?,terms=?,quote_expires_at=?,
        window_start=?,window_end=?,updated_at=?,last_event_id=?,version=version+1
        WHERE id=? AND version=? AND status='quoted' AND ${guard}`).bind(...values,id,version,eventId)
    : db.prepare(`INSERT INTO transport_orders(booking_json,shipment,amount_minor,currency,terms,quote_expires_at,
        window_start,window_end,updated_at,last_event_id,id,reference,created_at,status,request_id,customer_id)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,'quoted',id,user_id FROM customer_transport_requests
        WHERE id=? AND status<>'withdrawn' AND ${guard}`).bind(...values,id,ref,at,requestId,eventId);
  const [locked,changed]=await db.batch([
    revisionWrite(db,rev,eventId),statement,
    event(db,id,eventId,actor,"quote",`${quote.currency} ${(quote.amount_minor/100).toFixed(2)} · ${quote.quote_expires_at}`),
    db.prepare(`UPDATE customer_transport_requests SET status='answered',version=version+1,last_event_id=?,updated_at=?
      WHERE id=? AND EXISTS(SELECT 1 FROM transport_orders WHERE id=? AND last_event_id=?)`)
      .bind(eventId,at,requestId,id,eventId),
    db.prepare(`INSERT INTO customer_request_events(id,request_id,version,actor_type,actor_id,status,message,created_at)
      SELECT ?,id,version,'staff',?,status,?,updated_at FROM customer_transport_requests WHERE id=? AND last_event_id=?`)
      .bind(eventId,actor.id,previous?.reference??ref,requestId,eventId),
  ]);
  if(locked.meta.changes!==1 || changed.meta.changes!==1) throw conflict();
  return id;
}

export async function changeOrder(db:D1Database,rev:number,row:OrderRow,actor:OrderActor,action:string,patch:Partial<MutableOrder>,message="",proof?:Proof) {
  const eventId=crypto.randomUUID(),at=new Date().toISOString();
  const fields=Object.entries(patch);
  const update=db.prepare(`UPDATE transport_orders SET ${fields.map(([key])=>`${key}=?,`).join("")}version=version+1,last_event_id=?,updated_at=?
    WHERE id=? AND version=? AND ${guard}`).bind(...fields.map(([,value])=>value),eventId,at,row.id,row.version,eventId);
  const steps=[revisionWrite(db,rev,eventId),update,event(db,row.id,eventId,actor,action,message)];
  if(proof) steps.push(db.prepare(`INSERT INTO transport_order_proofs(id,order_id,stop_number,recipient,note,filename,mime_type,content,created_at)
    SELECT ?,id,?,?,?,?,?,?,? FROM transport_orders WHERE id=? AND last_event_id=?`)
    .bind(crypto.randomUUID(),proof.stop,proof.recipient,proof.note,proof.filename,proof.mimeType,proof.content,at,row.id,eventId));
  const [locked,changed]=await db.batch(steps);
  if(locked.meta.changes!==1 || changed.meta.changes!==1) throw conflict();
}

export async function expireOrderAssignments(db:D1Database, revision: (db:D1Database)=>Promise<number>) {
  const at=new Date().toISOString();
  const {results}=await db.prepare(`SELECT * FROM transport_orders WHERE status='awaiting_driver' AND assignment_expires_at<=?
    ORDER BY assignment_expires_at LIMIT 50`).bind(at).all<OrderRow>();
  for(const row of results) {
    try {
      await changeOrder(db,await revision(db),row,{id:"dispatch-timer",type:"system"},"timeout",{...unassignedDriver,status:"awaiting_dispatch"});
    } catch(error) {
      if(!(error instanceof OpsError && error.code==="VERSION_CONFLICT")) throw error;
    }
  }
}
