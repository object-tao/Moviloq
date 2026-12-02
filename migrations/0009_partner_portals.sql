CREATE TABLE partner_accounts (
  resource_id TEXT PRIMARY KEY REFERENCES ops_resources(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('driver','fleet')),
  email TEXT NOT NULL,
  credential_version INTEGER NOT NULL DEFAULT 1,
  password_hash TEXT,
  invitation_hash TEXT,
  invitation_expires_at INTEGER,
  UNIQUE (kind,email),
  CHECK ((invitation_hash IS NULL) = (invitation_expires_at IS NULL)),
  CHECK (password_hash IS NULL OR invitation_hash IS NULL)
);

CREATE TABLE partner_sessions (
  token_hash TEXT PRIMARY KEY,
  resource_id TEXT NOT NULL REFERENCES partner_accounts(resource_id) ON DELETE CASCADE,
  credential_version INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX partner_sessions_expiry ON partner_sessions(expires_at);
