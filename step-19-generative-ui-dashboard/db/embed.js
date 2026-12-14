/**
 * db/embed.js — Seed two-company sales policies & cold-chain product fixture,
 * embed policy passages and product descriptions using @cf/baai/bge-m3 (1,024 dims),
 * and upsert them under forced RLS.
 *
 * Run with:
 *   npm run embed
 *   TARGET_ENV=test npm run embed
 *   TARGET_ENV=prod npm run embed
 */

import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const __dir = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { Client } = require("pg");

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EMBEDDING_DIMENSIONS = 1024;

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
      const value =
        (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
        (rawValue.startsWith("'") && rawValue.endsWith("'"))
          ? rawValue.slice(1, -1)
          : rawValue;
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch {
    // rely on process.env
  }
}

function validateVector(vec) {
  if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Embedding dimension mismatch: expected ${EMBEDDING_DIMENSIONS}, got ${Array.isArray(vec) ? vec.length : typeof vec}`,
    );
  }
  for (let i = 0; i < vec.length; i++) {
    if (typeof vec[i] !== "number" || !Number.isFinite(vec[i])) {
      throw new Error(`Invalid embedding value at index ${i}`);
    }
  }
  return vec;
}

function formatPgVector(vec) {
  return `[${validateVector(vec).join(",")}]`;
}

async function embedViaWorkersAiRest(texts) {
  if (texts.length === 0) return [];
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.WORKERS_AI_API_TOKEN;
  if (!accountId || !token) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be set in .env.neon.");
  }
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: texts }),
  });
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(`Workers AI error (${res.status}): ${JSON.stringify(json.errors ?? json)}`);
  }
  const vectors = json.result?.data;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error(`Workers AI returned ${vectors?.length ?? 0} vectors for ${texts.length} texts.`);
  }
  return vectors.map(validateVector);
}

async function embedDemoTexts(texts) {
  if (texts.length === 0) return [];
  if (!process.argv.includes("--cloudflare-cli")) return embedViaWorkersAiRest(texts);

  const cli = resolve(__dir, "../node_modules/cf/bin/cf");
  const { stdout } = await promisify(execFile)(process.execPath, [
    cli, "ai", "run", EMBEDDING_MODEL, "--mode", "dev",
    "--body", JSON.stringify({ text: texts }),
  ], { timeout: 90_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  const json = JSON.parse(stdout);
  const vectors = json.data ?? json.result?.data;
  if (!Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error("Unexpected Workers AI embedding response.");
  }
  return vectors.map(validateVector);
}

function splitPassages(content) {
  return content
    .split(/\r?\n/)
    .map((line, i) => ({ line: i + 1, content: line.trim() }))
    .filter((p) => p.content.length > 0);
}

async function seedCompanyData(sharedUrl, enterpriseUrl, company) {
  const dbUrl = company.tier === "enterprise" ? enterpriseUrl : sharedUrl;
  const client = new Client({ connectionString: dbUrl, connectionTimeoutMillis: 15_000 });
  await client.connect();

  try {
    // Register enterprise routing row in shared DB's sales.tenants
    if (company.tier === "enterprise") {
      const sharedClient = new Client({ connectionString: sharedUrl, connectionTimeoutMillis: 15_000 });
      await sharedClient.connect();
      try {
        await sharedClient.query("BEGIN");
        await sharedClient.query("SELECT set_config('app.tenant_id', $1, true)", [company.orgId]);
        await sharedClient.query(
          `INSERT INTO sales.tenants (org_id, tier, database_binding_name)
           VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
           ON CONFLICT (org_id) DO UPDATE SET tier = 'enterprise', database_binding_name = 'HYPERDRIVE_ENTERPRISE'`,
          [company.orgId],
        );
        await sharedClient.query("COMMIT");
      } finally {
        await sharedClient.end().catch(() => {});
      }
    }

    // Seed baseline products from org_demo_stockroom if company has none yet
    if (company.orgId !== "org_demo_stockroom") {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', 'org_demo_stockroom', true)");
      const cats = await client.query(
        "SELECT category_id, name FROM sales.categories WHERE org_id = 'org_demo_stockroom'",
      );
      const prods = await client.query(
        "SELECT product_id, category_id, name, current_price, description FROM sales.products WHERE org_id = 'org_demo_stockroom'",
      );
      await client.query("ROLLBACK");

      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [company.orgId]);
      for (const c of cats.rows) {
        await client.query(
          `INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [company.orgId, c.category_id, c.name],
        );
      }
      for (const p of prods.rows) {
        await client.query(
          `INSERT INTO sales.products (org_id, product_id, category_id, name, current_price, description)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (org_id, product_id) DO UPDATE SET description = COALESCE(sales.products.description, EXCLUDED.description)`,
          [company.orgId, p.product_id, p.category_id, p.name, p.current_price, p.description],
        );
      }
      for (const ep of company.extraProducts ?? []) {
        await client.query(
          `INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [company.orgId, ep.categoryId, ep.categoryName],
        );
        await client.query(
          `INSERT INTO sales.products (org_id, product_id, category_id, name, current_price, description)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (org_id, product_id) DO UPDATE SET description = EXCLUDED.description, name = EXCLUDED.name, current_price = EXCLUDED.current_price`,
          [company.orgId, ep.productId, ep.categoryId, ep.name, ep.price, ep.description],
        );
      }
      await client.query("COMMIT");
    }

    // Embed and upsert policy documents + passages
    const allPassages = [];
    for (const doc of company.documents) {
      for (const p of splitPassages(doc.content)) {
        allPassages.push({ documentId: doc.documentId, title: doc.title, ...p });
      }
    }

    const passageVectors = await embedDemoTexts(allPassages.map((p) => p.content));

    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [company.orgId]);

    for (const doc of company.documents) {
      await client.query(
        `INSERT INTO sales.policy_documents (org_id, document_id, title, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
        [company.orgId, doc.documentId, doc.title],
      );
      await client.query(
        `DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2`,
        [company.orgId, doc.documentId],
      );
    }

    for (let i = 0; i < allPassages.length; i++) {
      const p = allPassages[i];
      await client.query(
        `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
         VALUES ($1, $2, $3, $4, $5::vector)`,
        [company.orgId, p.documentId, p.line, p.content, formatPgVector(passageVectors[i])],
      );
    }

    // Embed product descriptions
    const prodRes = await client.query(
      `SELECT product_id, name, description FROM sales.products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id`,
      [company.orgId],
    );
    if (prodRes.rows.length > 0) {
      const prodTexts = prodRes.rows.map((r) => `${r.name}: ${r.description}`);
      const prodVectors = await embedDemoTexts(prodTexts);
      for (let i = 0; i < prodRes.rows.length; i++) {
        await client.query(
          `UPDATE sales.products SET description_embedding = $1::vector WHERE org_id = $2 AND product_id = $3`,
          [formatPgVector(prodVectors[i]), company.orgId, prodRes.rows[i].product_id],
        );
      }
    }

    await client.query("COMMIT");
    console.log(
      `[${company.orgId}] Embedded ${allPassages.length} policy passages and ${prodRes.rows.length} product descriptions.`,
    );
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}

async function main() {
  await loadDevVars();
  const targetEnv = (process.env.TARGET_ENV ?? "dev").toLowerCase();
  if (!["dev", "test", "staging", "prod"].includes(targetEnv)) throw new Error("Set a valid TARGET_ENV.");
  const key = targetEnv.toUpperCase();
  const sharedUrl = process.env[`${key}_OWNER_DATABASE_URL`];
  const enterpriseUrl = process.env[`${key}_ENTERPRISE_OWNER_DATABASE_URL`];

  if (!sharedUrl || !enterpriseUrl) {
    throw new Error(`Missing shared or enterprise owner URL for TARGET_ENV=${targetEnv}`);
  }

  const fixtures = JSON.parse(await readFile(resolve(__dir, "policies.json"), "utf8"));
  for (const company of fixtures.companies) {
    await seedCompanyData(sharedUrl, enterpriseUrl, company);
  }
  console.log(`Embed complete for TARGET_ENV=${targetEnv}.`);
}

main().catch((err) => {
  console.error("Embed failed:", err.message);
  process.exit(1);
});
