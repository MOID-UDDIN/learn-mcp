/**
 * scripts/check-query-org-filters.mjs
 *
 * Static analysis: scan every SQL string in src/index.ts and verify that
 * business-table queries carry an explicit org_id filter.
 *
 * This catches Bug 3 from the step-06 README: a query that relies ONLY on
 * RLS for tenant isolation without an explicit WHERE org_id = $N clause.
 * RLS still protects the data at runtime, but defence-in-depth requires both.
 *
 * The script is intentionally simple: it looks for SQL strings that reference
 * one of the known business tables and checks for "org_id" nearby.
 *
 * Exit code 0 = all queries have org_id filter.
 * Exit code 1 = at least one query is missing an explicit org_id filter.
 *
 * Run: node scripts/check-query-org-filters.mjs
 */

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));
const FILES_TO_SCAN = [
  resolve(__dir, "../src/index.ts"),
  resolve(__dir, "../src/imports.ts"),
  resolve(__dir, "../src/reports.ts"),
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

// Business table names (not auth tables, not schema_migrations)
const BUSINESS_TABLES = [
  "sales.orders",
  "sales.order_items",
  "sales.products",
  "sales.customers",
  "sales.categories",
  "staging.flat_sales",
  "sales.flat_1nf",
  "sales.company_playbooks",
  "sales.imports",
  "sales.import_rows",
  "sales.reports",
  "sales.report_lines",
];

// Extract template literal SQL strings and regular string SQL fragments
// We look for backtick template literals that contain SQL keywords
const SQL_PATTERN = /`([^`]*(?:SELECT|INSERT|UPDATE|DELETE)[^`]*)`/gi;

let failed = false;
const issues = [];

let match;
while ((match = SQL_PATTERN.exec(src)) !== null) {
  const sql = match[1];
  const upperSql = sql.toUpperCase();

  // Does this SQL touch a business table?
  const touchesBusinessTable = BUSINESS_TABLES.some(t =>
    upperSql.includes(t.toUpperCase())
  );

  if (!touchesBusinessTable) continue;

  // Does it have org_id somewhere?
  if (!sql.includes("org_id")) {
    issues.push(`Missing org_id filter in SQL:\n  ${sql.trim().slice(0, 120)}...`);
    failed = true;
  }
}

if (issues.length > 0) {
  console.error("check-query-org-filters: FAILED");
  console.error(`Found ${issues.length} business-table query/queries without explicit org_id filter:`);
  for (const issue of issues) {
    console.error("\n" + issue);
  }
  console.error(
    "\nNote: RLS still protects at runtime (Bug 3 from the step-06 README), " +
    "but explicit org_id filters are required for defence in depth."
  );
  process.exit(1);
} else {
  console.log(`check-query-org-filters: OK — all ${BUSINESS_TABLES.length} table checks passed.`);
  process.exit(0);
}
