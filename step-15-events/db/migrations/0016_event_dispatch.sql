ALTER TABLE sales.event_outbox ADD COLUMN dispatched_at timestamptz;
CREATE INDEX event_outbox_pending ON sales.event_outbox (org_id, sequence)
  WHERE dispatched_at IS NULL;
GRANT UPDATE (dispatched_at) ON sales.event_outbox TO stockroom_connector;
