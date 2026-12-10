-- 0012_order_imports.sql
-- Background order import tracking tables, protected by FORCE RLS.
-- Keyed by (org_id, import_id, row_number) so at-least-once queue delivery is idempotent.

CREATE TABLE IF NOT EXISTS sales.imports (
  import_id     TEXT        PRIMARY KEY,
  org_id        TEXT        NOT NULL,
  user_id       TEXT        NOT NULL,
  status        TEXT        NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'processing', 'completed', 'completed_with_errors', 'refused')),
  total_rows    INT         NOT NULL CHECK (total_rows >= 0),
  rows_done     INT         NOT NULL DEFAULT 0 CHECK (rows_done >= 0),
  rows_failed   INT         NOT NULL DEFAULT 0 CHECK (rows_failed >= 0),
  status_reason TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_imports_org_user
  ON sales.imports (org_id, user_id, created_at DESC);

ALTER TABLE sales.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.imports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS imports_isolation ON sales.imports;
CREATE POLICY imports_isolation ON sales.imports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE TABLE IF NOT EXISTS sales.import_rows (
  org_id       TEXT        NOT NULL,
  import_id    TEXT        NOT NULL REFERENCES sales.imports (import_id) ON DELETE CASCADE,
  row_number   INT         NOT NULL CHECK (row_number >= 1),
  status       TEXT        NOT NULL CHECK (status IN ('succeeded', 'failed')),
  order_id     TEXT,
  error_reason TEXT,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number)
);

CREATE INDEX IF NOT EXISTS idx_import_rows_failed
  ON sales.import_rows (org_id, import_id, status, row_number);

ALTER TABLE sales.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.import_rows FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS import_rows_isolation ON sales.import_rows;
CREATE POLICY import_rows_isolation ON sales.import_rows
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON sales.imports TO stockroom_connector;
    GRANT SELECT, INSERT, UPDATE, DELETE ON sales.import_rows TO stockroom_connector;
  END IF;
END;
$$;
