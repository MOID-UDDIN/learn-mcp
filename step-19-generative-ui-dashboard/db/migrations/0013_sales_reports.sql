CREATE TABLE sales.reports (
  org_id text NOT NULL,
  run_id uuid NOT NULL,
  user_id text NOT NULL,
  report_year integer NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'reading', 'summarizing', 'awaiting_approval',
                      'published', 'refused', 'expired', 'failed')),
  reason text,
  last_page integer NOT NULL DEFAULT 0,
  next_cursor jsonb,
  summary jsonb,
  approver_id text,
  published_at timestamptz,
  PRIMARY KEY (org_id, run_id)
);

CREATE TABLE sales.report_lines (
  org_id text NOT NULL,
  run_id uuid NOT NULL,
  order_id text NOT NULL,
  product_id text NOT NULL,
  customer_id text NOT NULL,
  order_date date NOT NULL,
  revenue numeric NOT NULL,
  PRIMARY KEY (org_id, run_id, order_date, order_id, product_id),
  FOREIGN KEY (org_id, run_id) REFERENCES sales.reports (org_id, run_id)
);

CREATE INDEX ON sales.orders (org_id, order_date, order_id);

ALTER TABLE sales.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.reports FORCE ROW LEVEL SECURITY;
CREATE POLICY reports_tenant ON sales.reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.report_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.report_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY report_lines_tenant ON sales.report_lines
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON sales.reports TO stockroom_connector;
GRANT SELECT, INSERT ON sales.report_lines TO stockroom_connector;
