ALTER TABLE sales.reports
  ADD COLUMN through_year integer,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  DROP CONSTRAINT reports_status_check,
  ADD CHECK (status IN ('queued', 'input_required', 'reading', 'summarizing',
    'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));

CREATE FUNCTION sales.touch_report() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;

CREATE TRIGGER touch_report BEFORE UPDATE ON sales.reports
  FOR EACH ROW EXECUTE FUNCTION sales.touch_report();
