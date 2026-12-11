/**
 * db/setup-connector.js — Create the stockroom_connector role on a Neon branch.
 *
 * Run with:
 *   STEP_18_CONNECTOR_PASSWORD=<secret> TARGET_ENV=dev node db/setup-connector.js
 *   STEP_18_CONNECTOR_PASSWORD=<secret> TARGET_ENV=test node db/setup-connector.js
 *
 * Uses STEP_18_DEV_OWNER_DATABASE_URL or STEP_18_TEST_OWNER_DATABASE_URL from .env.neon.
 * Never uses the connector role to create itself.
 *
 * Security: STEP_18_CONNECTOR_PASSWORD is passed via environment variable and set as
 * a transaction-local PostgreSQL setting so it never appears in SQL query text
 * logs. The password is never printed or logged.
 *
 * IMPORTANT: Do NOT use the Neon Console "Roles" section to create this role.
 * That path uses neon_superuser which grants BYPASSRLS, defeating RLS entirely.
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
      const value = (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
                    (rawValue.startsWith("'") && rawValue.endsWith("'"))
        ? rawValue.slice(1, -1)
        : rawValue;
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch {
    // rely on environment
  }
}

async function main() {
  await loadDevVars();

  const targetEnv = (process.env.TARGET_ENV ?? "dev").toLowerCase();
  if (!["dev", "test", "prod"].includes(targetEnv)) {
    console.error("ERROR: TARGET_ENV must be 'dev', 'test' or 'prod'.");
    process.exit(1);
  }

  const urlKey = targetEnv === "test" ? "STEP_18_TEST_OWNER_DATABASE_URL" :
                 targetEnv === "prod" ? "STEP_18_PROD_OWNER_DATABASE_URL" :
                 "STEP_18_DEV_OWNER_DATABASE_URL";
  const ownerUrl = process.env[urlKey];
  if (!ownerUrl) {
    console.error(`ERROR: ${urlKey} is not set.`);
    process.exit(1);
  }

  const connectorPassword = process.env.STEP_18_CONNECTOR_PASSWORD;
  if (!connectorPassword) {
    console.error("ERROR: STEP_18_CONNECTOR_PASSWORD is not set.");
    process.exit(1);
  }

  const client = new Client({
    connectionString: ownerUrl,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
  });
  client.on("error", (err) => console.error("[setup-connector] pg error:", err.message));

  try {
    await client.connect();
    console.log(`Connected to ${targetEnv} branch as owner.`);

    // Set the connector password as a transaction-local GUC so it can be
    // read by the DO block in migration 0007 without appearing in query text.
    // This avoids passing it as a string literal in the SQL text.
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.connector_password', $1, true)", [connectorPassword]);

    // Check if role already exists
    const existing = await client.query(
      "SELECT rolname, rolbypassrls FROM pg_roles WHERE rolname = 'stockroom_connector'"
    );

    if (existing.rows.length > 0) {
      const row = existing.rows[0];
      console.log(`Role stockroom_connector already exists. rolbypassrls=${row.rolbypassrls}`);
      if (row.rolbypassrls) {
        console.error("ERROR: stockroom_connector has BYPASSRLS=true. This is unsafe.");
        console.error("Drop the role and re-run this script.");
        await client.query("ROLLBACK");
        process.exit(1);
      }
      // Update password via DO block (DDL doesn't support $1 params)
      await client.query(`
        DO $$
        BEGIN
          EXECUTE format(
            'ALTER ROLE stockroom_connector PASSWORD %L',
            current_setting('app.connector_password', true)
          );
        END;
        $$
      `);
      console.log("Password updated.");
    } else {
      // CREATE ROLE does not support parameterized PASSWORD in pg (Postgres DDL).
      // We pass the password via a transaction-local GUC (set_config above) and
      // use format() on the server side via a DO block — the password never appears
      // in JavaScript string concatenation.
      await client.query(`
        DO $$
        BEGIN
          EXECUTE format(
            'CREATE ROLE stockroom_connector WITH LOGIN NOBYPASSRLS PASSWORD %L',
            current_setting('app.connector_password', true)
          );
        END;
        $$
      `);
      console.log("Role stockroom_connector created with NOBYPASSRLS.");
    }

    // Grant schema usage
    await client.query("GRANT USAGE ON SCHEMA sales TO stockroom_connector");
    await client.query("GRANT USAGE ON SCHEMA staging TO stockroom_connector");

    // Grant DML on existing tables
    await client.query("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA sales TO stockroom_connector");
    await client.query("GRANT SELECT ON ALL TABLES IN SCHEMA staging TO stockroom_connector");

    // Default privileges for future tables
    await client.query("ALTER DEFAULT PRIVILEGES IN SCHEMA sales GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_connector");
    await client.query("ALTER DEFAULT PRIVILEGES IN SCHEMA staging GRANT SELECT ON TABLES TO stockroom_connector");

    // Sequences
    await client.query("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA sales TO stockroom_connector");
    await client.query("GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA staging TO stockroom_connector");
    await client.query("ALTER DEFAULT PRIVILEGES IN SCHEMA sales GRANT USAGE, SELECT ON SEQUENCES TO stockroom_connector");
    await client.query("ALTER DEFAULT PRIVILEGES IN SCHEMA staging GRANT USAGE, SELECT ON SEQUENCES TO stockroom_connector");

    // Revoke TRUNCATE from PUBLIC (belt-and-suspenders; RLS does not apply to TRUNCATE)
    await client.query("REVOKE TRUNCATE ON ALL TABLES IN SCHEMA sales FROM PUBLIC");
    await client.query("REVOKE TRUNCATE ON ALL TABLES IN SCHEMA staging FROM PUBLIC");

    await client.query("COMMIT");

    // Verify — read back the role attributes
    const verify = await client.query(
      "SELECT rolname, rolcanlogin, rolbypassrls FROM pg_roles WHERE rolname = 'stockroom_connector'"
    );
    const r = verify.rows[0];
    console.log(`Verification: rolname=${r.rolname} rolcanlogin=${r.rolcanlogin} rolbypassrls=${r.rolbypassrls}`);
    if (r.rolbypassrls) {
      console.error("FATAL: role has BYPASSRLS after setup. Investigate immediately.");
      process.exit(1);
    }
    console.log("Setup complete. stockroom_connector is ready on the " + targetEnv + " branch.");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Setup failed:", err.message);
    process.exit(1);
  } finally {
    await client.end().catch(() => {});
  }
}

main();
