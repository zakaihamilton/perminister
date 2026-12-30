-- Run in a separate PostgreSQL database with its own backup and restore policy.
CREATE TABLE IF NOT EXISTS perminister_security_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  initialized boolean NOT NULL DEFAULT false,
  reconciling boolean NOT NULL DEFAULT false
);
INSERT INTO perminister_security_state (singleton) VALUES (true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS perminister_security_records (
  record_key text PRIMARY KEY,
  fingerprint text NOT NULL,
  encrypted_snapshot text NOT NULL
);
CREATE TABLE IF NOT EXISTS perminister_security_policies (
  client_id text PRIMARY KEY,
  product_id text NOT NULL,
  organization_id text NOT NULL,
  policy jsonb NOT NULL
);
ALTER TABLE perminister_security_policies ADD COLUMN IF NOT EXISTS organization_id text;
CREATE TABLE IF NOT EXISTS perminister_security_policy_audit (
  event_id uuid PRIMARY KEY,
  client_id text NOT NULL,
  actor_subject_id text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  previous_policy jsonb,
  next_policy jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS perminister_security_policy_audit_client
  ON perminister_security_policy_audit (client_id, changed_at);
CREATE TABLE IF NOT EXISTS perminister_security_factors (
  subject_id text PRIMARY KEY,
  encrypted_secret text NOT NULL,
  recovery_hashes text[] NOT NULL,
  last_step bigint NOT NULL DEFAULT -1,
  failures integer NOT NULL DEFAULT 0,
  blocked_until timestamptz
);
CREATE TABLE IF NOT EXISTS perminister_security_proofs (
  browser_session_id text NOT NULL,
  client_id text NOT NULL,
  verified_at timestamptz NOT NULL,
  PRIMARY KEY (browser_session_id, client_id)
);
CREATE TABLE IF NOT EXISTS perminister_security_attempts (
  bucket text PRIMARY KEY,
  attempts integer NOT NULL,
  window_ends_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS perminister_security_enrollments (
  browser_session_id text PRIMARY KEY,
  subject_id text NOT NULL,
  encrypted_secret text NOT NULL,
  expires_at timestamptz NOT NULL,
  failures integer NOT NULL DEFAULT 0
);
ALTER TABLE perminister_security_enrollments ADD COLUMN IF NOT EXISTS failures integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS perminister_company_bindings (
  client_id text NOT NULL,
  external_id text NOT NULL,
  organization_id text NOT NULL,
  PRIMARY KEY (client_id, external_id),
  UNIQUE (client_id, organization_id)
);
