/**
 * scripts/local-db-setup.mjs — one-time local integration-test bootstrap.
 *
 * Creates the disposable loopback Postgres container (127.0.0.1:55423), the
 * stockroom_inventory database, and the git-ignored .env.neon / .dev.vars
 * files with freshly generated local-only secrets. Secret values are never
 * printed or logged; they live only in the git-ignored files and the local
 * container. No remote Neon or Cloudflare resource is touched.
 *
 * Usage: node scripts/local-db-setup.mjs [--reset]
 *   --reset discards an existing local container and regenerates the env files.
 */

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

const CONTAINER = "step21-postgres";
const HOST = "127.0.0.1";
const PORT = 55423;
const DB = "stockroom_inventory";

const reset = process.argv.includes("--reset");
for (const file of [".env.neon", ".dev.vars"]) {
  if (existsSync(file) && !reset) {
    console.error(`${file} already exists; refusing to overwrite. Re-run with --reset to regenerate.`);
    process.exit(1);
  }
}

const hex = (n) => randomBytes(n).toString("hex");
const pgPassword = hex(18);
const connectorPassword = hex(18);
const ownerPassword = hex(18);
const authSecret = hex(32);
const confirmationSecret = hex(32);
if (authSecret === confirmationSecret) throw new Error("secret collision");

const superuserUrl = `postgres://postgres:${pgPassword}@${HOST}:${PORT}/${DB}`;
// Non-superuser owner (created by migration 0003): FORCE RLS applies to it.
const ownerUrl = `postgres://stockroom_owner:${ownerPassword}@${HOST}:${PORT}/${DB}`;
const connectorUrl = `postgres://stockroom_connector:${connectorPassword}@${HOST}:${PORT}/${DB}`;

writeFileSync(".env.neon",
  `# Local disposable Docker Postgres for Stockroom Inventory (Step 21). Git-ignored; never commit.\n` +
  `TEST_DATABASE_URL=${ownerUrl}\n` +
  `TEST_OWNER_DATABASE_URL=${ownerUrl}\n` +
  `# Migrations and seeding run as the container superuser (fresh-database bootstrap DDL).\n` +
  `DEV_OWNER_DATABASE_URL=${superuserUrl}\n` +
  `CONNECTOR_PASSWORD=${connectorPassword}\n` +
  `OWNER_PASSWORD=${ownerPassword}\n` +
  `# Remote owner URLs are intentionally absent: staging/prod migrations run only after explicit approval.\n`,
  "utf8");

writeFileSync(".dev.vars",
  `# Local secrets for Step 21 dev/tests. Git-ignored; never commit.\n` +
  `BETTER_AUTH_SECRET=${authSecret}\n` +
  `CONFIRMATION_SECRET=${confirmationSecret}\n` +
  `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=${connectorUrl}\n` +
  `# Eval runner vars (paid API): fill in only when a live eval run has been approved.\n` +
  `#ANTHROPIC_API_KEY=\n#EVAL_MODEL=claude-sonnet-4-5\n#EVAL_MCP_URL=\n#EVAL_MCP_TOKEN=\n`,
  "utf8");

function docker(...args) {
  return execFileSync("docker", args, { stdio: ["ignore", "pipe", "pipe"] }).toString();
}

try {
  docker("rm", "-f", CONTAINER);
} catch { /* not present */ }

docker("run", "-d", "--name", CONTAINER,
  "-e", `POSTGRES_PASSWORD=${pgPassword}`,
  "-p", `${HOST}:${PORT}:5432`,
  "postgres:16");

let ready = false;
for (let i = 0; i < 60 && !ready; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  try {
    docker("exec", CONTAINER, "pg_isready", "-U", "postgres", "-q");
    ready = true;
  } catch { /* still starting */ }
}
if (!ready) throw new Error("postgres container not ready in time");

docker("exec", CONTAINER, "createdb", "-U", "postgres", DB);

console.log(`Local bootstrap complete: container ${CONTAINER} on ${HOST}:${PORT}, database ${DB}, and git-ignored env files written (secret values withheld).`);
