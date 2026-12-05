/**
 * db/seed.js — Copy the demo org's normalized data to a new tenant org.
 *
 * Run with:
 *   TARGET_ORG_ID=org_your_new_org node db/seed.js
 *
 * What it does:
 *   1. Reads DATABASE_URL from .dev.vars or the environment.
 *   2. Requires TARGET_ORG_ID to be set explicitly — it never defaults, so
 *      you cannot accidentally seed an unintended org.
 *   3. Verifies that sales.customers does not already have rows for TARGET_ORG_ID
 *      (idempotency guard — re-running when already seeded is a no-op with
 *      ON CONFLICT DO NOTHING, but we still warn you).
 *   4. Copies all five normalized tables (categories, products, customers,
 *      orders, order_items) from org_demo_stockroom into TARGET_ORG_ID inside
 *      a single transaction.  Uses INSERT ... ON CONFLICT DO NOTHING so the
 *      script is safe to re-run.
 *   5. Never executes automatically — it must be called explicitly.
 *
 * This script only touches the Neon database (pg). It does not touch D1.
 * Verifying that the target org is registered in D1 (the auth database) is
 * the caller's responsibility — this script seeds sales data only.
 *
 * Security notes:
 *   - DATABASE_URL is never printed.
 *   - The script connects, seeds, and disconnects. No connection is reused.
 */

import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------------------
// Load .dev.vars if DATABASE_URL is not already in the environment
// ---------------------------------------------------------------------------

async function loadDevVars() {
  const devVarsPath = resolve(__dir, "../.dev.vars");
  try {
    const text = await readFile(devVarsPath, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (!(key in process.env)) {
        process.env[key] = value;
      }
    }
  } catch {
    // .dev.vars may not exist in CI; rely on environment variables.
  }
}

const require = createRequire(import.meta.url);
const { Client } = require("pg");

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  await loadDevVars();

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("ERROR: DATABASE_URL is not set.");
    process.exit(1);
  }

  const targetOrgId = process.env.TARGET_ORG_ID;
  if (!targetOrgId) {
    console.error(
      "ERROR: TARGET_ORG_ID is not set.\n" +
        "Usage: TARGET_ORG_ID=org_your_new_org node db/seed.js\n" +
        "This guard prevents accidentally seeding an unintended org.",
    );
    process.exit(1);
  }

  if (targetOrgId === "org_demo_stockroom") {
    console.error(
      "ERROR: TARGET_ORG_ID cannot be 'org_demo_stockroom'.\n" +
        "That is the source org. Choose a different target.",
    );
    process.exit(1);
  }

  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
  });

  client.on("error", (err) => {
    console.error("[seed] pg client error:", err.message);
  });

  try {
    console.log("Connecting to database…");
    await client.connect();
    console.log("Connected.");

    // Idempotency check: warn if target org already has data
    const existsCheck = await client.query(
      "SELECT COUNT(*) AS cnt FROM sales.customers WHERE org_id = $1",
      [targetOrgId],
    );
    const existing = Number(existsCheck.rows[0].cnt);
    if (existing > 0) {
      console.warn(
        `WARNING: sales.customers already has ${existing} row(s) for ${targetOrgId}.\n` +
          "Re-seeding with ON CONFLICT DO NOTHING — no rows will be duplicated.",
      );
    }

    console.log(
      `Seeding org_demo_stockroom → ${targetOrgId} inside a transaction…`,
    );

    await client.query("BEGIN");
    try {
      // 0. staging.flat_sales (needed by compare_designs)
      const r0 = await client.query(
        `INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city, product_id, product_name, product_category, unit_price, quantity)
         SELECT $1, order_id, order_date, customer_id, customer_name, customer_email, customer_city, product_id, product_name, product_category, unit_price, quantity
         FROM staging.flat_sales
         WHERE org_id = 'org_demo_stockroom'
         ON CONFLICT DO NOTHING`,
        [targetOrgId],
      );
      console.log(`  flat_sales:  ${r0.rowCount} rows inserted`);

      // 1. categories
      const r1 = await client.query(
        `INSERT INTO sales.categories (org_id, category_id, name)
         SELECT $1, category_id, name
         FROM sales.categories
         WHERE org_id = 'org_demo_stockroom'
         ON CONFLICT DO NOTHING`,
        [targetOrgId],
      );
      console.log(`  categories:  ${r1.rowCount} rows inserted`);

      // 2. products
      const r2 = await client.query(
        `INSERT INTO sales.products (org_id, product_id, category_id, name, current_price)
         SELECT $1, product_id, category_id, name, current_price
         FROM sales.products
         WHERE org_id = 'org_demo_stockroom'
         ON CONFLICT DO NOTHING`,
        [targetOrgId],
      );
      console.log(`  products:    ${r2.rowCount} rows inserted`);

      // 3. customers
      const r3 = await client.query(
        `INSERT INTO sales.customers (org_id, customer_id, name, email, city)
         SELECT $1, customer_id, name, email, city
         FROM sales.customers
         WHERE org_id = 'org_demo_stockroom'
         ON CONFLICT DO NOTHING`,
        [targetOrgId],
      );
      console.log(`  customers:   ${r3.rowCount} rows inserted`);

      // 4. orders
      const r4 = await client.query(
        `INSERT INTO sales.orders (org_id, order_id, customer_id, order_date)
         SELECT $1, order_id, customer_id, order_date
         FROM sales.orders
         WHERE org_id = 'org_demo_stockroom'
         ON CONFLICT DO NOTHING`,
        [targetOrgId],
      );
      console.log(`  orders:      ${r4.rowCount} rows inserted`);

      // 5. order_items
      const r5 = await client.query(
        `INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
         SELECT $1, order_id, product_id, quantity, unit_price
         FROM sales.order_items
         WHERE org_id = 'org_demo_stockroom'
         ON CONFLICT DO NOTHING`,
        [targetOrgId],
      );
      console.log(`  order_items: ${r5.rowCount} rows inserted`);

      await client.query("COMMIT");
      console.log(`\nSeed complete for ${targetOrgId}.`);
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    }
  } catch (err) {
    console.error("\nSeed failed:", err.message);
    process.exit(1);
  } finally {
    await client.end().catch(() => {});
  }
}

main();
