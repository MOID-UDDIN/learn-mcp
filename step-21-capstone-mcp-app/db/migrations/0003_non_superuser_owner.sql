-- 0003_non_superuser_owner.sql
-- Local integration tests connect as an "owner" that must still be subject to
-- FORCE ROW LEVEL SECURITY. A Postgres superuser always bypasses RLS, so this
-- migration creates the non-superuser stockroom_owner role (LOGIN, no
-- BYPASSRLS) with the password supplied transaction-locally as
-- app.owner_password, transfers ownership of the inventory tables and the
-- migration bookkeeping table to it, and grants the schema/database access it
-- needs. On hosted Neon the connecting owner is already non-superuser, so any
-- step that cannot run (missing CREATEROLE/ownership) is skipped with a warning
-- instead of failing the release migration.

DO $$
DECLARE
  pw TEXT := current_setting('app.owner_password', true);
BEGIN
  IF pw IS NULL OR pw = '' THEN
    RAISE EXCEPTION 'app.owner_password must be set when provisioning stockroom_owner';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_owner') THEN
    EXECUTE format('CREATE ROLE stockroom_owner WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', pw);
  ELSE
    EXECUTE format('ALTER ROLE stockroom_owner WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', pw);
  END IF;
END
$$;

DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_owner', current_database());
  GRANT USAGE ON SCHEMA public TO stockroom_owner;
  ALTER SCHEMA inventory OWNER TO stockroom_owner;
  ALTER TABLE inventory.suppliers            OWNER TO stockroom_owner;
  ALTER TABLE inventory.products             OWNER TO stockroom_owner;
  ALTER TABLE inventory.stock_movements      OWNER TO stockroom_owner;
  ALTER TABLE inventory.purchase_orders      OWNER TO stockroom_owner;
  ALTER TABLE inventory.purchase_order_items OWNER TO stockroom_owner;
  ALTER TABLE inventory.company_playbooks    OWNER TO stockroom_owner;
  ALTER TABLE schema_migrations             OWNER TO stockroom_owner;
EXCEPTION
  WHEN insufficient_privilege OR undefined_object THEN
    RAISE WARNING 'stockroom_owner provisioning skipped: %', SQLERRM;
END
$$;

GRANT USAGE ON SCHEMA inventory TO stockroom_owner;
