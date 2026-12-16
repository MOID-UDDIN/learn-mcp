-- 0019_billing.sql
-- Subscription plans, per-company subscriptions, checkout session ownership,
-- and idempotent Stripe webhook event tracking.

CREATE TABLE IF NOT EXISTS sales.billing_plans (
  plan_id            TEXT        PRIMARY KEY CHECK (plan_id IN ('free', 'pro', 'team')),
  display_name       TEXT        NOT NULL,
  price_cents        INT         NOT NULL CHECK (price_cents >= 0),
  monthly_tool_calls INT         NOT NULL CHECK (monthly_tool_calls > 0),
  monthly_reports    INT         NOT NULL CHECK (monthly_reports > 0),
  monthly_imports    INT         NOT NULL CHECK (monthly_imports > 0),
  max_import_rows    INT         NOT NULL CHECK (max_import_rows > 0),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO sales.billing_plans (
  plan_id, display_name, price_cents, monthly_tool_calls, monthly_reports, monthly_imports, max_import_rows
) VALUES
  ('free', 'Free', 0,    100,   2,   2,   50),
  ('pro',  'Pro',  2900, 2500,  50,  25,  1000),
  ('team', 'Team', 9900, 15000, 300, 150, 5000)
ON CONFLICT (plan_id) DO UPDATE SET
  display_name       = EXCLUDED.display_name,
  price_cents        = EXCLUDED.price_cents,
  monthly_tool_calls = EXCLUDED.monthly_tool_calls,
  monthly_reports    = EXCLUDED.monthly_reports,
  monthly_imports    = EXCLUDED.monthly_imports,
  max_import_rows    = EXCLUDED.max_import_rows;

CREATE TABLE IF NOT EXISTS sales.company_subscriptions (
  org_id                 TEXT        PRIMARY KEY,
  plan_id                TEXT        NOT NULL DEFAULT 'free' REFERENCES sales.billing_plans(plan_id),
  status                 TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'trialing', 'past_due', 'canceled')),
  stripe_customer_id     TEXT,
  stripe_subscription_id TEXT,
  current_period_start   TIMESTAMPTZ,
  current_period_end     TIMESTAMPTZ,
  last_event_created_at  BIGINT      NOT NULL DEFAULT 0,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE sales.company_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_subscriptions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_subscriptions_isolation ON sales.company_subscriptions;
CREATE POLICY company_subscriptions_isolation ON sales.company_subscriptions
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE TABLE IF NOT EXISTS sales.checkout_sessions (
  session_id         TEXT        PRIMARY KEY,
  org_id             TEXT        NOT NULL,
  plan_id            TEXT        NOT NULL REFERENCES sales.billing_plans(plan_id),
  created_by_user_id TEXT        NOT NULL,
  status             TEXT        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'expired')),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at       TIMESTAMPTZ
);

ALTER TABLE sales.checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.checkout_sessions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS checkout_sessions_isolation ON sales.checkout_sessions;
CREATE POLICY checkout_sessions_isolation ON sales.checkout_sessions
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE TABLE IF NOT EXISTS sales.stripe_events (
  event_id       TEXT        PRIMARY KEY,
  event_type     TEXT        NOT NULL,
  stripe_created BIGINT      NOT NULL,
  org_id         TEXT        NOT NULL,
  processed_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE sales.stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.stripe_events FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stripe_events_isolation ON sales.stripe_events;
CREATE POLICY stripe_events_isolation ON sales.stripe_events
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Narrow SECURITY DEFINER lookups for unauthenticated Stripe webhooks.
-- Each returns only the verified org_id (and plan_id for checkout sessions)
-- for a single server-recorded ID, never trusting client/Stripe metadata.
CREATE OR REPLACE FUNCTION sales.lookup_org_by_checkout_session(p_session_id TEXT)
RETURNS TABLE(org_id TEXT, plan_id TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = sales, pg_catalog
AS $$
  SELECT cs.org_id, cs.plan_id
  FROM sales.checkout_sessions cs
  WHERE cs.session_id = p_session_id
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION sales.lookup_org_by_stripe_subscription(p_subscription_id TEXT)
RETURNS TABLE(org_id TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = sales, pg_catalog
AS $$
  SELECT sub.org_id
  FROM sales.company_subscriptions sub
  WHERE sub.stripe_subscription_id = p_subscription_id
  LIMIT 1;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    GRANT SELECT ON sales.billing_plans TO stockroom_connector;
    GRANT SELECT, INSERT, UPDATE ON sales.company_subscriptions TO stockroom_connector;
    GRANT SELECT, INSERT, UPDATE ON sales.checkout_sessions TO stockroom_connector;
    GRANT SELECT, INSERT ON sales.stripe_events TO stockroom_connector;
    GRANT EXECUTE ON FUNCTION sales.lookup_org_by_checkout_session(TEXT) TO stockroom_connector;
    GRANT EXECUTE ON FUNCTION sales.lookup_org_by_stripe_subscription(TEXT) TO stockroom_connector;
  END IF;
END;
$$;
