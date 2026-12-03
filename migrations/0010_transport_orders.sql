CREATE TABLE transport_orders (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE REFERENCES customer_transport_requests(id),
  customer_id TEXT NOT NULL REFERENCES users(id),
  reference TEXT NOT NULL UNIQUE,
  booking_json TEXT NOT NULL CHECK(json_valid(booking_json)),
  shipment TEXT NOT NULL CHECK(shipment IN ('ftl','ltl')),
  amount_minor INTEGER NOT NULL CHECK(amount_minor BETWEEN 1 AND 100000000),
  currency TEXT NOT NULL CHECK(currency IN ('EUR','USD')),
  terms TEXT NOT NULL,
  quote_expires_at TEXT NOT NULL,
  window_start TEXT NOT NULL,
  window_end TEXT NOT NULL CHECK(window_end > window_start),
  status TEXT NOT NULL CHECK(status IN ('quoted','confirmed','open','awaiting_dispatch','awaiting_driver','awaiting_pickup','at_pickup','in_transit','delivered','cancelled')),
  target_fleet_id TEXT REFERENCES ops_resources(id),
  carrier_id TEXT REFERENCES ops_resources(id),
  carrier_kind TEXT CHECK(carrier_kind IN ('driver','fleet')),
  driver_id TEXT REFERENCES ops_resources(id),
  vehicle_id TEXT REFERENCES ops_resources(id),
  assignment_expires_at TEXT,
  next_stop INTEGER NOT NULL DEFAULT 1 CHECK(next_stop >= 1),
  exception TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
  last_event_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK((carrier_id IS NULL) = (carrier_kind IS NULL)),
  CHECK((driver_id IS NULL) = (vehicle_id IS NULL))
);
CREATE INDEX transport_orders_customer ON transport_orders(customer_id,updated_at DESC,id);
CREATE INDEX transport_orders_queue ON transport_orders(status,updated_at DESC,id);
CREATE INDEX transport_orders_carrier ON transport_orders(carrier_id,updated_at DESC,id);
CREATE INDEX transport_orders_driver ON transport_orders(driver_id,window_start,window_end);
CREATE INDEX transport_orders_vehicle ON transport_orders(vehicle_id,window_start,window_end);
CREATE INDEX transport_orders_dispatch_due ON transport_orders(assignment_expires_at) WHERE status='awaiting_driver';

CREATE TABLE transport_order_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES transport_orders(id),
  version INTEGER NOT NULL,
  actor_type TEXT NOT NULL CHECK(actor_type IN ('staff','customer','fleet','driver','system')),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  status TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(order_id,version)
);

CREATE TABLE transport_order_proofs (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES transport_orders(id),
  stop_number INTEGER NOT NULL CHECK(stop_number >= 1),
  recipient TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  filename TEXT,
  mime_type TEXT CHECK(mime_type IN ('application/pdf','image/png','image/jpeg')),
  content BLOB CHECK(content IS NULL OR length(content) BETWEEN 8 AND 524288),
  created_at TEXT NOT NULL,
  CHECK((filename IS NULL) = (content IS NULL) AND (mime_type IS NULL) = (content IS NULL)),
  UNIQUE(order_id,stop_number)
);
