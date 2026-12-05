/**
 * test/flat-sales.test.ts
 *
 * Integration tests for migration 0001_staging_flat_sales.
 *
 * Test database strategy
 * ──────────────────────
 * These tests run against DATABASE_URL (injected by vitest.config.ts with TEST_DATABASE_URL's value).
 * Mutation tests (anomaly demonstrations) are isolated by creating a
 * temporary schema named `testing_<uuid>` at the start of each test and
 * dropping it in `afterEach`. This keeps the shared staging.flat_sales
 * data intact while letting each test own its own copy of the table.
 *
 * TEST_DATABASE_URL (step-05-test branch) is now available. Mutation tests use the temporary-schema strategy for isolation within that branch.
 *
 * All tests run inside @cloudflare/vitest-plugin (Workers runtime via
 * workerd), exercising the real pg + nodejs_compat stack.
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

/** Open a plain Client (not through withDb) for setup/teardown that spans
 *  multiple queries without the auto-close behaviour of withDb. */
async function openClient(url: string): Promise<Client> {
  const c = new Client({
    connectionString: url,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 20_000,
  });
  c.on("error", (err) => {
    console.error("[test client error]", err.message);
  });
  await c.connect();
  return c;
}

async function closeClient(c: Client): Promise<void> {
  await c.end().catch(() => {});
}

// ── migration verification ────────────────────────────────────────────────────

describe("0001_staging_flat_sales — migration structure", () => {
  it("staging.flat_sales exists and has the expected columns", async () => {
    const url = getDbUrl();

    const result = await withDb(url, (c) => c.query<{
      column_name: string; data_type: string; is_nullable: string;
    }>(
      `SELECT column_name, data_type, is_nullable
       FROM information_schema.columns
       WHERE table_schema = 'staging' AND table_name = 'flat_sales'
       ORDER BY ordinal_position`
    ));

    const cols = result.rows.map((r) => r.column_name);
    // Required columns
    for (const col of [
      "org_id","order_id","order_date",
      "customer_id","customer_name","customer_email","customer_city",
      "product_id","product_name","product_category","unit_price",
      "quantity","line_total",
    ]) {
      expect(cols, `column ${col} should exist`).toContain(col);
    }

    // line_total must be generated (not nullable stored column)
    const lt = result.rows.find((r) => r.column_name === "line_total");
    expect(lt?.data_type).toMatch(/numeric/i);
  });

  it("staging.flat_sales contains exactly 55 rows for org_demo_stockroom", async () => {
    const url = getDbUrl();

    const result = await withDb(url, (c) => c.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt FROM staging.flat_sales
       WHERE org_id = 'org_demo_stockroom'`
    ));
    expect(Number(result.rows[0].cnt)).toBe(55);
  });

  it("date range spans all 12 months of 2025", async () => {
    const url = getDbUrl();

    const result = await withDb(url, (c) => c.query<{
      min_date: string; max_date: string; months: string;
    }>(
      `SELECT
         MIN(order_date)::text AS min_date,
         MAX(order_date)::text AS max_date,
         COUNT(DISTINCT DATE_TRUNC('month', order_date)) AS months
       FROM staging.flat_sales
       WHERE org_id = 'org_demo_stockroom'`
    ));
    expect(result.rows[0].min_date).toBe("2025-01-05");
    expect(result.rows[0].max_date).toBe("2025-12-30");
    expect(Number(result.rows[0].months)).toBe(12);
  });

  it("contains 5 distinct customers", async () => {
    const url = getDbUrl();

    const result = await withDb(url, (c) => c.query<{ cnt: string }>(
      `SELECT COUNT(DISTINCT customer_id) AS cnt
       FROM staging.flat_sales
       WHERE org_id = 'org_demo_stockroom'`
    ));
    expect(Number(result.rows[0].cnt)).toBe(5);
  });

  it("contains 9 distinct product IDs (multi-product cells count as one row not two IDs)", async () => {
    const url = getDbUrl();

    // Count rows where product_id is a single atomic value (no comma)
    const result = await withDb(url, (c) => c.query<{ cnt: string }>(
      `SELECT COUNT(DISTINCT product_id) AS cnt
       FROM staging.flat_sales
       WHERE org_id = 'org_demo_stockroom'
         AND product_id NOT LIKE '%,%'`
    ));
    expect(Number(result.rows[0].cnt)).toBe(9);
  });

  it("city inconsistency: Karachi Traders appears with 3 different city spellings", async () => {
    const url = getDbUrl();

    const result = await withDb(url, (c) => c.query<{
      customer_city: string; cnt: string;
    }>(
      `SELECT customer_city, COUNT(*) AS cnt
       FROM staging.flat_sales
       WHERE org_id = 'org_demo_stockroom'
         AND customer_id = 'CUST-01'
       GROUP BY customer_city
       ORDER BY customer_city`
    ));
    // Should have 3 distinct spellings: 'Karachi', 'Karāchi', 'Karachi, Sindh'
    expect(result.rows.length).toBe(3);
  });

  it("multi-product rows: 2 rows have a comma in product_id", async () => {
    const url = getDbUrl();

    const result = await withDb(url, (c) => c.query<{ cnt: string }>(
      `SELECT COUNT(*) AS cnt
       FROM staging.flat_sales
       WHERE org_id = 'org_demo_stockroom'
         AND product_id LIKE '%,%'`
    ));
    expect(Number(result.rows[0].cnt)).toBe(2);
  });

  it("line_total is computed correctly (unit_price × quantity)", async () => {
    const url = getDbUrl();

    // Every row: line_total should equal unit_price * quantity
    const result = await withDb(url, (c) => c.query<{ mismatch_count: string }>(
      `SELECT COUNT(*) AS mismatch_count
       FROM staging.flat_sales
       WHERE org_id = 'org_demo_stockroom'
         AND line_total <> unit_price * quantity`
    ));
    expect(Number(result.rows[0].mismatch_count)).toBe(0);
  });
});

// ── anomaly demonstrations (isolated schema per test) ────────────────────────

/**
 * Each anomaly test creates its own schema `testing_<uuid>`, copies the flat
 * sales data into it, runs the demonstration inside a transaction that is
 * always rolled back, then drops the schema in afterEach.
 *
 * This means:
 *  - staging.flat_sales is NEVER modified.
 *  - Each test starts from a clean identical snapshot.
 *  - If a test crashes, the afterEach still drops the schema.
 */

describe("Flat-sales anomaly demonstrations (isolated test schema)", () => {
  let client: Client;
  let testSchema: string;

  beforeEach(async () => {
    const url = getDbUrl();
    testSchema = `testing_${crypto.randomUUID().replace(/-/g, "_")}`;
    client = await openClient(url);

    // Create a fresh schema and copy staging data into it
    await client.query(`CREATE SCHEMA "${testSchema}"`);
    await client.query(
      `CREATE TABLE "${testSchema}".flat_sales (LIKE staging.flat_sales INCLUDING ALL)`
    );
    // GENERATED columns can't be inserted directly — exclude line_total
    await client.query(
      `INSERT INTO "${testSchema}".flat_sales
         (org_id, order_id, order_date, customer_id, customer_name,
          customer_email, customer_city, product_id, product_name,
          product_category, unit_price, quantity)
       SELECT
         org_id, order_id, order_date, customer_id, customer_name,
         customer_email, customer_city, product_id, product_name,
         product_category, unit_price, quantity
       FROM staging.flat_sales
       WHERE org_id = 'org_demo_stockroom'`
    );
  });

  afterEach(async () => {
    if (!client) return;
    // Always drop the test schema to avoid leaving orphaned schemas on Neon
    await client.query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`).catch(() => {});
    await closeClient(client);
  });

  // ── UPDATE ANOMALY ──────────────────────────────────────────────────────────
  it("UPDATE anomaly: changing a customer city requires updating every row for that customer", async () => {
    if (!client) return;
    /**
     * What is an update anomaly?
     * In a flat table, the same fact is stored many times. The customer's city
     * is repeated on every order line they placed. If Karachi Traders moves to
     * a new city, you must update every row — if you miss even one row, the
     * database now disagrees with itself about where the customer is located.
     *
     * SQL explanation:
     *   BEGIN / ROLLBACK — we wrap the update in a transaction and roll it back
     *   at the end so the demo data stays intact.
     *
     *   UPDATE ... SET customer_city = 'Karachi City' WHERE customer_id = 'CUST-01'
     *   This touches EVERY row for that customer — not just one record in a
     *   customers table, but all 15+ order-line rows.
     *
     *   The SELECT afterwards counts how many distinct city values remain.
     *   A normalized design would have exactly 1 row to update.
     */
    await client.query("BEGIN");
    try {
      // Before: how many rows and distinct cities for CUST-01?
      const before = await client.query<{ row_count: string; city_count: string }>(
        `SELECT COUNT(*) AS row_count,
                COUNT(DISTINCT customer_city) AS city_count
         FROM "${testSchema}".flat_sales
         WHERE org_id = 'org_demo_stockroom' AND customer_id = 'CUST-01'`
      );
      const rowsBefore = Number(before.rows[0].row_count);
      const citiesBefore = Number(before.rows[0].city_count);
      expect(rowsBefore).toBeGreaterThan(1);    // multiple rows to update
      expect(citiesBefore).toBeGreaterThan(1);  // already inconsistent

      // The "update" — fix all spellings to a new canonical city
      const updateResult = await client.query(
        `UPDATE "${testSchema}".flat_sales
         SET customer_city = 'Karachi City'
         WHERE org_id = 'org_demo_stockroom' AND customer_id = 'CUST-01'`
      );
      // Every row for CUST-01 was touched — that's the anomaly
      expect(updateResult.rowCount).toBe(rowsBefore);

      // After update: only 1 distinct city
      const after = await client.query<{ city_count: string }>(
        `SELECT COUNT(DISTINCT customer_city) AS city_count
         FROM "${testSchema}".flat_sales
         WHERE org_id = 'org_demo_stockroom' AND customer_id = 'CUST-01'`
      );
      expect(Number(after.rows[0].city_count)).toBe(1);

      console.log(
        `[UPDATE anomaly] CUST-01 had ${rowsBefore} rows with ${citiesBefore} different city spellings.`,
        `UPDATE touched ${updateResult.rowCount} rows to fix one customer's city.`,
        "In a normalized design, only 1 row in a customers table would need changing."
      );
    } finally {
      await client.query("ROLLBACK"); // restore test data
    }
  });

  // ── INSERT ANOMALY ──────────────────────────────────────────────────────────
  it("INSERT anomaly: cannot record a new product until it appears in an order", async () => {
    if (!client) return;
    /**
     * What is an insert anomaly?
     * The flat table has no separate product catalogue. A product only exists
     * in the database when it appears on an order line. You cannot add a new
     * product to the assortment unless you invent a fake order to go with it.
     *
     * SQL explanation:
     *   We try to INSERT a row for a new product ('PROD-09') without an order.
     *   The only way to do this in the flat table is to leave order_id blank or
     *   use a placeholder — both break data integrity.
     *
     *   In a normalized design there would be a products table where you can
     *   INSERT a new product independently of any order.
     */
    await client.query("BEGIN");
    try {
      // Check the new product does not exist yet
      const before = await client.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt
         FROM "${testSchema}".flat_sales
         WHERE org_id = 'org_demo_stockroom' AND product_id = 'PROD-10'`
      );
      expect(Number(before.rows[0].cnt)).toBe(0);

      // To add a new product we're forced to invent a placeholder order
      await client.query(
        `INSERT INTO "${testSchema}".flat_sales
           (org_id, order_id, order_date, customer_id, customer_name,
            customer_email, customer_city, product_id, product_name,
            product_category, unit_price, quantity)
         VALUES
           ('org_demo_stockroom','ORD-FAKE-001','2025-12-31',
            'CUST-FAKE','[no customer yet]','noreply@placeholder.invalid',
            '[unknown]','PROD-10','Black Lentils 5kg','Pulses',11.00,1)`
      );

      // The product is now in the table — but it's tied to a fake order/customer
      const after = await client.query<{ cnt: string; order_id: string; customer_name: string }>(
        `SELECT COUNT(*) AS cnt, MAX(order_id) AS order_id, MAX(customer_name) AS customer_name
         FROM "${testSchema}".flat_sales
         WHERE org_id = 'org_demo_stockroom' AND product_id = 'PROD-10'`
      );
      expect(Number(after.rows[0].cnt)).toBe(1);
      expect(after.rows[0].order_id).toBe("ORD-FAKE-001");
      expect(after.rows[0].customer_name).toBe("[no customer yet]");

      console.log(
        "[INSERT anomaly] To add PROD-10 we had to invent a fake order and customer.",
        "The table now contains polluted rows with placeholder data.",
        "A normalized products table would let us INSERT PROD-10 cleanly with just (product_id, name, category, price)."
      );
    } finally {
      await client.query("ROLLBACK");
    }
  });

  // ── DELETE ANOMALY ──────────────────────────────────────────────────────────
  it("DELETE anomaly: deleting an order erases the only record of a product", async () => {
    if (!client) return;
    /**
     * What is a delete anomaly?
     * When a customer cancels an order, we delete those rows. PROD-09 appears
     * in only one order (ORD-045). If that order is cancelled, all knowledge of
     * PROD-09 — its name, category and price — vanishes from the database as a
     * side effect, even though we only intended to cancel an order.
     *
     * SQL explanation:
     *   BEGIN / ROLLBACK — the delete runs inside a transaction we always roll
     *   back so the demo data is restored.
     *
     *   DELETE FROM flat_sales WHERE order_id = 'ORD-045' removes all order
     *   lines for that order. Because PROD-09 appears nowhere else, the
     *   product disappears from the entire database.
     *
     *   A normalized products table would retain the product row even after
     *   every order containing it is cancelled.
     */
    await client.query("BEGIN");
    try {
      // Before: PROD-09 exists (only in ORD-045)
      const before = await client.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM "${testSchema}".flat_sales
         WHERE org_id = 'org_demo_stockroom' AND product_id = 'PROD-09'`
      );
      expect(Number(before.rows[0].cnt)).toBe(1);

      // Confirm it only appears in one order
      const orderCheck = await client.query<{ order_id: string }>(
        `SELECT DISTINCT order_id FROM "${testSchema}".flat_sales
         WHERE org_id = 'org_demo_stockroom' AND product_id = 'PROD-09'`
      );
      expect(orderCheck.rows.length).toBe(1);
      expect(orderCheck.rows[0].order_id).toBe("ORD-045");

      // Cancel ORD-045 — the customer changed their mind
      const delResult = await client.query(
        `DELETE FROM "${testSchema}".flat_sales
         WHERE org_id = 'org_demo_stockroom' AND order_id = 'ORD-045'`
      );
      expect(delResult.rowCount).toBeGreaterThan(0);

      // After: PROD-09 is completely gone — a side effect of the cancellation
      const after = await client.query<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM "${testSchema}".flat_sales
         WHERE org_id = 'org_demo_stockroom' AND product_id = 'PROD-09'`
      );
      expect(Number(after.rows[0].cnt)).toBe(0);

      console.log(
        `[DELETE anomaly] Cancelled order ORD-045 (${delResult.rowCount} rows deleted).`,
        "PROD-09 (Brown Basmati Rice 25kg) no longer exists anywhere in the database.",
        "Cancelling an order accidentally erased product knowledge.",
        "A normalized products table retains the product row independently of orders."
      );
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
