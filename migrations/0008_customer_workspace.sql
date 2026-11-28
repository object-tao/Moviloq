CREATE TABLE customer_drafts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  booking_json TEXT NOT NULL CHECK (json_valid(booking_json)),
  estimate_json TEXT CHECK (estimate_json IS NULL OR json_valid(estimate_json)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX customer_drafts_owner ON customer_drafts(user_id, updated_at DESC);

CREATE TABLE customer_quotes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  route_json TEXT NOT NULL CHECK (json_valid(route_json)),
  estimate_json TEXT NOT NULL CHECK (json_valid(estimate_json)),
  created_at TEXT NOT NULL
);
CREATE INDEX customer_quotes_owner ON customer_quotes(user_id, created_at DESC, id);

CREATE TABLE customer_transport_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  reference TEXT NOT NULL UNIQUE,
  booking_json TEXT NOT NULL CHECK (json_valid(booking_json)),
  estimate_json TEXT CHECK (estimate_json IS NULL OR json_valid(estimate_json)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','needs_info','answered','withdrawn')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  last_event_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX customer_requests_owner ON customer_transport_requests(user_id, updated_at DESC, id);
CREATE INDEX customer_requests_queue ON customer_transport_requests(status, updated_at DESC, id);

CREATE TABLE customer_request_events (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES customer_transport_requests(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version > 1),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('customer','staff')),
  actor_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','needs_info','answered','withdrawn')),
  message TEXT NOT NULL DEFAULT '' CHECK (length(message) <= 2000),
  created_at TEXT NOT NULL,
  UNIQUE (request_id, version)
);

CREATE TABLE customer_addresses (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  stop_json TEXT NOT NULL CHECK (json_valid(stop_json)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at TEXT NOT NULL
);
CREATE INDEX customer_addresses_owner ON customer_addresses(user_id, updated_at DESC, id);
