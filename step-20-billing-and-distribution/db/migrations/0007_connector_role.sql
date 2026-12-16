-- Migration 0007: Create the stockroom_connector role.
--
-- IMPORTANT: Run this migration with the owner connection string (not the
-- connector role itself). The owner role creates the new role.
--
-- Why SQL, not the Neon Console Roles section?
-- The Neon Console creates roles via the neon_superuser path, which grants
-- BYPASSRLS. A role with BYPASSRLS silently skips every RLS policy, defeating
-- the entire tenant-isolation model. Creating the role in SQL with the owner
-- role ensures NOBYPASSRLS is enforced at the database level.
--
-- The connector role:
--   - Has LOGIN so the Worker can authenticate with it.
--   - Has NOBYPASSRLS (the default for non-superuser roles; stated explicitly).
--   - Can read and write business rows in the sales schema.
--   - Can read the staging schema (for compare_designs).
--   - Cannot ALTER or DROP any table (no schema modification rights).
--   - Cannot TRUNCATE (TRUNCATE bypasses RLS; we revoke it explicitly).
--   - Cannot access SECURITY DEFINER functions (there are none; this comment
--     is the guard: never create one the connector can call).
--
-- Password: set via OWNER_CONNECTOR_PASSWORD environment variable in
-- db/setup-connector.js, not hardcoded here.

-- Create role if it does not already exist.
-- DO block to avoid an error on re-run (idempotent).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    -- NOBYPASSRLS is the default for non-superuser roles but we state it
    -- explicitly so it is visible in the migration history.
    EXECUTE format(
      'CREATE ROLE stockroom_connector WITH LOGIN NOBYPASSRLS PASSWORD %L',
      current_setting('app.connector_password', true)
    );
  END IF;
END;
$$;

-- Grant usage on schemas
GRANT USAGE ON SCHEMA sales TO stockroom_connector;
GRANT USAGE ON SCHEMA staging TO stockroom_connector;

-- Grant DML on current tables in sales schema
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sales TO stockroom_connector;

-- Grant read-only on staging (compare_designs reads flat_sales and flat_1nf)
GRANT SELECT ON ALL TABLES IN SCHEMA staging TO stockroom_connector;

-- Ensure future tables get the same grants
ALTER DEFAULT PRIVILEGES IN SCHEMA sales GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging GRANT SELECT ON TABLES TO stockroom_connector;

-- Sequences (needed for BIGSERIAL id on flat_sales and any future autoincrement)
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA sales TO stockroom_connector;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA staging TO stockroom_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA sales GRANT USAGE, SELECT ON SEQUENCES TO stockroom_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging GRANT USAGE, SELECT ON SEQUENCES TO stockroom_connector;

-- Revoke TRUNCATE explicitly. RLS policies do not apply to TRUNCATE, so if
-- the connector could TRUNCATE it could wipe all tenants' data at once.
-- TRUNCATE is not in the GRANT above (we granted SELECT/INSERT/UPDATE/DELETE),
-- but we revoke from PUBLIC as an extra guard.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA sales FROM PUBLIC;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM PUBLIC;
