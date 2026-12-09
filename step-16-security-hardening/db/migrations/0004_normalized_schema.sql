-- Migration 0004: 2NF & 3NF — create normalized sales schema
--
-- ── Background: What are 2NF and 3NF? ────────────────────────────────────────
--
-- Second Normal Form (2NF):
--   A table in 1NF is in 2NF when every non-key column depends on the WHOLE
--   primary key, not just part of it. In a flat order-line table with a
--   composite key of (order_id, product_id), the violation is:
--
--   • customer_name, customer_email, customer_city depend only on customer_id
--     (part of the key via order → customer), not on the product.
--   • product_name, product_category, unit_price depend only on product_id.
--
--   Fix: move each group of partial-dependent columns into its own table.
--
-- Third Normal Form (3NF):
--   A table in 2NF is in 3NF when every non-key column depends DIRECTLY on
--   the primary key, not transitively through another non-key column.
--   In a products table, the violation is:
--
--   • category_name depends on category_id, which depends on product_id.
--     So category_name → category_id → product_id: a transitive dependency.
--
--   Fix: move categories into their own table; products references it via FK.
--
-- ── Functional dependencies in flat_1nf (before normalization) ───────────────
--
--   order_id      → order_date, customer_id
--   customer_id   → customer_name, customer_email, customer_city
--   product_id    → product_name, product_category, unit_price (catalog price)
--   category_id   → category_name        (3NF violation via product_id → category_id → category_name)
--   (order_id, product_id) → quantity, unit_price (the sale-time price, kept on order_items)
--
-- ── Tables created ────────────────────────────────────────────────────────────
--
--   sales.categories  — eliminates the transitive dependency (3NF)
--   sales.products    — 2NF: product facts extracted from order lines
--   sales.customers   — 2NF: customer facts extracted from order lines
--   sales.orders      — 2NF: order header facts extracted from order lines
--   sales.order_items — the residual fact: (order, product) → (qty, sale price)
--
-- All tables carry org_id so every query can be scoped to one tenant (the
-- multi-tenant design from the rest of the codebase is preserved).
--
-- ── City resolution rule ──────────────────────────────────────────────────────
--
--   CUST-01 (Karachi Traders) appears with three city spellings:
--     'Karachi'       — 10 rows  ← most frequent → canonical
--     'Karāchi'       —  1 row
--     'Karachi, Sindh'—  1 row
--
--   Rule: use the city spelling with the highest row count per customer.
--   Ties are broken by alphabetical order (the first value alphabetically wins).
--   This is implemented with RANK() OVER (PARTITION BY customer_id ORDER BY
--   cnt DESC, customer_city ASC) and keeping rank = 1.

-- ── categories ────────────────────────────────────────────────────────────────

CREATE TABLE sales.categories (
    org_id      TEXT NOT NULL,
    category_id TEXT NOT NULL,   -- slugified name: lower-case, spaces → underscores
    name        TEXT NOT NULL,
    PRIMARY KEY (org_id, category_id),
    UNIQUE      (org_id, name)
);

INSERT INTO sales.categories (org_id, category_id, name)
SELECT DISTINCT
    org_id,
    LOWER(REPLACE(product_category, ' ', '_')) AS category_id,
    product_category                            AS name
FROM sales.flat_1nf
WHERE org_id = 'org_demo_stockroom'
ORDER BY 1, 2;

-- ── products ──────────────────────────────────────────────────────────────────
--
-- current_price: use MAX(unit_price) per product. In this dataset every
-- product has exactly one price across all rows, so MAX = that single price.
-- Using MAX is defensive: if any future row had a price correction, MAX picks
-- the highest (most recent by convention). The original sale price is
-- preserved separately on order_items.unit_price.

CREATE TABLE sales.products (
    org_id          TEXT          NOT NULL,
    product_id      TEXT          NOT NULL,
    category_id     TEXT          NOT NULL,
    name            TEXT          NOT NULL,
    current_price   NUMERIC(10,2) NOT NULL,
    PRIMARY KEY (org_id, product_id),
    UNIQUE      (org_id, name),
    FOREIGN KEY (org_id, category_id) REFERENCES sales.categories (org_id, category_id)
);

INSERT INTO sales.products (org_id, product_id, category_id, name, current_price)
SELECT
    org_id,
    product_id,
    LOWER(REPLACE(product_category, ' ', '_')) AS category_id,
    product_name                               AS name,
    MAX(unit_price)                            AS current_price
FROM sales.flat_1nf
WHERE org_id = 'org_demo_stockroom'
GROUP BY org_id, product_id, product_category, product_name
ORDER BY 1, 2;

-- ── customers ─────────────────────────────────────────────────────────────────
--
-- City is resolved by frequency. The window function assigns rank=1 to the
-- most-frequent city per customer; ties are broken alphabetically.

CREATE TABLE sales.customers (
    org_id      TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    name        TEXT NOT NULL,
    email       TEXT NOT NULL,
    city        TEXT NOT NULL,
    PRIMARY KEY (org_id, customer_id),
    UNIQUE      (org_id, email)
);

WITH city_counts AS (
    SELECT
        org_id,
        customer_id,
        customer_name,
        customer_email,
        customer_city,
        COUNT(*) AS cnt
    FROM sales.flat_1nf
    WHERE org_id = 'org_demo_stockroom'
    GROUP BY org_id, customer_id, customer_name, customer_email, customer_city
),
ranked AS (
    SELECT *,
        RANK() OVER (
            PARTITION BY org_id, customer_id
            ORDER BY cnt DESC, customer_city ASC
        ) AS rnk
    FROM city_counts
)
INSERT INTO sales.customers (org_id, customer_id, name, email, city)
SELECT org_id, customer_id, customer_name, customer_email, customer_city
FROM ranked
WHERE rnk = 1
ORDER BY org_id, customer_id;

-- ── orders ────────────────────────────────────────────────────────────────────

CREATE TABLE sales.orders (
    org_id      TEXT NOT NULL,
    order_id    TEXT NOT NULL,
    customer_id TEXT NOT NULL,
    order_date  DATE NOT NULL,
    PRIMARY KEY (org_id, order_id),
    FOREIGN KEY (org_id, customer_id) REFERENCES sales.customers (org_id, customer_id)
);

CREATE INDEX ON sales.orders (org_id, customer_id);

INSERT INTO sales.orders (org_id, order_id, customer_id, order_date)
SELECT DISTINCT org_id, order_id, customer_id, order_date
FROM sales.flat_1nf
WHERE org_id = 'org_demo_stockroom'
ORDER BY 1, 4, 2;

-- ── order_items ───────────────────────────────────────────────────────────────
--
-- unit_price here is the SALE price — what the customer was actually charged.
-- This is intentionally different from products.current_price (the current
-- catalog price). Keeping the sale price on the item is correct: a price
-- change should not retroactively alter historical revenue figures.

CREATE TABLE sales.order_items (
    org_id      TEXT          NOT NULL,
    order_id    TEXT          NOT NULL,
    product_id  TEXT          NOT NULL,
    quantity    INTEGER       NOT NULL CHECK (quantity > 0),
    unit_price  NUMERIC(10,2) NOT NULL CHECK (unit_price > 0),
    PRIMARY KEY (org_id, order_id, product_id),
    FOREIGN KEY (org_id, order_id)    REFERENCES sales.orders   (org_id, order_id),
    FOREIGN KEY (org_id, product_id)  REFERENCES sales.products (org_id, product_id)
);

CREATE INDEX ON sales.order_items (org_id, product_id);
CREATE INDEX ON sales.order_items (org_id, order_id);

INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT org_id, order_id, product_id, quantity, unit_price
FROM sales.flat_1nf
WHERE org_id = 'org_demo_stockroom'
ORDER BY 1, 2, 3;
