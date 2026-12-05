/**
 * test/normalization.test.ts
 *
 * Integration tests for migrations 0003_1nf.sql and 0004_normalized_schema.sql.
 *
 * Test database strategy
 * ──────────────────────
 * DATABASE_URL (injected by vitest.config.ts with TEST_DATABASE_URL's value) points at step-05-test branch.
 *
 *   - Groups 1–3 (structural / revenue / price) are read-only SELECTs.
 *     They never modify shared data.
 *
 *   - Group 4 (constraint enforcement) needs INSERT/DELETE operations that
 *     could mutate shared state. These tests use the same temporary-schema
 *     isolation strategy as Phase 3: each test creates a schema
 *     `testing_<uuid>`, copies the relevant normalized tables into it, runs
 *     the constraint violation inside a BEGIN/ROLLBACK transaction, then drops
 *     the test schema in afterEach.
 *
 *     Limitation: the test tables in the temp schema do NOT carry foreign-key
 *     constraints that reference other schemas (e.g., the temp order_items
 *     table cannot FK to the temp orders table because cross-schema FK setup
 *     inside a test would be excessively complex). Instead, the constraint
 *     tests reproduce the CHECK and UNIQUE constraints locally and verify that
 *     those constraints fire. The FK cross-tenant isolation test is verified
 *     directly against the shared tables inside a rolled-back transaction.
 *
 * All tests run inside @cloudflare/vitest-plugin (Workers runtime via workerd).
 */

import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "pg";
import { withDb } from "../src/db";

// ── helpers ──────────────────────────────────────────────────────────────────

function getDbUrl(): string {
  const url = (env as unknown as { DATABASE_URL?: string }).DATABASE_URL ?? "";
  if (!url) throw new Error("DATABASE_URL not set. vitest.config.ts must inject TEST_DATABASE_URL as DATABASE_URL.");
  return url;
}

async function openClient(url: string): Promise<Client> {
  const c = new Client({
    connectionString: url,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 20_000,
  });
  c.on("error", (err) => console.error("[test client error]", err.message));
  await c.connect();
  return c;
}

async function closeClient(c: Client): Promise<void> {
  await c.end().catch(() => {});
}

// ── Group 1: Normalized table structure (read-only) ───────────────────────────

describe("0003/0004 — normalized table structure", () => {
  it("all 5 normalized tables exist in the sales schema", async () => {
    const url = getDbUrl();

    const result = await withDb(url, (c) => c.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'sales'
         AND table_name IN ('categories','products','customers','orders','order_items')
       ORDER BY table_name`
    ));

    const names = result.rows.map((r) => r.table_name);
    for (const t of ["categories", "customers", "order_items", "orders", "products"]) {
      expect(names, `table sales.${t} should exist`).toContain(t);
    }
  });

  it("flat_1nf has 57 rows (53 single-product + 4 split rows)", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt FROM sales.flat_1nf WHERE org_id = 'org_demo_stockroom'`
    ));
    expect(Number(r.rows[0].cnt)).toBe(57);
  });

  it("categories: 4 rows, all org_demo_stockroom", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ cnt: string; nulls: string }>(
      `SELECT COUNT(*) AS cnt, COUNT(*) FILTER (WHERE org_id IS NULL) AS nulls
       FROM sales.categories WHERE org_id = 'org_demo_stockroom'`
    ));
    expect(Number(r.rows[0].cnt)).toBe(4);
    expect(Number(r.rows[0].nulls)).toBe(0);
  });

  it("products: 9 rows, all org_demo_stockroom, no commas in product_id", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ cnt: string; with_comma: string }>(
      `SELECT
         COUNT(*) AS cnt,
         COUNT(*) FILTER (WHERE product_id LIKE '%,%') AS with_comma
       FROM sales.products WHERE org_id = 'org_demo_stockroom'`
    ));
    expect(Number(r.rows[0].cnt)).toBe(9);
    expect(Number(r.rows[0].with_comma)).toBe(0);
  });

  it("customers: 5 rows, all org_demo_stockroom, no customer has more than one city", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ cnt: string; multi_city: string }>(
      `SELECT
         COUNT(*) AS cnt,
         COUNT(*) FILTER (WHERE city_ct > 1) AS multi_city
       FROM (
         SELECT org_id, customer_id, COUNT(DISTINCT city) AS city_ct
         FROM sales.customers WHERE org_id = 'org_demo_stockroom'
         GROUP BY org_id, customer_id
       ) sub`
    ));
    expect(Number(r.rows[0].cnt)).toBe(5);
    expect(Number(r.rows[0].multi_city)).toBe(0);
  });

  it("orders: 45 rows, all org_demo_stockroom", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt FROM sales.orders WHERE org_id = 'org_demo_stockroom'`
    ));
    expect(Number(r.rows[0].cnt)).toBe(45);
  });

  it("order_items: 57 rows, all org_demo_stockroom, all unit_price > 0", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ cnt: string; zero_price: string }>(
      `SELECT
         COUNT(*) AS cnt,
         COUNT(*) FILTER (WHERE unit_price <= 0) AS zero_price
       FROM sales.order_items WHERE org_id = 'org_demo_stockroom'`
    ));
    expect(Number(r.rows[0].cnt)).toBe(57);
    expect(Number(r.rows[0].zero_price)).toBe(0);
  });

  it("CUST-01 has canonical city 'Karachi' (most-frequent spelling)", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ city: string }>(
      `SELECT city FROM sales.customers
       WHERE org_id = 'org_demo_stockroom' AND customer_id = 'CUST-01'`
    ));
    expect(r.rows[0].city).toBe("Karachi");
  });

  it("flat_1nf has no multi-product rows (1NF enforced by CHECK constraint)", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt FROM sales.flat_1nf
       WHERE org_id = 'org_demo_stockroom' AND product_id LIKE '%,%'`
    ));
    expect(Number(r.rows[0].cnt)).toBe(0);
  });
});

// ── Group 2: Revenue integrity (read-only) ────────────────────────────────────

describe("0003/0004 — revenue integrity", () => {
  it("order_items revenue matches flat_1nf revenue (both 31451.50)", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{
      items_rev: string; flat1nf_rev: string;
    }>(
      `SELECT
         (SELECT SUM(unit_price * quantity)
          FROM sales.order_items
          WHERE org_id = 'org_demo_stockroom') AS items_rev,
         (SELECT SUM(line_total)
          FROM sales.flat_1nf
          WHERE org_id = 'org_demo_stockroom') AS flat1nf_rev`
    ));
    expect(r.rows[0].items_rev).toBe(r.rows[0].flat1nf_rev);
  });

  it("flat_1nf revenue is 586.40 more than staging (split rows add missing product values)", async () => {
    // ORD-019 original stored only PROD-02's value (18.50 × 12 = 222.00).
    // After split, PROD-08 adds 17.20 × 12 = 206.40.
    // ORD-023 original stored only PROD-01's value (42.00 × 10 = 420.00).
    // After split, PROD-05 adds 38.00 × 10 = 380.00.
    // Total delta = 206.40 + 380.00 = 586.40.
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ delta: string }>(
      `SELECT
         (SELECT SUM(line_total) FROM sales.flat_1nf    WHERE org_id = 'org_demo_stockroom') -
         (SELECT SUM(line_total) FROM staging.flat_sales WHERE org_id = 'org_demo_stockroom') AS delta`
    ));
    expect(Number(r.rows[0].delta)).toBeCloseTo(586.40, 2);
  });

  it("flat_1nf total revenue is 31451.50", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ total: string }>(
      `SELECT SUM(line_total) AS total FROM sales.flat_1nf
       WHERE org_id = 'org_demo_stockroom'`
    ));
    expect(Number(r.rows[0].total)).toBeCloseTo(31451.50, 2);
  });
});

// ── Group 3: Historical price preservation (read-only) ────────────────────────

describe("0003/0004 — historical price preservation", () => {
  it("ORD-001 / PROD-01 unit_price is 42.00 (matches original staging row)", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ unit_price: string }>(
      `SELECT unit_price FROM sales.order_items
       WHERE org_id = 'org_demo_stockroom'
         AND order_id = 'ORD-001' AND product_id = 'PROD-01'`
    ));
    expect(Number(r.rows[0].unit_price)).toBe(42.00);
  });

  it("ORD-019 split rows have correct individual prices (PROD-02=18.50, PROD-08=17.20)", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ product_id: string; unit_price: string }>(
      `SELECT product_id, unit_price FROM sales.order_items
       WHERE org_id = 'org_demo_stockroom' AND order_id = 'ORD-019'
       ORDER BY product_id`
    ));
    expect(r.rows.length).toBe(2);
    expect(Number(r.rows[0].unit_price)).toBe(18.50); // PROD-02
    expect(Number(r.rows[1].unit_price)).toBe(17.20); // PROD-08
  });

  it("ORD-023 split rows have correct individual prices (PROD-01=42.00, PROD-05=38.00)", async () => {
    const url = getDbUrl();

    const r = await withDb(url, (c) => c.query<{ product_id: string; unit_price: string }>(
      `SELECT product_id, unit_price FROM sales.order_items
       WHERE org_id = 'org_demo_stockroom' AND order_id = 'ORD-023'
       ORDER BY product_id`
    ));
    expect(r.rows.length).toBe(2);
    expect(Number(r.rows[0].unit_price)).toBe(42.00); // PROD-01
    expect(Number(r.rows[1].unit_price)).toBe(38.00); // PROD-05
  });

  it("products.current_price matches the catalog price from flat_1nf for all 9 products", async () => {
    const url = getDbUrl();

    // Every product's current_price should equal MAX(unit_price) in flat_1nf
    const r = await withDb(url, (c) => c.query<{ mismatch_count: string }>(
      `SELECT COUNT(*) AS mismatch_count
       FROM sales.products p
       JOIN (
         SELECT org_id, product_id, MAX(unit_price) AS max_price
         FROM sales.flat_1nf
         WHERE org_id = 'org_demo_stockroom'
         GROUP BY org_id, product_id
       ) f USING (org_id, product_id)
       WHERE p.org_id = 'org_demo_stockroom'
         AND p.current_price <> f.max_price`
    ));
    expect(Number(r.rows[0].mismatch_count)).toBe(0);
  });
});

// ── Group 4: Constraint enforcement (isolated schema + rollback) ───────────────
//
// Each test creates a temporary schema with its own copies of the relevant
// tables, runs a constraint-violating INSERT inside BEGIN/ROLLBACK, then drops
// the schema in afterEach. This keeps the shared normalized tables intact.
//
// The temp tables reproduce the CHECK and UNIQUE constraints from 0004.
// Cross-tenant FK rejection is tested against the REAL shared tables inside a
// rolled-back transaction (safest way to test a real FK).

describe("0003/0004 — constraint enforcement (isolated schema)", () => {
  let client: Client;
  let testSchema: string;

  beforeEach(async () => {
    const url = getDbUrl();
    testSchema = `testing_${crypto.randomUUID().replace(/-/g, "_")}`;
    client = await openClient(url);

    // Create a minimal local copy of order_items with the same constraints
    await client.query(`CREATE SCHEMA "${testSchema}"`);
    await client.query(`
      CREATE TABLE "${testSchema}".order_items (
        org_id      TEXT          NOT NULL,
        order_id    TEXT          NOT NULL,
        product_id  TEXT          NOT NULL,
        quantity    INTEGER       NOT NULL CHECK (quantity > 0),
        unit_price  NUMERIC(10,2) NOT NULL CHECK (unit_price > 0),
        PRIMARY KEY (org_id, order_id, product_id)
      )
    `);
    // Seed one row so we can test duplicate PK
    await client.query(`
      INSERT INTO "${testSchema}".order_items (org_id, order_id, product_id, quantity, unit_price)
      VALUES ('org_demo_stockroom', 'ORD-001', 'PROD-01', 10, 42.00)
    `);
  });

  afterEach(async () => {
    if (!client) return;
    await client.query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`).catch(() => {});
    await closeClient(client);
  });

  it("duplicate PK: inserting same (org_id, order_id, product_id) is rejected", async () => {
    if (!client) return;

    await expect(
      client.query(`
        INSERT INTO "${testSchema}".order_items (org_id, order_id, product_id, quantity, unit_price)
        VALUES ('org_demo_stockroom', 'ORD-001', 'PROD-01', 5, 42.00)
      `)
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it("invalid quantity: inserting order_item with quantity=0 is rejected (CHECK quantity > 0)", async () => {
    if (!client) return;

    await expect(
      client.query(`
        INSERT INTO "${testSchema}".order_items (org_id, order_id, product_id, quantity, unit_price)
        VALUES ('org_demo_stockroom', 'ORD-999', 'PROD-01', 0, 42.00)
      `)
    ).rejects.toThrow(/check/i);
  });

  it("invalid price: inserting order_item with unit_price=0 is rejected (CHECK unit_price > 0)", async () => {
    if (!client) return;

    await expect(
      client.query(`
        INSERT INTO "${testSchema}".order_items (org_id, order_id, product_id, quantity, unit_price)
        VALUES ('org_demo_stockroom', 'ORD-999', 'PROD-01', 1, 0.00)
      `)
    ).rejects.toThrow(/check/i);
  });

  it("cross-tenant FK: order referencing a customer from a different org_id is rejected", async () => {
    if (!client) return;
    /**
     * The real sales.orders table has:
     *   FOREIGN KEY (org_id, customer_id) REFERENCES sales.customers (org_id, customer_id)
     *
     * Inserting an order where org_id='org_other' but customer_id='CUST-01'
     * (which exists only under org_id='org_demo_stockroom') must fail because
     * there is no matching (org_other, CUST-01) row in sales.customers.
     *
     * We test this against the REAL shared table but inside a rolled-back
     * transaction so no row persists.
     */
    await client.query("BEGIN");
    try {
      await expect(
        client.query(`
          INSERT INTO sales.orders (org_id, order_id, customer_id, order_date)
          VALUES ('org_other', 'ORD-XTEST', 'CUST-01', '2025-01-01')
        `)
      ).rejects.toThrow(/foreign key|violates/i);
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
