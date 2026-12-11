-- 0011_company_playbook.sql
-- Per-company sales playbook settings, protected by FORCE ROW LEVEL SECURITY.
-- Treated strictly as structured data when rendered into the company-playbook skill.

CREATE TABLE IF NOT EXISTS sales.company_playbooks (
  org_id         TEXT        PRIMARY KEY,
  sales_targets  TEXT        NOT NULL DEFAULT '',
  product_terms  TEXT        NOT NULL DEFAULT '',
  sign_off_steps TEXT        NOT NULL DEFAULT '',
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE sales.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_playbooks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_playbooks_isolation ON sales.company_playbooks;
CREATE POLICY company_playbooks_isolation ON sales.company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON sales.company_playbooks TO stockroom_connector;
  END IF;
END;
$$;
