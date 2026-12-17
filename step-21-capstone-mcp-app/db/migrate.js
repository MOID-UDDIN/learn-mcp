/**
 * db/migrate.js — Migration runner for the Stockroom Inventory Neon (PostgreSQL) database.
 *
 * Run with:  npm run db:migrate                     (dev target, DEV_OWNER_DATABASE_URL / DATABASE_URL)
 *            TARGET_ENV=test npm run db:migrate    (TEST_OWNER_DATABASE_URL)
 *            TARGET_ENV=staging npm run db:migrate  (STAGING_OWNER_DATABASE_URL)
 *            TARGET_ENV=prod npm run db:migrate    (PROD_OWNER_DATABASE_URL)
 *
 * Owner connection strings come from .env.neon (git-ignored) or the environment.
 * Migration 0002 enables FORCE ROW LEVEL SECURITY and creates the
 * least-privilege stockroom_connector login role, so:
 *   - a fresh database needs CONNECTOR_PASSWORD set (transaction-local only) to
 *     create that role;
 *   - every migration runs with app.tenant_id set transaction-locally to the
 *     seeded company 'org_demo_stockroom' so the FORCEd policies let the owner
 *     role touch existing seed rows during migrations.
 *
 * The advisory lock key 5210 is unique to Step 21 so two migration runs cannot
 * interleave on the same database.
 */

import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";

async function loadDevVars() {
  const __dir = dirname(fileURLToPath(import.meta.url));
  const devVarsPath = resolve(__dir, "../.env.neon");
  // Remote owner URLs and per-mode role passwords live in .env.step21.remote
  // (git-ignored). It is read only when present and never overrides real env.
  const remoteVarsPath = resolve(__dir, "../.env.step21.remote");
  try {
    const text = await readFile(remoteVarsPath, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      const rawValue = trimmed.slice(eq + 1).trim();
      const value = (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
                    (rawValue.startsWith("'") && rawValue.endsWith("'"))
        ? rawValue.slice(1, -1)
        : rawValue;
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch { /* optional */ }
  try {
    const text = await readFile(devVarsPath, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 1) continue;
      const key = trimmed.slice(0, eq).trim();
      const rawValue = trimmed.slice(eq + 1).trim();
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

const ADVISORY_LOCK_KEY = 5210;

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

async function applyMigration(client, name, sql, connectorPassword, ownerPassword) {
  await client.query("BEGIN");
  try {
    // FORCE ROW LEVEL SECURITY applies the tenant policies to the owner role
    // too, so migrations run with a transaction-local tenant matching the
    // seeded company. The setting is cleared on COMMIT/ROLLBACK.
    await client.query("SELECT set_config('app.tenant_id', 'org_demo_stockroom', true)");
    if (name === "0002_rls_and_connector_role.sql") {
      const { rows: [role] } = await client.query(
        "SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'stockroom_connector'",
      );
      if (role?.rolbypassrls || role?.rolsuper) {
        throw new Error("Existing connector role can bypass RLS.");
      }
      if (!role) {
        if (!connectorPassword) throw new Error("Set the connector password for this fresh database.");
        await client.query("SELECT set_config('app.connector_password', $1, true)", [connectorPassword]);
      }
    }
    if (name === "0003_non_superuser_owner.sql") {
      if (!ownerPassword) throw new Error("Set OWNER_PASSWORD so migration 0003 can provision stockroom_owner.");
      await client.query("SELECT set_config('app.owner_password', $1, true)", [ownerPassword]);
    }
    await client.query(sql);
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

async function migrateDatabase(label, databaseUrl, migrationsDir, files, connectorPassword, ownerPassword) {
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
      await applyMigration(client, filename, sql, connectorPassword, ownerPassword);
      console.log("done");
    }

    console.log(`[${label}] All migrations applied successfully.`);
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  await loadDevVars();

  const targetEnv = (process.env.TARGET_ENV ?? "").toLowerCase();

  // Owner connection string per environment; the Worker itself always reaches
  // Postgres through Hyperdrive as the least-privilege connector role.
  const targetsByEnv = {
    test: { url: process.env.TEST_OWNER_DATABASE_URL, label: "test" },
    staging: { url: process.env.STAGING_OWNER_DATABASE_URL, label: "staging" },
    prod: { url: process.env.PROD_OWNER_DATABASE_URL, label: "prod" },
    dev: { url: process.env.DEV_OWNER_DATABASE_URL ?? process.env.DATABASE_URL, label: "dev" },
    "": { url: process.env.DEV_OWNER_DATABASE_URL ?? process.env.DATABASE_URL, label: "dev" },
  };

  const target = targetsByEnv[targetEnv];
  if (!target) {
    console.error("ERROR: TARGET_ENV must be 'dev', 'test', 'staging' or 'prod'.");
    process.exit(1);
  }
  if (!target.url) {
    console.error(`ERROR: The ${target.label} owner database URL is not set (see .env.example).`);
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

  // Never create the connector role with an empty password, and never accept a
  // production/staging password that was only configured for a local database.
  const connectorPassword =
    target.label === "dev" || target.label === "test"
      ? process.env.CONNECTOR_PASSWORD
      : process.env[`${target.label.toUpperCase()}_CONNECTOR_PASSWORD`];

  // Local owner URLs may be a Postgres superuser (fresh Docker database);
  // migration 0003 hands table ownership to the non-superuser stockroom_owner
  // role so FORCE ROW LEVEL SECURITY applies to owner connections too.
  const ownerPassword =
    target.label === "dev" || target.label === "test"
      ? process.env.OWNER_PASSWORD
      : process.env[`${target.label.toUpperCase()}_OWNER_PASSWORD`];

  try {
    await migrateDatabase(target.label, target.url, migrationsDir, files, connectorPassword, ownerPassword);
  } catch (err) {
    console.error("\nMigration failed:", err.message);
    process.exit(1);
  }
}

main();
