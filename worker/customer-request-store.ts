import { restoreBookingLocations } from "../shared/booking";
import type { RequestEvent, RequestStatus, TransportRequest } from "../shared/customer-workspace";

export type RequestRow = {
  id: string; reference: string; booking_json: string; estimate_json: string | null;
  status: RequestStatus; version: number; created_at: string; updated_at: string;
};

export function readTransportRequest(row: RequestRow): TransportRequest {
  return {
    id: row.id, reference: row.reference, booking: restoreBookingLocations(JSON.parse(row.booking_json)),
    estimate: row.estimate_json ? JSON.parse(row.estimate_json) : null, status: row.status,
    version: row.version, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export async function readRequestEvents(db: D1Database, requestId: string, version: number) {
  const result = await db.prepare(`
    SELECT id,actor_type AS actor,status,message,created_at AS createdAt
    FROM customer_request_events WHERE request_id=? AND version<=? ORDER BY version
  `).bind(requestId, version).all<RequestEvent>();
  return result.results;
}

export async function recordRequestAction(db: D1Database, action: {
  requestId: string; version: number; actorType: "customer" | "staff"; actorId: string;
  status: RequestStatus; message: string;
}){
  const { requestId, version, actorType, actorId, status, message } = action;
  const eventId = crypto.randomUUID();
  const at = new Date().toISOString();
  const permissible = actorType === "staff" ? ["pending", "needs_info", "answered"]
    : status === "withdrawn" ? ["pending", "needs_info", "answered"] : ["needs_info"];
  const ownerId = actorType === "customer" ? actorId : null;
  const results = await db.batch([
    db.prepare(`UPDATE customer_transport_requests
      SET status=?,version=version+1,updated_at=?,last_event_id=?
      WHERE id=? AND version=? AND user_id=coalesce(?,user_id) AND status IN (SELECT value FROM json_each(?))
        AND (?<>'withdrawn' OR NOT EXISTS (SELECT 1 FROM transport_orders WHERE request_id=customer_transport_requests.id AND status NOT IN ('quoted','cancelled')))`)
      .bind(status, at, eventId, requestId, version, ownerId, JSON.stringify(permissible), status),
    db.prepare(`INSERT INTO customer_request_events(id,request_id,version,actor_type,actor_id,status,message,created_at)
      SELECT ?,id,version,?,?,?,?,? FROM customer_transport_requests WHERE id=? AND last_event_id=?`)
      .bind(eventId, actorType, actorId, status, message, at, requestId, eventId),
    ...(status==="withdrawn" ? [
      db.prepare(`UPDATE transport_orders SET status='cancelled',version=version+1,updated_at=?,last_event_id=?
        WHERE request_id=? AND status='quoted' AND EXISTS(SELECT 1 FROM customer_transport_requests WHERE id=? AND last_event_id=?)`)
        .bind(at,eventId,requestId,requestId,eventId),
      db.prepare(`INSERT INTO transport_order_events(id,order_id,version,actor_type,actor_id,action,status,created_at)
        SELECT ?,id,version,'customer',?,'cancel',status,? FROM transport_orders WHERE request_id=? AND last_event_id=?`)
        .bind(eventId,actorId,at,requestId,eventId),
    ] : []),
  ]);
  return results[0].meta.changes === 1;
}
