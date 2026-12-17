-- 0002_rls_and_connector_role.sql
-- Create the least-privilege stockroom_connector role (without BYPASSRLS),
-- enable and FORCE Row-Level Security on every inventory table, and grant DML.

DO $$
DECLARE
  pw TEXT := current_setting('app.connector_password', true);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    IF pw IS NULL OR pw = '' THEN
      RAISE EXCEPTION 'app.connector_password must be set when creating stockroom_connector';
    END IF;
    EXECUTE format('CREATE ROLE stockroom_connector WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', pw);
  END IF;
END
$$;

ALTER TABLE inventory.suppliers            ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.products             ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.stock_movements      ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.purchase_orders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.company_playbooks    ENABLE ROW LEVEL SECURITY;

ALTER TABLE inventory.suppliers            FORCE ROW LEVEL SECURITY;
ALTER TABLE inventory.products             FORCE ROW LEVEL SECURITY;
ALTER TABLE inventory.stock_movements      FORCE ROW LEVEL SECURITY;
ALTER TABLE inventory.purchase_orders      FORCE ROW LEVEL SECURITY;
ALTER TABLE inventory.purchase_order_items FORCE ROW LEVEL SECURITY;
ALTER TABLE inventory.company_playbooks    FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON inventory.suppliers;
CREATE POLICY tenant_isolation ON inventory.suppliers
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON inventory.products;
CREATE POLICY tenant_isolation ON inventory.products
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON inventory.stock_movements;
CREATE POLICY tenant_isolation ON inventory.stock_movements
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON inventory.purchase_orders;
CREATE POLICY tenant_isolation ON inventory.purchase_orders
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON inventory.purchase_order_items;
CREATE POLICY tenant_isolation ON inventory.purchase_order_items
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DROP POLICY IF EXISTS tenant_isolation ON inventory.company_playbooks;
CREATE POLICY tenant_isolation ON inventory.company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT USAGE ON SCHEMA inventory TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA inventory TO stockroom_connector;
ALTER DEFAULT PRIVILEGES IN SCHEMA inventory
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_connector;
