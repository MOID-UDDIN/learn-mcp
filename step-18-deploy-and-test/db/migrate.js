/**
 * db/migrate.js — Migration runner for the Neon (PostgreSQL) business database.
 *
 * Run with:  npm run db:migrate
 *            TARGET_ENV=test npm run db:migrate
 *
 * Uses DATABASE_URL from .env.neon by default, or the environment variable.
 * For the test branch set TARGET_ENV=test to use TEST_OWNER_DATABASE_URL.
 *
 * Changes from step-05:
 *   - Migration 0006 adds RLS with FORCE, so the owner role is also subject to
 *     tenant isolation policies. The bootstrap step sets app.tenant_id to
 *     'org_demo_stockroom' (a transaction-local setting) so the existing seed
 *     data remains visible to the owner role during migration.
 *   - Fresh branches need CONNECTOR_PASSWORD (and CONNECTOR_ENTERPRISE_PASSWORD
 *     for --all-tenants) to create distinct least-privilege login roles.
 *   - The advisory lock key is 5060 (unique to step-06).
 */

import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";

async function loadDevVars() {
  const __dir = dirname(fileURLToPath(import.meta.url));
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
      // Strip surrounding single or double quotes if present
      const value = (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
                    (rawValue.startsWith("'") && rawValue.endsWith("'"))
        ? rawValue.slice(1, -1)
        : rawValue;
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch { /* rely on environment */ }
}

const require = createRequire(import.meta.url);
const { Client } = require("pg");

const ADVISORY_LOCK_KEY = 5070;

async function bootstrap(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       TEXT        NOT NULL PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  const lockResult = await client.query(
    "SELECT pg_try_advisory_lock($1) AS acquired",
    [ADVISORY_LOCK_KEY],
  );
  if (!lockResult.rows[0].acquired) {
    throw new Error("Another migration run is in progress (advisory lock held). Try again shortly.");
  }
}

async function appliedMigrations(client) {
  const result = await client.query("SELECT name FROM schema_migrations ORDER BY name");
  return new Set(result.rows.map((r) => r.name));
}

/**
 * Apply one migration inside a transaction.
 *
 * Before running migration SQL, we set app.tenant_id = 'org_demo_stockroom'
 * as a transaction-local setting. This is required from migration 0006 onward
 * because FORCE ROW LEVEL SECURITY applies policies to the owner role too, and
 * migrations touch the existing org_demo_stockroom seed data. Without setting
 * the tenant, any query touching those rows would see zero rows.
 *
 * The setting is transaction-local (third argument = true in set_config), so
 * it expires at COMMIT/ROLLBACK and cannot bleed into the next migration.
 */
async function applyMigration(client, name, sql, connectorPassword) {
  await client.query("BEGIN");
  try {
    // Set tenant context so FORCE RLS policies allow the owner to see/modify
    // org_demo_stockroom rows. Transaction-local: cleared on COMMIT/ROLLBACK.
    await client.query("SELECT set_config('app.tenant_id', 'org_demo_stockroom', true)");
    if (name === "0007_connector_role.sql") {
      const { rows: [role] } = await client.query(
        "SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'stockroom_connector'",
      );
      if (role?.rolbypassrls || role?.rolsuper) {
        throw new Error("Existing connector role can bypass RLS.");
      }
      if (!role) {
        if (!connectorPassword) throw new Error("Set the connector password for this fresh branch.");
        await client.query("SELECT set_config('app.connector_password', $1, true)", [connectorPassword]);
      }
    }
    await client.query(sql);
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

async function migrateDatabase(label, databaseUrl, migrationsDir, files) {
  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 60_000,
  });
  client.on("error", (err) => console.error(`[migrate:${label}] pg client error:`, err.message));

  try {
    console.log(`Connecting to ${label}…`);
    await client.connect();
    console.log("Connected.");

    await bootstrap(client);

    if (files.length === 0) {
      console.log("No migration files found. Nothing to do.");
      return;
    }

    const applied = await appliedMigrations(client);
    const pending = files.filter((f) => !applied.has(f));

    if (pending.length === 0) {
      console.log(`[${label}] All migrations already applied.`);
      return;
    }

    console.log(`[${label}] Applying ${pending.length} migration(s): ${pending.join(", ")}`);
    for (const filename of pending) {
      const filepath = resolve(migrationsDir, filename);
      const sql = readFileSync(filepath, "utf8");
      process.stdout.write(`  → ${filename} … `);
      const mode = label.split("-")[0].toUpperCase();
      const key = label.endsWith("-enterprise") ? "CONNECTOR_ENTERPRISE_PASSWORD" : "CONNECTOR_PASSWORD";
      const connectorPassword = process.env[`${mode}_${key}`] ??
        (mode === "STAGING" || mode === "PROD" ? undefined : process.env[key]);
      await applyMigration(client, filename, sql, connectorPassword);
      console.log("done");
    }

    console.log(`[${label}] All migrations applied successfully.`);
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  await loadDevVars();

  const allTenants = process.argv.includes("--all-tenants") || process.env.ALL_TENANTS === "1";
  const targetEnv = (process.env.TARGET_ENV ?? "").toLowerCase();

  let targets = [];
  if (targetEnv === "test") {
    const sharedUrl = process.env.TEST_OWNER_DATABASE_URL;
    if (!sharedUrl) { console.error("ERROR: TEST_OWNER_DATABASE_URL is not set."); process.exit(1); }
    targets.push({ label: "test-shared", url: sharedUrl });
    if (allTenants) {
      const entUrl = process.env.TEST_ENTERPRISE_OWNER_DATABASE_URL;
      if (!entUrl) { console.error("ERROR: TEST_ENTERPRISE_OWNER_DATABASE_URL is not set."); process.exit(1); }
      targets.push({ label: "test-enterprise", url: entUrl });
    }
  } else if (targetEnv === "staging") {
    const sharedUrl = process.env.STAGING_OWNER_DATABASE_URL;
    if (!sharedUrl) { console.error("ERROR: STAGING_OWNER_DATABASE_URL is not set."); process.exit(1); }
    targets.push({ label: "staging-shared", url: sharedUrl });
    if (allTenants) {
      const entUrl = process.env.STAGING_ENTERPRISE_OWNER_DATABASE_URL;
      if (!entUrl) { console.error("ERROR: STAGING_ENTERPRISE_OWNER_DATABASE_URL is not set."); process.exit(1); }
      targets.push({ label: "staging-enterprise", url: entUrl });
    }
  } else if (targetEnv === "prod") {
    const sharedUrl = process.env.PROD_OWNER_DATABASE_URL;
    if (!sharedUrl) { console.error("ERROR: PROD_OWNER_DATABASE_URL is not set."); process.exit(1); }
    targets.push({ label: "prod-shared", url: sharedUrl });
    if (allTenants) {
      const entUrl = process.env.PROD_ENTERPRISE_OWNER_DATABASE_URL;
      if (!entUrl) { console.error("ERROR: PROD_ENTERPRISE_OWNER_DATABASE_URL is not set."); process.exit(1); }
      targets.push({ label: "prod-enterprise", url: entUrl });
    }
  } else if (targetEnv === "dev" || targetEnv === "") {
    const sharedUrl = process.env.DEV_OWNER_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!sharedUrl) { console.error("ERROR: DEV_OWNER_DATABASE_URL (or DATABASE_URL) is not set."); process.exit(1); }
    targets.push({ label: "dev-shared", url: sharedUrl });
    if (allTenants) {
      const entUrl = process.env.DEV_ENTERPRISE_OWNER_DATABASE_URL;
      if (!entUrl) { console.error("ERROR: DEV_ENTERPRISE_OWNER_DATABASE_URL is not set."); process.exit(1); }
      targets.push({ label: "dev-enterprise", url: entUrl });
    }
  } else {
    console.error("ERROR: TARGET_ENV must be 'dev', 'test' or 'prod'.");
    process.exit(1);
  }

  if (targets.length === 2 && new URL(targets[0].url).host === new URL(targets[1].url).host) {
    console.error("ERROR: Shared and enterprise must use different database hosts.");
    process.exit(1);
  }

  const __dir = dirname(fileURLToPath(import.meta.url));
  const migrationsDir = resolve(__dir, "migrations");

  let files;
  try {
    files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
  } catch {
    console.error(`ERROR: Could not read migrations directory: ${migrationsDir}`);
    process.exit(1);
  }

  try {
    for (const target of targets) {
      await migrateDatabase(target.label, target.url, migrationsDir, files);
    }
  } catch (err) {
    console.error("\nMigration failed:", err.message);
    process.exit(1);
  }
}

main();
