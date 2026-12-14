-- Migration 0006: Add primary key to staging.flat_sales and enable RLS on all business tables.
--
-- Part 1: Add a primary key to staging.flat_sales so it can carry a proper
-- RLS policy. The step-05 flat_sales table had no primary key, which caused
-- duplicate rows when the seed script was re-run (ON CONFLICT DO NOTHING could
-- not detect duplicates). We add a surrogate serial pk here.
--
-- Part 2: Enable and FORCE row-level security on every retained business table.
-- FORCE means the policies apply even to the table owner, so no role connected
-- as the owner bypasses them by accident.
--
-- Part 3: Create tenant-isolation policies using current_setting('app.tenant_id', true).
-- The second argument (true = missing_ok) returns NULL instead of raising an
-- error when no tenant is set — which makes the policy FAIL CLOSED: a query
-- that runs without forTenant() setting the company sees NO rows.
--
-- All six tables get identical policies: USING + WITH CHECK on org_id.
-- The policies apply to ALL roles so the owner's migration and seed scripts
-- also need to call set_config (handled in db/migrate.js via forOwner wrapper).

-- ── staging.flat_sales: add surrogate primary key to prevent duplicates ───────

ALTER TABLE staging.flat_sales
  ADD COLUMN IF NOT EXISTS id BIGSERIAL PRIMARY KEY;

-- ── Enable and FORCE RLS on every business table ──────────────────────────────

ALTER TABLE staging.flat_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.categories FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.products FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.customers FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.orders FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.order_items FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.flat_1nf ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.flat_1nf FORCE ROW LEVEL SECURITY;

-- ── Create tenant-isolation policies ─────────────────────────────────────────
--
-- current_setting('app.tenant_id', true) returns NULL (not an error) when no
-- tenant is set, which causes the USING clause to evaluate to NULL = FALSE,
-- making the policy FAIL CLOSED: zero rows visible.
--
-- WITH CHECK uses the same expression so writes to another org's rows are also
-- refused. This covers INSERT and UPDATE; DELETE is covered by USING.

CREATE POLICY tenant_isolation ON staging.flat_sales
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON sales.categories
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON sales.products
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON sales.customers
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON sales.orders
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON sales.order_items
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON sales.flat_1nf
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
