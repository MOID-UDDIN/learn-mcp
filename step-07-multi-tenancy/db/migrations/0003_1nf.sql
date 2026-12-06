-- Migration 0003: 1NF — split multi-product rows, create sales.flat_1nf
--
-- What is 1NF (First Normal Form)?
-- A table is in 1NF when every cell holds exactly one atomic value.
-- staging.flat_sales violates 1NF in two rows where product_id,
-- product_name, and product_category each contain comma-separated values:
--
--   ORD-019: product_id = 'PROD-02, PROD-08'  (two products in one cell)
--   ORD-023: product_id = 'PROD-01, PROD-05'  (two products in one cell)
--
-- This migration:
--   1. Creates the sales schema.
--   2. Creates sales.flat_1nf — same shape as staging.flat_sales plus a
--      source_row_num INTEGER column that records which ctid row in staging
--      this row came from (useful for tracing split origins).
--   3. Copies all 53 single-product rows unchanged.
--   4. Splits the 2 multi-product rows into 4 individual rows.
--   5. Adds a CHECK constraint ensuring no future multi-value product_id.
--
-- After this migration: 55 − 2 (removed multi-product) + 4 (split rows) = 57
-- rows total.
--
-- Price assumption for split rows:
--   The original multi-product rows carry the unit_price of the first product.
--   The correct unit_price for each split product is taken from the product
--   catalog as it appears in other single-product rows in staging.flat_sales:
--
--     PROD-02 (Refined Sunflower Oil 5L)  → 18.50  (matches ORD-019 stored price)
--     PROD-08 (Canola Oil 5L)             → 17.20  (lookup from other rows)
--     PROD-01 (Premium Basmati Rice 25kg) → 42.00  (matches ORD-023 stored price)
--     PROD-05 (Long Grain Rice 25kg)      → 38.00  (lookup from other rows)
--
--   Quantity: each split line inherits the original row's quantity — the order
--   placed that quantity of each product, so each split row keeps the full qty.
--
-- Revenue impact: the two multi-product rows contributed only the first
-- product's value in staging. After splitting, the second products' revenue
-- is added. The total delta = (17.20 × 12) + (38.00 × 10) = 206.40 + 380.00
-- = +586.40. This is expected and documented in NOTES.md.

-- ── Schema ───────────────────────────────────────────────────────────────────

CREATE SCHEMA IF NOT EXISTS sales;

-- ── Table ────────────────────────────────────────────────────────────────────

DROP TABLE IF EXISTS sales.flat_1nf;

CREATE TABLE sales.flat_1nf (
    source_row_num  INTEGER,          -- row number from staging.flat_sales (NULL for synthetic split rows)
    org_id          TEXT        NOT NULL,
    order_id        TEXT        NOT NULL,
    order_date      DATE        NOT NULL,
    customer_id     TEXT        NOT NULL,
    customer_name   TEXT        NOT NULL,
    customer_email  TEXT        NOT NULL,
    customer_city   TEXT        NOT NULL,
    product_id      TEXT        NOT NULL
                    CONSTRAINT flat_1nf_product_id_atomic
                      CHECK (product_id NOT LIKE '%,%'),   -- enforces 1NF
    product_name    TEXT        NOT NULL,
    product_category TEXT       NOT NULL,
    unit_price      NUMERIC(10,2) NOT NULL,
    quantity        INTEGER     NOT NULL CHECK (quantity > 0),
    line_total      NUMERIC(12,2) GENERATED ALWAYS AS (unit_price * quantity) STORED
);

CREATE INDEX ON sales.flat_1nf (org_id, order_date);

-- ── Copy single-product rows unchanged ───────────────────────────────────────

INSERT INTO sales.flat_1nf
  (source_row_num, org_id, order_id, order_date,
   customer_id, customer_name, customer_email, customer_city,
   product_id, product_name, product_category, unit_price, quantity)
SELECT
  ROW_NUMBER() OVER (ORDER BY order_date, order_id, product_id)::INTEGER,
  org_id, order_id, order_date,
  customer_id, customer_name, customer_email, customer_city,
  product_id, product_name, product_category, unit_price, quantity
FROM staging.flat_sales
WHERE product_id NOT LIKE '%,%';

-- ── Split multi-product rows ──────────────────────────────────────────────────
--
-- ORD-019: 'PROD-02, PROD-08' — Refined Sunflower Oil 5L + Canola Oil 5L
--   Both are in category Oils. PROD-08's price (17.20) is known from ORD-012,
--   ORD-027, ORD-039 in staging.flat_sales.

INSERT INTO sales.flat_1nf
  (source_row_num, org_id, order_id, order_date,
   customer_id, customer_name, customer_email, customer_city,
   product_id, product_name, product_category, unit_price, quantity)
VALUES
  -- PROD-02 line (price taken from the original multi-product row)
  (NULL, 'org_demo_stockroom', 'ORD-019', '2025-06-28',
   'CUST-03', 'Islamabad Grocers', 'info@islamabadgrocers.pk', 'Islamabad',
   'PROD-02', 'Refined Sunflower Oil 5L', 'Oils', 18.50, 12),
  -- PROD-08 line (price 17.20 from catalog — other single-product rows)
  (NULL, 'org_demo_stockroom', 'ORD-019', '2025-06-28',
   'CUST-03', 'Islamabad Grocers', 'info@islamabadgrocers.pk', 'Islamabad',
   'PROD-08', 'Canola Oil 5L', 'Oils', 17.20, 12);

-- ORD-023: 'PROD-01, PROD-05' — Premium Basmati Rice 25kg + Long Grain Rice 25kg
--   Both are in category Grains. PROD-05's price (38.00) is known from ORD-004,
--   ORD-011, ORD-020, ORD-028, ORD-037 in staging.flat_sales.

INSERT INTO sales.flat_1nf
  (source_row_num, org_id, order_id, order_date,
   customer_id, customer_name, customer_email, customer_city,
   product_id, product_name, product_category, unit_price, quantity)
VALUES
  -- PROD-01 line (price taken from the original multi-product row)
  (NULL, 'org_demo_stockroom', 'ORD-023', '2025-07-30',
   'CUST-02', 'Lahore Fresh Mart', 'purchase@lahorefresh.pk', 'Lahore',
   'PROD-01', 'Premium Basmati Rice 25kg', 'Grains', 42.00, 10),
  -- PROD-05 line (price 38.00 from catalog — other single-product rows)
  (NULL, 'org_demo_stockroom', 'ORD-023', '2025-07-30',
   'CUST-02', 'Lahore Fresh Mart', 'purchase@lahorefresh.pk', 'Lahore',
   'PROD-05', 'Long Grain Rice 25kg', 'Grains', 38.00, 10);
