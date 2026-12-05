/**
 * db/migrate.js — Migration runner for the Neon (PostgreSQL) business database.
 *
 * Run with:  npm run db:migrate
 *
 * What it does:
 *   1. Reads DATABASE_URL from .dev.vars (for local dev) or the environment.
 *   2. Creates a schema_migrations table if it does not exist.
 *   3. Acquires a PostgreSQL advisory lock so two concurrent migration runs
 *      cannot race against each other (safe in CI and local dev).
 *   4. Finds every *.sql file in db/migrations/, sorted by filename.
 *   5. Skips files whose name is already in schema_migrations.
 *   6. Applies each new file inside its own transaction and records it.
 *
 * Why a custom runner instead of a third-party tool?
 *   The step-05 README (AGENTS.md "Copying a step") requires "a simple
 *   migration runner that lives in this project". A tiny Node.js script has
 *   no extra dependencies, is easy to read, and runs the actual SQL against
 *   any Postgres-compatible database (Neon branch, local PG, CI Postgres).
 *   Tools like Flyway or Liquibase add complexity without benefit here.
 *
 * Advisory lock key: 5050 (arbitrary, unique to this project).
 */

import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";

// ---------------------------------------------------------------------------
// Load DATABASE_URL from .dev.vars if not already in the environment.
// We do this manually so the runner works without dotenv as a dependency.
// ---------------------------------------------------------------------------

async function loadDevVars() {
  const __dir = dirname(fileURLToPath(import.meta.url));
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

// ---------------------------------------------------------------------------
// pg — loaded via CommonJS require because this script runs with
// --experimental-vm-modules in an ESM context.
// ---------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const { Client } = require("pg");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ADVISORY_LOCK_KEY = 5050;

/** Create schema_migrations if absent, then acquire an advisory lock. */
async function bootstrap(client) {
  // Create the tracking table inside a transaction so it is atomic.
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name       TEXT        NOT NULL PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  // pg_try_advisory_lock returns true if this connection acquired the lock,
  // false if another connection already holds it. The lock is released
  // automatically when the connection closes.
  const lockResult = await client.query(
    "SELECT pg_try_advisory_lock($1) AS acquired",
    [ADVISORY_LOCK_KEY],
  );
  if (!lockResult.rows[0].acquired) {
    throw new Error(
      "Another migration run is in progress (advisory lock held). Try again shortly.",
    );
  }
}

/** Return the set of migration names already applied. */
async function appliedMigrations(client) {
  const result = await client.query(
    "SELECT name FROM schema_migrations ORDER BY name",
  );
  return new Set(result.rows.map((r) => r.name));
}

/** Apply one migration file inside a transaction and record it. */
async function applyMigration(client, name, sql) {
  await client.query("BEGIN");
  try {
    await client.query(sql);
    await client.query(
      "INSERT INTO schema_migrations (name) VALUES ($1)",
      [name],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  await loadDevVars();

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error(
      "ERROR: DATABASE_URL is not set. Add it to .dev.vars or the environment.",
    );
    process.exit(1);
  }

  // Find migration files
  const __dir = dirname(fileURLToPath(import.meta.url));
  const migrationsDir = resolve(__dir, "migrations");
  let files;
  try {
    files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
  } catch {
    console.error(
      `ERROR: Could not read migrations directory: ${migrationsDir}`,
    );
    process.exit(1);
  }

  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 30_000,
  });

  client.on("error", (err) => {
    console.error("[migrate] pg client error:", err.message);
  });

  try {
    console.log("Connecting to database…");
    await client.connect();
    console.log("Connected.");

    // Always bootstrap (creates schema_migrations if absent, acquires advisory lock).
    // This ensures the tracking table exists even when no migration files are present.
    await bootstrap(client);

    if (files.length === 0) {
      console.log("No migration files found in db/migrations/. Nothing to do.");
      return;
    }

    const applied = await appliedMigrations(client);
    const pending = files.filter((f) => !applied.has(f));

    if (pending.length === 0) {
      console.log("All migrations are already applied. Nothing to do.");
      return;
    }

    console.log(
      `Applying ${pending.length} migration(s): ${pending.join(", ")}`,
    );

    for (const filename of pending) {
      const filepath = resolve(migrationsDir, filename);
      const sql = readFileSync(filepath, "utf8");
      process.stdout.write(`  → ${filename} … `);
      await applyMigration(client, filename, sql);
      console.log("done");
    }

    console.log("\nAll migrations applied successfully.");
  } catch (err) {
    console.error("\nMigration failed:", err.message);
    process.exit(1);
  } finally {
    await client.end().catch(() => {});
  }
}

main();
