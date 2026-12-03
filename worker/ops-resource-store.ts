import { readiness, type ResourceData, type ResourceKind, type ResourceRow } from "../shared/operations";
import { getResource, guard, mutate, OpsError, reviewContext, type Actor } from "./ops-store";

export async function storeResource(db: D1Database, rev: number, actor: Actor, change: {
  kind: ResourceKind; name: string; fleetId: string | null; input: ResourceData; why: string; row?: ResourceRow;
}) {
  const { kind, name, fleetId, input, why, row } = change;
  if(row && row.fleet_id!==fleetId && await db.prepare(`SELECT id FROM transport_orders
    WHERE (driver_id=? OR vehicle_id=?) AND status IN ('awaiting_driver','awaiting_pickup','at_pickup','in_transit') LIMIT 1`)
    .bind(row.id,row.id).first()) throw new OpsError("ORDER_ACTIVE_ASSIGNMENT",409);
  const registration = kind === "vehicle" && "registration" in input
    ? `${input.country}:${input.registration.trim().toUpperCase().replaceAll(/\s+/g,"")}` : null;
  const id = row?.id ?? crypto.randomUUID();
  const at = new Date().toISOString();
  const status = row?.status === "approved" ? "submitted" : row?.status ?? "draft";
  const after = { name, status, fleetId, data: input, version: (row?.version ?? 0)+1 };
  await mutate(db, rev, actor, { action: row ? "resource.updated" : "resource.created", type: kind, id, reason: why, before: row, after }, [
    { sql: row
      ? `UPDATE ops_resources SET name=?,fleet_id=?,registration=?,data_json=?,status=?,version=version+1,updated_at=? WHERE id=? AND ${guard}`
      : `INSERT INTO ops_resources (name,fleet_id,registration,data_json,status,updated_at,id,kind,created_at) SELECT ?,?,?,?,?,?,?,?,? WHERE ${guard}`,
    values: row ? [name,fleetId,registration,JSON.stringify(input),status,at,id] : [name,fleetId,registration,JSON.stringify(input),status,at,id,kind,at] },
  ]);
  return id;
}

export async function pairVehicle(db: D1Database, rev: number, actor: Actor, row: ResourceRow, driverId: string | null, why: string) {
  if (row.kind !== "vehicle") throw new OpsError("RELATION_CONFLICT");
  if (driverId) {
    const driver = await getResource(db, driverId);
    const { documents, configs, peers } = await reviewContext(db, [row, driver]);
    const driverData = JSON.parse(driver.data_json);
    if (driver.kind !== "driver" || driver.fleet_id !== row.fleet_id
      || !driverData.vehicleClasses?.includes(JSON.parse(row.data_json).vehicleClass)
      || readiness(row, documents, configs, peers).length
      || readiness(driver, documents, configs, peers).length) throw new OpsError("RELATION_CONFLICT");
    if (await db.prepare("SELECT id FROM ops_resources WHERE driver_id=? AND id<>?").bind(driverId, row.id).first()) throw new OpsError("RELATION_CONFLICT");
  }
  await mutate(db, rev, actor, { action: "vehicle.paired", type: "vehicle", id: row.id, reason: why, before: { driverId: row.driver_id }, after: { driverId } }, [
    { sql: `UPDATE ops_resources SET driver_id=?,version=version+1,updated_at=? WHERE id=? AND ${guard}`, values: [driverId,new Date().toISOString(),row.id] },
  ]);
}
