/**
 * db/seed.js — Copy the demo org's normalized data to a new tenant org.
 *
 * Run with:
 *   TARGET_ORG_ID=org_your_new_org node db/seed.js
 *   TARGET_ENV=test TARGET_ORG_ID=org_test_xx node db/seed.js
 *
 * Changes from step-05:
 *   - RLS is FORCED on all business tables from migration 0006. This script
 *     runs as the owner role (DEV_OWNER_DATABASE_URL / TEST_OWNER_DATABASE_URL)
 *     and must set app.tenant_id = TARGET_ORG_ID for the target org rows, and
 *     also temporarily set it to 'org_demo_stockroom' when reading source rows.
 *     Both SETs are transaction-local so they cannot leak between transactions.
 *
 *   - staging.flat_sales now has a surrogate PK (id BIGSERIAL). We omit the id
 *     column in the INSERT so Postgres assigns a new one, preventing PK
 *     conflicts when seeding the same org twice.
 *
 * Security: DATABASE URLs are never printed.
 */

import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { Client } = require("pg");

async function loadDevVars() {
  const devVarsPath = resolve(__dir, "../.env.neon");
  try {
    const text = await readFile(devVarsPath, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      const rawValue = trimmed.slice(eq + 1).trim();
      // Strip surrounding quotes if present
      const value = (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
                    (rawValue.startsWith("'") && rawValue.endsWith("'"))
        ? rawValue.slice(1, -1)
        : rawValue;
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch { /* rely on environment */ }
}

async function main() {
  await loadDevVars();

  const targetEnv = (process.env.TARGET_ENV ?? "dev").toLowerCase();
  const tier = process.env.TARGET_TIER ?? "shared";
  if (!["dev", "test", "staging", "prod"].includes(targetEnv) || !["shared", "enterprise"].includes(tier)) {
    throw new Error("Set a valid TARGET_ENV and TARGET_TIER.");
  }
  const urlKey = `${targetEnv.toUpperCase()}${tier === "enterprise" ? "_ENTERPRISE" : ""}_OWNER_DATABASE_URL`;
  const databaseUrl = process.env[urlKey];
  if (!databaseUrl) {
    console.error(`ERROR: ${urlKey} is not set.`);
    process.exit(1);
  }

  const targetOrgId = process.env.TARGET_ORG_ID;
  if (!targetOrgId) {
    console.error("ERROR: TARGET_ORG_ID is not set.\nUsage: TARGET_ORG_ID=org_your_org node db/seed.js");
    process.exit(1);
  }
  if (targetOrgId === "org_demo_stockroom") {
    console.error("ERROR: TARGET_ORG_ID cannot be 'org_demo_stockroom' (that is the source).");
    process.exit(1);
  }

  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
  });
  client.on("error", (err) => console.error("[seed] pg client error:", err.message));

  try {
    await client.connect();
    console.log(`Connected to ${targetEnv} branch as owner.`);

    // Check existing rows using the demo org context (owner sees demo org)
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
    const existsCheck = await client.query(
      "SELECT COUNT(*) AS cnt FROM sales.customers WHERE org_id = $1",
      [targetOrgId],
    );
    await client.query("ROLLBACK");

    const existing = Number(existsCheck.rows[0].cnt);
    if (existing > 0) {
      console.warn(
        `WARNING: sales.customers already has ${existing} row(s) for ${targetOrgId}.\n` +
        "Re-seeding with ON CONFLICT DO NOTHING — no rows will be duplicated.",
      );
    }

    console.log(`Seeding org_demo_stockroom → ${targetOrgId}…`);

    await client.query("BEGIN");
    // We need to see BOTH the source org (org_demo_stockroom) and write to the
    // target org. FORCE RLS restricts visibility to the current app.tenant_id.
    // Strategy: set tenant to source, read; then set tenant to target, write.
    // Since we do this inside a transaction with parameterized INSERT ... SELECT,
    // we need to set both. We use a two-phase approach: set target org for the
    // transaction, and use explicit org_id = 'org_demo_stockroom' in the WHERE
    // clauses. That works because USING policy is `org_id = current_setting(...)`,
    // so to SELECT from source we need tenant set to 'org_demo_stockroom'.
    //
    // Solution: bypass per-table by using set_config('app.tenant_id', 'bypass_rls_for_seed', true)
    // won't work (there's no bypass). Instead, we set tenant to source org for reads,
    // then in a subtransaction for writes. Actually the simplest correct approach
    // is to set tenant to source org for the whole transaction, since we are
    // inserting into target by overriding org_id in the SELECT list.
    // But the WITH CHECK policy will reject writing rows with org_id != current_setting.
    //
    // Correct approach: seed in two transactions.
    // Transaction 1 (tenant = source): read all rows into JavaScript arrays.
    // Transaction 2 (tenant = target): insert rows in bulk.
    await client.query("ROLLBACK");

    // --- Read all source rows with source org set ---
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', 'org_demo_stockroom', true)");

    const flatSales = await client.query(
      `SELECT order_id, order_date, customer_id, customer_name, customer_email, customer_city, product_id, product_name, product_category, unit_price, quantity
       FROM staging.flat_sales WHERE org_id = 'org_demo_stockroom'`
    );
    const categories = await client.query(
      `SELECT category_id, name FROM sales.categories WHERE org_id = 'org_demo_stockroom'`
    );
    const products = await client.query(
      `SELECT product_id, category_id, name, current_price, description FROM sales.products WHERE org_id = 'org_demo_stockroom'`
    );
    const customers = await client.query(
      `SELECT customer_id, name, email, city FROM sales.customers WHERE org_id = 'org_demo_stockroom'`
    );
    const orders = await client.query(
      `SELECT order_id, customer_id, order_date FROM sales.orders WHERE org_id = 'org_demo_stockroom'`
    );
    const orderItems = await client.query(
      `SELECT order_id, product_id, quantity, unit_price FROM sales.order_items WHERE org_id = 'org_demo_stockroom'`
    );
    const flat1nf = await client.query(
      `SELECT source_row_num, order_id, order_date, customer_id, customer_name, customer_email, customer_city, product_id, product_name, product_category, unit_price, quantity
       FROM sales.flat_1nf WHERE org_id = 'org_demo_stockroom'`
    );
    await client.query("ROLLBACK");

    console.log(`  Read: flat_sales=${flatSales.rows.length}, categories=${categories.rows.length}, products=${products.rows.length}, customers=${customers.rows.length}, orders=${orders.rows.length}, order_items=${orderItems.rows.length}, flat_1nf=${flat1nf.rows.length}`);

    // --- Write all rows with target org set ---
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);

    // flat_sales — omit 'id' (BIGSERIAL assigned by Postgres)
    let inserted = 0;
    for (const r of flatSales.rows) {
      await client.query(
        `INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city, product_id, product_name, product_category, unit_price, quantity)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.order_id, r.order_date, r.customer_id, r.customer_name, r.customer_email, r.customer_city, r.product_id, r.product_name, r.product_category, r.unit_price, r.quantity]
      );
      inserted++;
    }
    console.log(`  flat_sales: ${inserted} rows inserted`);

    inserted = 0;
    for (const r of categories.rows) {
      await client.query(
        `INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.category_id, r.name]
      );
      inserted++;
    }
    console.log(`  categories: ${inserted} rows inserted`);

    inserted = 0;
    for (const r of products.rows) {
      await client.query(
        `INSERT INTO sales.products (org_id, product_id, category_id, name, current_price, description) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (org_id, product_id) DO UPDATE SET description = COALESCE(sales.products.description, EXCLUDED.description)`,
        [targetOrgId, r.product_id, r.category_id, r.name, r.current_price, r.description]
      );
      inserted++;
    }
    console.log(`  products: ${inserted} rows inserted`);

    inserted = 0;
    for (const r of customers.rows) {
      await client.query(
        `INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.customer_id, r.name, r.email, r.city]
      );
      inserted++;
    }
    console.log(`  customers: ${inserted} rows inserted`);

    inserted = 0;
    for (const r of orders.rows) {
      await client.query(
        `INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.order_id, r.customer_id, r.order_date]
      );
      inserted++;
    }
    console.log(`  orders: ${inserted} rows inserted`);

    inserted = 0;
    for (const r of orderItems.rows) {
      await client.query(
        `INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.order_id, r.product_id, r.quantity, r.unit_price]
      );
      inserted++;
    }
    console.log(`  order_items: ${inserted} rows inserted`);

    inserted = 0;
    for (const r of flat1nf.rows) {
      await client.query(
        `INSERT INTO sales.flat_1nf (source_row_num, org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city, product_id, product_name, product_category, unit_price, quantity)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING`,
        [r.source_row_num, targetOrgId, r.order_id, r.order_date, r.customer_id, r.customer_name, r.customer_email, r.customer_city, r.product_id, r.product_name, r.product_category, r.unit_price, r.quantity]
      );
      inserted++;
    }
    console.log(`  flat_1nf: ${inserted} rows inserted`);

    await client.query("COMMIT");
    console.log(`\nSeed complete for ${targetOrgId}.`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("\nSeed failed:", err.message);
    process.exit(1);
  } finally {
    await client.end().catch(() => {});
  }
}

main();
