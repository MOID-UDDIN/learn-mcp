-- 0008_tenants_and_settings.sql
-- Tenant tier registry and per-company settings, both protected by FORCE RLS.

CREATE TABLE IF NOT EXISTS sales.tenants (
  org_id                TEXT        PRIMARY KEY,
  tier                  TEXT        NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  database_binding_name TEXT        NOT NULL CHECK (database_binding_name IN ('HYPERDRIVE', 'HYPERDRIVE_ENTERPRISE')),
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE sales.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.tenants FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenants_isolation ON sales.tenants;
CREATE POLICY tenants_isolation ON sales.tenants
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE TABLE IF NOT EXISTS sales.company_settings (
  org_id            TEXT           PRIMARY KEY,
  currency          TEXT           NOT NULL DEFAULT 'USD',
  fiscal_year_start INT            NOT NULL DEFAULT 1 CHECK (fiscal_year_start BETWEEN 1 AND 12),
  sales_threshold   NUMERIC(12, 2) NOT NULL DEFAULT 1000.00 CHECK (sales_threshold >= 0),
  updated_at        TIMESTAMPTZ    NOT NULL DEFAULT now()
);

ALTER TABLE sales.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_settings_isolation ON sales.company_settings;
CREATE POLICY company_settings_isolation ON sales.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON sales.tenants TO stockroom_connector;
    GRANT SELECT, INSERT, UPDATE, DELETE ON sales.company_settings TO stockroom_connector;
  END IF;
END;
$$;
