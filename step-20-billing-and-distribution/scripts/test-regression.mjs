import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const vitest = join(dirname(require.resolve("vitest/package.json")), "vitest.mjs");
const filters = process.argv.slice(2);
const isolated = ["test/reports.test.ts", "test/user-state.test.ts", "test/billing.test.ts"];
// Each runtime-heavy suite gets its own Node process and Miniflare lifecycle.
const groups = filters.length ? [filters] : [
  isolated.flatMap(path => ["--exclude", path]),
  ...isolated.map(path => [path]),
];

let failed = false;
for (const group of groups) {
  const result = spawnSync(process.execPath, [vitest, "run", ...group], { stdio: "inherit" });
  if (result.error) console.error(result.error.message);
  if (result.status !== 0) failed = true;
}
process.exitCode = failed ? 1 : 0;
