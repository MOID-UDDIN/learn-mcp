import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const capture = process.argv[2] === "--capture";
assert.ok(process.argv.length === 2 || (capture && process.argv.length === 3), "Use no arguments for a release gate, or --capture for a baseline.");
const { EVAL_MODEL, EVAL_BASELINE, EVAL_FIXTURE_REVISION, ANTHROPIC_API_KEY, EVAL_MCP_TOKEN, EVAL_MCP_URL } = process.env;
assert.ok(EVAL_MODEL && EVAL_FIXTURE_REVISION && ANTHROPIC_API_KEY && EVAL_MCP_TOKEN, "Missing eval model, seeded fixture revision, Anthropic key, or staging token.");
assert.equal(EVAL_MCP_URL, "https://learn-mcp-step-18-staging.moiduddin555.workers.dev/mcp", "Automated release evals require the Step 18 staging endpoint.");

const hash = (path) => createHash("sha256").update(readFileSync(new URL(path, import.meta.url))).digest("hex");
const identity = {
  model: EVAL_MODEL,
  fixtureRevision: EVAL_FIXTURE_REVISION,
  cases: hash("../evals/tool-selection.jsonl"),
  scorer: hash("./evals.mjs"),
};
const baseline = capture ? undefined : JSON.parse(EVAL_BASELINE ?? "null");
if (!capture) {
  assert.ok(baseline && Object.keys(identity).every((key) => baseline[key] === identity[key]), "Missing or incomparable approved eval baseline.");
  for (const [key, total] of [["choice", 30], ["live", 3]]) {
    assert.equal(baseline[key]?.total, total, "Invalid baseline case total.");
    assert.ok(Number.isInteger(baseline[key]?.passed) && baseline[key].passed >= 0 && baseline[key].passed <= total, "Invalid baseline score.");
  }
}

const results = {};
for (const [key, total] of [["choice", 30], ["live", 3]]) {
  const run = spawnSync(process.execPath, ["scripts/evals.mjs", `--${key}`], { encoding: "utf8", timeout: 3_400_000 });
  const summary = run.stdout?.split(/\r?\n/).find((line) => line.endsWith(`/${total} passed (--${key}). Widget rendering requires the client pass.`))?.match(/^(\d+)\//);
  if (run.stderr) process.stderr.write(run.stderr);
  if (!capture && run.stdout) process.stdout.write(run.stdout);
  assert.ok(!run.error && !run.signal && summary && [0, 1].includes(run.status), `Eval ${key} did not complete.`);
  const passed = Number(summary[1]);
  assert.ok(passed <= total && run.status === (passed === total ? 0 : 1), "Eval score disagrees with exit status.");
  results[key] = { passed, total };
}
if (capture) {
  console.log(JSON.stringify({ ...identity, ...results }));
} else {
  for (const [key, result] of Object.entries(results)) {
    assert.ok(result.passed >= baseline[key].passed && result.passed === result.total, `${key} eval failed or regressed.`);
  }
}
