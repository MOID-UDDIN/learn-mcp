import assert from "node:assert/strict";
import pg from "pg";

const mode = process.env.TARGET_ENV;
assert.ok(["dev", "staging", "prod"].includes(mode), "Set TARGET_ENV to dev, staging or prod.");
const prefix = mode.toUpperCase();
const sharedUrl = process.env[`${prefix}_OWNER_DATABASE_URL`];
const enterpriseUrl = process.env[`${prefix}_ENTERPRISE_OWNER_DATABASE_URL`];
assert.ok(sharedUrl && enterpriseUrl && new URL(sharedUrl).host !== new URL(enterpriseUrl).host,
  "Provide separate shared and enterprise owner endpoints.");

const companies = [
  { org: "org_demo_stockroom", tier: "shared", marker: "A" },
  { org: `org_step18_${mode}_second`, tier: "shared", marker: "B" },
  { org: "org_atlas_coldchain", tier: "enterprise", marker: "C" },
];

async function forCompany(url, org, action) {
  const database = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
  await database.connect();
  try {
    await database.query("BEGIN");
    await database.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
    await action(database);
    await database.query("COMMIT");
  } catch (error) {
    await database.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await database.end();
  }
}

for (const { org, tier, marker } of companies) {
  const binding = tier === "shared" ? "HYPERDRIVE" : "HYPERDRIVE_ENTERPRISE";
  const suffix = `S18-${prefix}-${marker}`;
  const customer = `CUST-${suffix}`;
  const order = `ORD-${suffix}`;
  const product = `PROD-${suffix}`;
  await forCompany(sharedUrl, org, async (database) => {
    await database.query(
      "INSERT INTO sales.tenants (org_id, tier, database_binding_name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [org, tier, binding],
    );
    const { rows: [routing] } = await database.query(
      "SELECT tier, database_binding_name FROM sales.tenants WHERE org_id = $1", [org],
    );
    assert.ok(routing?.tier === tier && routing.database_binding_name === binding, "Unexpected fixture tenant routing.");
  });
  await forCompany(tier === "shared" ? sharedUrl : enterpriseUrl, org, async (database) => {
    await database.query(
      "INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 'step18_demo', 'Release demo') ON CONFLICT DO NOTHING",
      [org],
    );
    await database.query(
      "INSERT INTO sales.products (org_id, product_id, category_id, name, current_price) VALUES ($1, $2, 'step18_demo', $3, 10) ON CONFLICT DO NOTHING",
      [org, product, `Demo product ${suffix}`],
    );
    await database.query(
      "INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, 'Demo City') ON CONFLICT DO NOTHING",
      [org, customer, `Demo customer ${suffix}`, `${suffix.toLowerCase()}@example.invalid`],
    );
    await database.query(
      "INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, DATE '2026-12-12') ON CONFLICT DO NOTHING",
      [org, order, customer],
    );
    await database.query(
      "INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 1, 10) ON CONFLICT DO NOTHING",
      [org, order, product],
    );
  });
  console.log(`${mode} ${tier}: ${org}, ${customer}, ${order}`);
}
