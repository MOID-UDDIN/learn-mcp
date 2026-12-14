-- Migration 0009: Enable pgvector, add policy_documents and policy_passages with FORCE RLS,
-- and add description + description_embedding vector(1024) to sales.products.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS sales.policy_documents (
  org_id      TEXT        NOT NULL,
  document_id TEXT        NOT NULL,
  title       TEXT        NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

ALTER TABLE sales.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_documents FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS policy_documents_isolation ON sales.policy_documents;
CREATE POLICY policy_documents_isolation ON sales.policy_documents
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE TABLE IF NOT EXISTS sales.policy_passages (
  org_id      TEXT         NOT NULL,
  document_id TEXT         NOT NULL,
  line        INT          NOT NULL CHECK (line >= 1),
  content     TEXT         NOT NULL,
  embedding   vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id)
    REFERENCES sales.policy_documents (org_id, document_id)
    ON DELETE CASCADE
);

ALTER TABLE sales.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.policy_passages FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS policy_passages_isolation ON sales.policy_passages;
CREATE POLICY policy_passages_isolation ON sales.policy_passages
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE sales.products
  ADD COLUMN IF NOT EXISTS description TEXT;

ALTER TABLE sales.products
  ADD COLUMN IF NOT EXISTS description_embedding vector(1024);

-- Populate plain one-sentence descriptions for the sample Stockroom products
UPDATE sales.products SET description = CASE product_id
  WHEN 'PROD-01' THEN 'Aromatic extra-long aged basmati rice in 25kg bulk sacks for restaurants and foodservice.'
  WHEN 'PROD-02' THEN 'Light neutral-flavored refined sunflower cooking oil in 5L commercial jerrycans for frying and baking.'
  WHEN 'PROD-03' THEN 'Stone-ground whole wheat atta flour in 10kg bags for bakeries and retail grocers.'
  WHEN 'PROD-04' THEN 'Traditional clarified butter ghee in 1kg sealed tins requiring cool dry pantry storage.'
  WHEN 'PROD-05' THEN 'Everyday parboiled long grain white rice in 25kg sacks for high-volume institutional kitchens.'
  WHEN 'PROD-06' THEN 'Split yellow chickpea lentils (chana dal) in 5kg bags high in plant protein for wholesale buyers.'
  WHEN 'PROD-07' THEN 'Instant spray-dried full cream milk powder in 500g moisture-barrier pouches for shelf-stable dairy supply.'
  WHEN 'PROD-08' THEN 'Heart-healthy low-saturated-fat canola cooking oil in 5L foodservice jugs for commercial kitchens.'
  WHEN 'PROD-09' THEN 'Unpolished whole-grain brown basmati rice in 25kg sacks rich in fiber for health-focused grocers.'
  ELSE description
END
WHERE org_id = 'org_demo_stockroom' AND description IS NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON sales.policy_documents TO stockroom_connector;
    GRANT SELECT, INSERT, UPDATE, DELETE ON sales.policy_passages TO stockroom_connector;
  END IF;
END;
$$;
