/**
 * scripts/provision-prod-demo.mjs
 *
 * Idempotently provisions the two dedicated demo tenants (org_demo_stockroom,
 * org_acme_retail) in production Neon and creates/links the dedicated demo
 * manager account in production D1 using the live Worker's Better Auth
 * sign-up/sign-in API (never plaintext password inserts or staging hashes).
 *
 * Preserves all existing production customer data; never drops, truncates, or
 * overwrites existing rows.
 *
 * Usage (with .env.step21.remote present and DEMO_PASSWORD set in env):
 *   ALLOW_PROD_DEMO_SEED=1 DEMO_EMAIL=... DEMO_PASSWORD=... node scripts/provision-prod-demo.mjs
 */

import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { seedInventoryDatabase } from "../db/seed.js";

const require = createRequire(import.meta.url);
const { Client } = require("pg");

const __dir = dirname(fileURLToPath(import.meta.url));
const PROD_BASE_URL = process.env.PROD_BASE_URL ?? "https://learn-mcp-step-21.moiduddin32.workers.dev";
const PROD_D1_ID = process.env.PROD_D1_ID ?? "e3251cd9-ebfd-412d-93d9-70884e7d8c14";
const DEMO_EMAIL = process.env.DEMO_EMAIL ?? "demo@stockroom.example";
const DEMO_NAME = process.env.DEMO_NAME ?? "Stockroom Demo Manager";
const DEMO_PASSWORD = process.env.DEMO_PASSWORD;

const DEMO_ORGS = [
  { id: "org_demo_stockroom", name: "Stockroom Demo (Main)", slug: "stockroom-demo-main" },
  { id: "org_acme_retail", name: "Acme Retail Demo", slug: "acme-retail-demo" },
];

async function loadProdOwnerUrl() {
  if (process.env.PROD_OWNER_DATABASE_URL) return process.env.PROD_OWNER_DATABASE_URL;
  const remotePath = resolve(__dir, "../.env.step21.remote");
  const text = await readFile(remotePath, "utf8");
  const match = text.match(/^PROD_OWNER_DATABASE_URL=(.+)$/m);
  if (!match) throw new Error("PROD_OWNER_DATABASE_URL not found in env or .env.step21.remote");
  return match[1].trim().replace(/^["']|["']$/g, "");
}

function runD1Query(sql) {
  const cfEntry = resolve(__dir, "../node_modules/cf/bin/cf");
  const out = execFileSync(process.execPath, [cfEntry, "d1", "query", PROD_D1_ID, "--sql", sql], {
    cwd: resolve(__dir, ".."),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out);
}

async function ensureDemoUserViaBetterAuth() {
  if (!DEMO_PASSWORD || DEMO_PASSWORD.length < 16) {
    throw new Error("Set DEMO_PASSWORD (at least 16 characters) in the environment.");
  }

  // Try sign-up first through Better Auth's supported endpoint.
  const signUpRes = await fetch(`${PROD_BASE_URL}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: PROD_BASE_URL },
    body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD, name: DEMO_NAME }),
  });

  if (signUpRes.ok) {
    const data = await signUpRes.json();
    if (!data?.user?.id) throw new Error("Better Auth sign-up succeeded without returning user.id");
    return { userId: data.user.id, created: true };
  }

  // If the user already exists, verify login via Better Auth sign-in.
  const signInRes = await fetch(`${PROD_BASE_URL}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: PROD_BASE_URL },
    body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }),
  });

  if (!signInRes.ok) {
    const body = await signInRes.text();
    throw new Error(`Better Auth sign-up/sign-in failed (${signUpRes.status}/${signInRes.status}): ${body}`);
  }
  const data = await signInRes.json();
  if (!data?.user?.id) throw new Error("Better Auth sign-in succeeded without returning user.id");
  return { userId: data.user.id, created: false };
}

function sqlLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

async function main() {
  if (process.env.ALLOW_PROD_DEMO_SEED !== "1") {
    throw new Error("Set ALLOW_PROD_DEMO_SEED=1 to confirm dedicated demo provisioning in production.");
  }

  const prodOwnerUrl = await loadProdOwnerUrl();

  // 1. Inspect existing production Neon counts before seeding (non-destructive).
  const pgClient = new Client({ connectionString: prodOwnerUrl });
  await pgClient.connect();
  try {
    const { rows } = await pgClient.query(
      "SELECT org_id, count(*)::int AS cnt FROM inventory.products GROUP BY org_id ORDER BY org_id",
    );
    console.log("Existing production Neon products by org_id:", rows);
  } finally {
    await pgClient.end();
  }

  // 2. Idempotently seed the two dedicated demo tenants in production Neon.
  await seedInventoryDatabase(prodOwnerUrl);
  console.log("Production Neon demo tenants provisioned idempotently (org_demo_stockroom, org_acme_retail).");

  // 3. Create or verify the demo user via Better Auth's supported API.
  const { userId, created } = await ensureDemoUserViaBetterAuth();
  console.log(`Production Better Auth user ${created ? "created" : "verified"}: ${DEMO_EMAIL} (${userId})`);

  // 4. Idempotently ensure both demo organizations and owner (manager) memberships exist in D1.
  const now = new Date().toISOString();
  const statements = [];
  for (const org of DEMO_ORGS) {
    statements.push(
      `INSERT OR IGNORE INTO organization (id, name, slug, createdAt) VALUES (${sqlLiteral(org.id)}, ${sqlLiteral(org.name)}, ${sqlLiteral(org.slug)}, ${sqlLiteral(now)});`,
    );
    statements.push(
      `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt) VALUES (${sqlLiteral(`member_${org.id}_${userId}`)}, ${sqlLiteral(org.id)}, ${sqlLiteral(userId)}, 'owner', ${sqlLiteral(now)});`,
    );
  }
  runD1Query(statements.join(" "));
  console.log("Production D1 demo organizations and owner memberships provisioned idempotently.");
}

main().catch((err) => {
  console.error("Provisioning failed:", err.message);
  process.exit(1);
});
