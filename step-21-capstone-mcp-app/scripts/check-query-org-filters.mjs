/**
 * scripts/check-query-org-filters.mjs
 *
 * Static analysis: scan SQL strings in src/ and verify that
 * every business-table query carries an explicit org_id filter.
 */

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));
const FILES_TO_SCAN = [
  resolve(__dir, "../src/index.ts"),
  resolve(__dir, "../src/inventory.ts"),
  resolve(__dir, "../src/skills/skills.ts"),
];

let src = "";
for (const filePath of FILES_TO_SCAN) {
  try {
    src += "\n" + readFileSync(filePath, "utf8");
  } catch (err) {
    console.error(`ERROR: Could not read ${filePath}: ${err.message}`);
    process.exit(1);
  }
}

const BUSINESS_TABLES = [
  "inventory.suppliers",
  "inventory.products",
  "inventory.stock_movements",
  "inventory.purchase_orders",
  "inventory.purchase_order_items",
  "inventory.company_playbooks",
];

const SQL_PATTERN = /`([^`]*(?:SELECT|INSERT|UPDATE|DELETE)[^`]*)`/gi;

let failed = false;
const issues = [];

let match;
while ((match = SQL_PATTERN.exec(src)) !== null) {
  const sql = match[1];
  const upperSql = sql.toUpperCase();

  const touchesBusinessTable = BUSINESS_TABLES.some((t) =>
    upperSql.includes(t.toUpperCase()),
  );

  if (!touchesBusinessTable) continue;

  if (!sql.includes("org_id")) {
    issues.push(`Missing org_id filter in SQL:\n  ${sql.trim().slice(0, 120)}...`);
    failed = true;
  }
}

if (failed) {
  console.error("FAIL: Queries missing explicit org_id filter:");
  for (const issue of issues) {
    console.error("  -", issue);
  }
  process.exit(1);
}

console.log(`PASS: All inventory queries in ${FILES_TO_SCAN.length} files carry explicit org_id filters (${BUSINESS_TABLES.length} tables checked).`);
