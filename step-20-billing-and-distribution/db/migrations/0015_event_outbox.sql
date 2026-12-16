CREATE TABLE sales.event_outbox (
  org_id text NOT NULL,
  event_id uuid NOT NULL DEFAULT gen_random_uuid(),
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  user_id text NOT NULL,
  request_id uuid NOT NULL,
  name text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  dedup_key text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  data jsonb NOT NULL,
  PRIMARY KEY (org_id, event_id),
  UNIQUE (org_id, name, dedup_key)
);

CREATE INDEX event_outbox_recent ON sales.event_outbox (org_id, sequence DESC);
ALTER TABLE sales.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY event_outbox_isolation ON sales.event_outbox
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT ON sales.event_outbox TO stockroom_connector;
