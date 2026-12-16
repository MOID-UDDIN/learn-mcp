DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_event_dispatch') THEN
    CREATE ROLE stockroom_event_dispatch NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;

GRANT stockroom_event_dispatch TO stockroom_connector WITH INHERIT FALSE, SET TRUE;
GRANT USAGE ON SCHEMA sales TO stockroom_event_dispatch;
GRANT SELECT (org_id, tier, database_binding_name) ON sales.tenants TO stockroom_event_dispatch;
GRANT SELECT (org_id, user_id, request_id, event_id, dispatched_at, sequence)
  ON sales.event_outbox TO stockroom_event_dispatch;
