-- Migration 0001: staging.flat_sales
--
-- Purpose: load one year of realistic fictional sales as a single flat table,
-- one row per order line, with customer and product details repeated on every row.
-- This is the "messy spreadsheet" that the normalization phases will improve.
--
-- What "flat" means here:
--   - Every row repeats the customer's name, email and city.
--   - Every row repeats the product's name, category and original list price.
--   - Some customers appear with slightly different city spellings — a real-world
--     data-quality problem caused by allowing free-text entry.
--   - A few rows put multiple products into one cell (comma-separated) — this
--     violates 1NF (First Normal Form) which says every cell should hold exactly
--     one atomic value.
--
-- All rows belong to org_id 'org_demo_stockroom' — the stable fictional demo
-- company used throughout this bootcamp.  Every subsequent migration keeps
-- org_id on every row so queries can be scoped to a single tenant.

-- Create the staging schema if it does not already exist.
-- A schema is a namespace inside the database — like a folder for tables.
CREATE SCHEMA IF NOT EXISTS staging;

-- Drop and recreate the table so the migration is idempotent when re-run
-- against a fresh branch (the migration runner prevents double-application,
-- but explicit IF NOT EXISTS / DROP + CREATE keeps the SQL self-contained).
DROP TABLE IF EXISTS staging.flat_sales;

CREATE TABLE staging.flat_sales (
    -- Tenant identifier — which company owns this row.
    org_id              TEXT        NOT NULL,

    -- Order header fields.
    order_id            TEXT        NOT NULL,
    order_date          DATE        NOT NULL,

    -- Customer fields — repeated on every line of the same order.
    customer_id         TEXT        NOT NULL,
    customer_name       TEXT        NOT NULL,
    customer_email      TEXT        NOT NULL,
    customer_city       TEXT        NOT NULL,   -- intentionally inconsistent in some rows

    -- Product fields — repeated if the same product appears in multiple orders.
    -- Intentionally denormalized: product_name and category live here, not
    -- in a separate products table.
    product_id          TEXT        NOT NULL,
    product_name        TEXT        NOT NULL,   -- may be "ProductA, ProductB" in multi-product rows
    product_category    TEXT        NOT NULL,   -- may be "CatA, CatB" in multi-product rows
    unit_price          NUMERIC(10,2) NOT NULL, -- price at time of data export (not at time of sale)

    quantity            INTEGER     NOT NULL CHECK (quantity > 0),
    line_total          NUMERIC(12,2) GENERATED ALWAYS AS (unit_price * quantity) STORED
);

-- Index that makes tenant-scoped queries fast even when the table grows.
CREATE INDEX ON staging.flat_sales (org_id, order_date);

-- ---------------------------------------------------------------------------
-- Seed data: 1 year of fictional Stockroom sales (2025-01-01 – 2025-12-31)
--
-- Design choices:
--   • 5 customers, 8 products, 4 categories.
--   • ~60 order lines spread across 12 months.
--   • customer_city deliberately inconsistent for Karachi Traders (shows update anomaly).
--   • 2 rows with comma-separated multi-product cells (shows 1NF violation).
--   • unit_price is the catalog price at export time — if a price changes later,
--     all historical rows must be updated (shows another update anomaly).
-- ---------------------------------------------------------------------------

INSERT INTO staging.flat_sales
  (org_id, order_id, order_date, customer_id, customer_name, customer_email,
   customer_city, product_id, product_name, product_category, unit_price, quantity)
VALUES

-- ── January ──────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-001','2025-01-05','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi','PROD-01','Premium Basmati Rice 25kg','Grains',42.00,10),
('org_demo_stockroom','ORD-001','2025-01-05','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi','PROD-02','Refined Sunflower Oil 5L','Oils',18.50,20),
('org_demo_stockroom','ORD-002','2025-01-12','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-03','Whole Wheat Flour 10kg','Grains',12.00,30),
('org_demo_stockroom','ORD-003','2025-01-20','CUST-03','Islamabad Grocers','info@islamabadgrocers.pk','Islamabad','PROD-04','Desi Ghee 1kg','Dairy',22.75,15),

-- ── February ─────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-004','2025-02-03','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-01','Premium Basmati Rice 25kg','Grains',42.00,25),
('org_demo_stockroom','ORD-004','2025-02-03','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-05','Long Grain Rice 25kg','Grains',38.00,10),
('org_demo_stockroom','ORD-005','2025-02-14','CUST-01','Karachi Traders','orders@karachitraders.pk','Karāchi','PROD-02','Refined Sunflower Oil 5L','Oils',18.50,15),
-- ↑ intentional city inconsistency: 'Karāchi' (with macron) vs 'Karachi'

('org_demo_stockroom','ORD-006','2025-02-22','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk','Peshawar','PROD-06','Chickpea Lentils 5kg','Pulses',9.80,40),

-- ── March ────────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-007','2025-03-01','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-04','Desi Ghee 1kg','Dairy',22.75,20),
('org_demo_stockroom','ORD-007','2025-03-01','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-07','Full Cream Milk Powder 500g','Dairy',15.60,25),
('org_demo_stockroom','ORD-008','2025-03-15','CUST-03','Islamabad Grocers','info@islamabadgrocers.pk','Islamabad','PROD-01','Premium Basmati Rice 25kg','Grains',42.00,8),
('org_demo_stockroom','ORD-009','2025-03-28','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi, Sindh','PROD-03','Whole Wheat Flour 10kg','Grains',12.00,50),
-- ↑ intentional city inconsistency: 'Karachi, Sindh' vs 'Karachi'

-- ── April ────────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-010','2025-04-05','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-02','Refined Sunflower Oil 5L','Oils',18.50,30),
('org_demo_stockroom','ORD-011','2025-04-11','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk','Peshawar','PROD-05','Long Grain Rice 25kg','Grains',38.00,20),
('org_demo_stockroom','ORD-011','2025-04-11','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk','Peshawar','PROD-06','Chickpea Lentils 5kg','Pulses',9.80,35),
('org_demo_stockroom','ORD-012','2025-04-19','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-08','Canola Oil 5L','Oils',17.20,22),

-- ── May ──────────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-013','2025-05-03','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi','PROD-01','Premium Basmati Rice 25kg','Grains',42.00,20),
('org_demo_stockroom','ORD-013','2025-05-03','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi','PROD-04','Desi Ghee 1kg','Dairy',22.75,10),
('org_demo_stockroom','ORD-014','2025-05-17','CUST-03','Islamabad Grocers','info@islamabadgrocers.pk','Islamabad','PROD-07','Full Cream Milk Powder 500g','Dairy',15.60,30),
('org_demo_stockroom','ORD-015','2025-05-25','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-03','Whole Wheat Flour 10kg','Grains',12.00,60),

-- ── June ─────────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-016','2025-06-02','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk','Peshawar','PROD-01','Premium Basmati Rice 25kg','Grains',42.00,15),
('org_demo_stockroom','ORD-017','2025-06-10','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-02','Refined Sunflower Oil 5L','Oils',18.50,18),
('org_demo_stockroom','ORD-018','2025-06-20','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi','PROD-06','Chickpea Lentils 5kg','Pulses',9.80,45),
-- Multi-product row: product_name and product_category each hold two comma-separated values.
-- This is a 1NF violation — a single cell should hold exactly one value.
('org_demo_stockroom','ORD-019','2025-06-28','CUST-03','Islamabad Grocers','info@islamabadgrocers.pk','Islamabad','PROD-02, PROD-08','Refined Sunflower Oil 5L, Canola Oil 5L','Oils, Oils',18.50,12),

-- ── July ─────────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-020','2025-07-04','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-05','Long Grain Rice 25kg','Grains',38.00,30),
('org_demo_stockroom','ORD-021','2025-07-14','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi','PROD-07','Full Cream Milk Powder 500g','Dairy',15.60,20),
('org_demo_stockroom','ORD-022','2025-07-22','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk','Peshawar','PROD-03','Whole Wheat Flour 10kg','Grains',12.00,40),
('org_demo_stockroom','ORD-022','2025-07-22','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk','Peshawar','PROD-06','Chickpea Lentils 5kg','Pulses',9.80,30),
-- Another multi-product row: two products (Grains + Pulses) bundled in one row.
('org_demo_stockroom','ORD-023','2025-07-30','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-01, PROD-05','Premium Basmati Rice 25kg, Long Grain Rice 25kg','Grains, Grains',42.00,10),

-- ── August ───────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-024','2025-08-07','CUST-03','Islamabad Grocers','info@islamabadgrocers.pk','Islamabad','PROD-04','Desi Ghee 1kg','Dairy',22.75,18),
('org_demo_stockroom','ORD-025','2025-08-15','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-02','Refined Sunflower Oil 5L','Oils',18.50,25),
('org_demo_stockroom','ORD-026','2025-08-21','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi','PROD-01','Premium Basmati Rice 25kg','Grains',42.00,30),
('org_demo_stockroom','ORD-027','2025-08-29','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk','Peshawar','PROD-08','Canola Oil 5L','Oils',17.20,28),

-- ── September ────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-028','2025-09-05','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-05','Long Grain Rice 25kg','Grains',38.00,15),
('org_demo_stockroom','ORD-029','2025-09-13','CUST-03','Islamabad Grocers','info@islamabadgrocers.pk','Islamabad','PROD-07','Full Cream Milk Powder 500g','Dairy',15.60,22),
('org_demo_stockroom','ORD-030','2025-09-20','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-01','Premium Basmati Rice 25kg','Grains',42.00,35),
('org_demo_stockroom','ORD-031','2025-09-27','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi','PROD-03','Whole Wheat Flour 10kg','Grains',12.00,25),

-- ── October ──────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-032','2025-10-04','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk','Peshawar','PROD-04','Desi Ghee 1kg','Dairy',22.75,12),
('org_demo_stockroom','ORD-033','2025-10-11','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-06','Chickpea Lentils 5kg','Pulses',9.80,50),
('org_demo_stockroom','ORD-034','2025-10-19','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-07','Full Cream Milk Powder 500g','Dairy',15.60,20),
('org_demo_stockroom','ORD-035','2025-10-28','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi','PROD-02','Refined Sunflower Oil 5L','Oils',18.50,20),

-- ── November ─────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-036','2025-11-05','CUST-03','Islamabad Grocers','info@islamabadgrocers.pk','Islamabad','PROD-01','Premium Basmati Rice 25kg','Grains',42.00,22),
('org_demo_stockroom','ORD-037','2025-11-12','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk','Peshawar','PROD-05','Long Grain Rice 25kg','Grains',38.00,18),
('org_demo_stockroom','ORD-038','2025-11-18','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-04','Desi Ghee 1kg','Dairy',22.75,15),
('org_demo_stockroom','ORD-039','2025-11-26','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-08','Canola Oil 5L','Oils',17.20,32),
('org_demo_stockroom','ORD-039','2025-11-26','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-03','Whole Wheat Flour 10kg','Grains',12.00,40),

-- ── December ─────────────────────────────────────────────────────────────────
('org_demo_stockroom','ORD-040','2025-12-03','CUST-01','Karachi Traders','orders@karachitraders.pk','Karachi','PROD-01','Premium Basmati Rice 25kg','Grains',42.00,40),
('org_demo_stockroom','ORD-041','2025-12-09','CUST-05','Peshawar Bazaar','bazaar@peshawarbazaar.pk','Peshawar','PROD-07','Full Cream Milk Powder 500g','Dairy',15.60,25),
('org_demo_stockroom','ORD-042','2025-12-15','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-02','Refined Sunflower Oil 5L','Oils',18.50,20),
('org_demo_stockroom','ORD-042','2025-12-15','CUST-02','Lahore Fresh Mart','purchase@lahorefresh.pk','Lahore','PROD-06','Chickpea Lentils 5kg','Pulses',9.80,40),
('org_demo_stockroom','ORD-043','2025-12-20','CUST-03','Islamabad Grocers','info@islamabadgrocers.pk','Islamabad','PROD-04','Desi Ghee 1kg','Dairy',22.75,20),
('org_demo_stockroom','ORD-044','2025-12-28','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-01','Premium Basmati Rice 25kg','Grains',42.00,50),
('org_demo_stockroom','ORD-044','2025-12-28','CUST-04','Rawalpindi Wholesale','rw@rawalpindiwhole.pk','Rawalpindi','PROD-05','Long Grain Rice 25kg','Grains',38.00,25);
