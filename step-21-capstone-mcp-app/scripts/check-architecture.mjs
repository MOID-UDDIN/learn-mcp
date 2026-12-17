/**
 * scripts/check-architecture.mjs
 *
 * Portable implementation of the Step 21 architecture boundaries documented
 * in ARCHITECTURE.md. scripts/check-architecture.sh delegates here so the
 * check runs identically locally and in CI without requiring ripgrep.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const root = join(import.meta.dirname, "..");
const violations = [];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const allFiles = walk(join(root, "src"));
const rel = (p) => relative(root, p).split(sep).join("/");
const isGenerated = (r) => r.startsWith("src/widgets/generated/");
const files = allFiles.filter((p) => !isGenerated(rel(p)));
const linesOf = (p) => readFileSync(p, "utf8").split(/\r?\n/);

for (const p of files) {
  const r = rel(p);
  const lines = linesOf(p);
  lines.forEach((source, idx) => {
    const line = idx + 1;

    // Rule 1: tenant transaction SQL belongs to src/db.ts only.
    if (r !== "src/db.ts" &&
        (/"(BEGIN|COMMIT|ROLLBACK)"/.test(source) || /set_config\(\s*'app\.tenant_id'/.test(source))) {
      violations.push(`Rule 1 violation at ${r}:${line}`);
    }

    // Rule 1: the "pg" driver is imported at runtime only by src/db.ts
    // (src/inventory.ts may use a type-only import).
    if (r !== "src/db.ts" && /from\s+["']pg["']|require\(\s*["']pg["']\)/.test(source)) {
      const typeOnly = /^\s*import\s+type\b/.test(source) && r === "src/inventory.ts";
      if (!typeOnly) violations.push(`Rule 1 violation at ${r}:${line}`);
    }

    // Rule 2: tenant-scoped names are built only in src/tenant.ts.
    if (r !== "src/tenant.ts" && /org:\$\{[^}]*(orgId|organizationId)/.test(source)) {
      violations.push(`Rule 2 violation at ${r}:${line}`);
    }

    // Rule 3: single readers for the two Worker secrets.
    if (/\.BETTER_AUTH_SECRET\b/.test(source) && !["src/auth.ts", "src/auth-ui.ts"].includes(r)) {
      violations.push(`Rule 3 violation at ${r}:${line}`);
    }
    if (/\.CONFIRMATION_SECRET\b/.test(source) && r !== "src/confirmation.ts") {
      violations.push(`Rule 3 violation at ${r}:${line}`);
    }

    // Rule 4: widget import surface, and Worker references to widgets only
    // through src/widgets/generated/.
    const isImportLine = /from\s+["']/.test(source);
    if (!isImportLine) return;
    if (r.startsWith("src/widgets/")) {
      const allowedModule =
        /^import\s+(\s?type\s)?[^\n]*?from\s+["'](react|react-dom|react-dom\/client|@modelcontextprotocol\/ext-apps)(\/[a-z-]+)?["'];?$/.test(source) ||
        /^import\s+type\s+[^\n]*?from\s+["'](react|react-dom|@modelcontextprotocol\/ext-apps)(\/[a-z-]+)?["'];?$/.test(source);
      const specifier = source.match(/from\s+["']([^"']+)["']/)?.[1] ?? "";
      const allowedPath = specifier.startsWith("../../contracts/") || specifier.startsWith("../shared/") ||
        specifier === "react" || specifier.startsWith("react-dom") ||
        specifier.startsWith("@modelcontextprotocol/ext-apps");
      if (!allowedModule && !allowedPath) violations.push(`Rule 4 violation at ${r}:${line}`);
    } else {
      const specifier = source.match(/from\s+["'](\.[^"']*)["']/)?.[1] ?? "";
      if (specifier.startsWith("./widgets/") && !specifier.startsWith("./widgets/generated/")) {
        violations.push(`Rule 4 violation at ${r}:${line}`);
      }
    }

    // Rule 5: contracts import nothing beyond zod.
    if (r.startsWith("src/contracts/")) {
      const specifier = source.match(/from\s+["']([^"']+)["']/)?.[1] ?? "";
      if (specifier && specifier !== "zod") violations.push(`Rule 5 violation at ${r}:${line}`);
    }
  });
}

// Rule 6: tool input schemas never take org/user identifier fields.
{
  const indexSource = readFileSync(join(root, "src/index.ts"), "utf8");
  let cursor = indexSource.indexOf("inputSchema");
  while (cursor >= 0) {
    const windowText = indexSource.slice(cursor, cursor + 800);
    const objectMatch = windowText.match(/z\.object\(\s*\{([\s\S]*?)\}/);
    if (objectMatch && /\b(?:orgId|org_id|userId|user_id|organization_id)\s*:/.test(objectMatch[1])) {
      const line = indexSource.slice(0, cursor).split(/\r?\n/).length;
      violations.push(`Rule 6 violation at src/index.ts:${line}`);
    }
    cursor = indexSource.indexOf("inputSchema", cursor + 1);
  }
}

if (violations.length) {
  for (const v of violations) console.error(v);
  process.exit(1);
}
console.log("Architecture check passed.");
