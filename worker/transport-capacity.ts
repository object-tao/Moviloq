import { readiness, type DocumentRow, type ResourceRow, resourceSchemas } from "../shared/operations";
import { publishedConfigs } from "./public-config";
import { docColumns, OpsError } from "./ops-store";
import { orderBooking, type OrderRow } from "./transport-order-store";

type Busy = Pick<OrderRow,"id"|"driver_id"|"vehicle_id"|"window_start"|"window_end"|"status">;
const vehicleData = (row:ResourceRow) => resourceSchemas.vehicle.safeParse(JSON.parse(row.data_json)).data;
const driverData = (row:ResourceRow) => resourceSchemas.driver.safeParse(JSON.parse(row.data_json)).data;

export async function transportCapacity(db:D1Database,self:ResourceRow) {
  const independent=self.kind==="driver";
  if(independent && self.fleet_id) return null;
  const scope=independent ? "(r.id=? OR (r.kind='vehicle' AND r.driver_id=? AND r.fleet_id IS NULL))" : "(r.id=? OR r.fleet_id=?)";
  const [resources,documents,configs,busy]=await Promise.all([
    db.prepare(`SELECT r.*,a.password_hash IS NOT NULL AS can_log_in FROM ops_resources r
      LEFT JOIN partner_accounts a ON a.resource_id=r.id WHERE ${scope} ORDER BY r.name,r.id`)
      .bind(self.id,self.id).all<ResourceRow & {can_log_in:number}>(),
    db.prepare(`SELECT ${docColumns.split(",").map(name=>`d.${name}`).join(",")} FROM ops_documents d JOIN ops_resources r ON r.id=d.resource_id WHERE ${scope}`)
      .bind(self.id,self.id).all<DocumentRow>(),
    publishedConfigs(db),
    db.prepare(`SELECT id,driver_id,vehicle_id,window_start,window_end,status FROM transport_orders
      WHERE status IN ('awaiting_driver','awaiting_pickup','at_pickup','in_transit') AND
        (driver_id IN (SELECT r.id FROM ops_resources r WHERE ${scope}) OR vehicle_id IN (SELECT r.id FROM ops_resources r WHERE ${scope}))`)
      .bind(self.id,self.id,self.id,self.id).all<Busy>(),
  ]);
  const owner=resources.results.find(row=>row.id===self.id);
  if(!owner || readiness(owner,documents.results,configs,resources.results).length) return null;
  const ready=resources.results.filter(row=>row.kind!=="fleet" && readiness(row,documents.results,configs,resources.results).length===0);
  return {
    drivers:ready.filter(row=>row.kind==="driver" && row.can_log_in),
    vehicles:ready.filter(row=>row.kind==="vehicle"),
    busy:busy.results,
  };
}
type Capacity = Awaited<ReturnType<typeof transportCapacity>>;

export function availablePairs(capacity:Capacity,order:OrderRow) {
  if(!capacity) return [];
  const booking=orderBooking(order), cargo=booking.cargo;
  const busy=capacity.busy.filter(other=>other.id!==order.id &&
    other.window_start<order.window_end && other.window_end>order.window_start);
  const activeDrivers=new Set(busy.map(other=>other.driver_id)), activeVehicles=new Set(busy.map(other=>other.vehicle_id));
  const drivers=capacity.drivers.filter(driver=>!activeDrivers.has(driver.id) && driverData(driver)?.vehicleClasses.includes(booking.vehicleId));
  const vehicles=capacity.vehicles.filter(vehicle=>{
    const data=vehicleData(vehicle);
    if(!data || activeVehicles.has(vehicle.id) || data.vehicleClass!==booking.vehicleId || data.capacityKg<cargo.totalWeightKg || data.heightCm<cargo.heightCm) return false;
    const fitsBase=(data.lengthCm>=cargo.lengthCm && data.widthCm>=cargo.widthCm) ||
      (data.lengthCm>=cargo.widthCm && data.widthCm>=cargo.lengthCm);
    return fitsBase && data.lengthCm*data.widthCm*data.heightCm/1e6>=cargo.totalVolumeM3;
  });
  return vehicles.flatMap(vehicle=>drivers.filter(driver=>!vehicle.driver_id || vehicle.driver_id===driver.id).map(driver=>({vehicle,driver})));
}

export function requirePair(capacity:Capacity,order:OrderRow,driverId:string,vehicleId:string) {
  const pair=availablePairs(capacity,order).find(({driver,vehicle})=>driver.id===driverId && vehicle.id===vehicleId);
  if(!pair) throw new OpsError("ORDER_CAPACITY",409);
  return pair;
}
