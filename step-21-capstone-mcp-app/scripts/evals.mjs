/**
 * scripts/evals.mjs — evaluation runner for Stockroom Inventory.
 *
 * Dataset: evals/inventory-evals.json (25 realistic prompts, each with the
 * expected tool and, where a screen applies, the expected widget resource).
 *
 * Modes:
 *   node scripts/evals.mjs --validate   offline structural validation (no network)
 *   node scripts/evals.mjs --choice     model tool-choice eval via the Claude API
 *   node scripts/evals.mjs --live       live MCP connector eval via the Claude API
 *
 * --choice and --live require ANTHROPIC_API_KEY plus the EVAL_* variables
 * listed in .dev.vars.example, and they make paid API calls: run them only
 * when you have explicitly approved doing so. --live additionally requires
 * EVAL_MCP_URL / EVAL_MCP_TOKEN pointing at the deployed HTTPS /mcp endpoint.
 */

import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const datasetPath = new URL("../evals/inventory-evals.json", import.meta.url);
const toolPolicyPath = new URL("../src/tool-policy.ts", import.meta.url);
const indexPath = new URL("../src/index.ts", import.meta.url);

// Registered widget resources (kept in sync with src/index.ts UI resource URIs).
const REGISTERED_WIDGET_URIS = new Set([
  "ui://stockroom/stockroom/stock-table.html",
  "ui://stockroom/stockroom/reorder-form.html",
  "ui://stockroom/stockroom/po-card.html",
  "ui://stockroom/stockroom/inventory-dashboard.html",
]);
const WIDGET_URI_SUFFIXES = ["stock-table.html", "reorder-form.html", "po-card.html", "inventory-dashboard.html"];

function registeredUrisFromServerSource() {
  const source = readFileSync(indexPath, "utf8");
  const uris = new Set();
  for (const suffix of WIDGET_URI_SUFFIXES) {
    const match = source.match(new RegExp(`ui://[\\w-]+/${suffix}`));
    if (match) uris.add(match[0]);
  }
  return uris;
}

function toolNamesFromPolicySource() {
  const source = readFileSync(toolPolicyPath, "utf8");
  const body = source.slice(source.indexOf("export const toolPolicy"), source.indexOf("export const toolCall"));
  const names = [];
  for (const line of body.split(/\r?\n/)) {
    const match = line.match(/^\s{2}([a-z0-9_]+):/);
    if (match) names.push(match[1]);
  }
  return new Set(names);
}

function loadCases() {
  const dataset = JSON.parse(readFileSync(datasetPath, "utf8"));
  const prompts = dataset.prompts ?? [];
  const errors = [];

  if (prompts.length !== 25) errors.push(`Expected 25 prompts, found ${prompts.length}.`);
  const ids = prompts.map((p) => String(p.id));
  if (new Set(ids).size !== ids.length) errors.push("Prompt ids must be unique.");
  for (const p of prompts) {
    if (!Number.isInteger(p.id) || p.id < 1 || p.id > 25) errors.push(`Prompt ${p.id}: id must be an integer 1..25.`);
    if (p.role !== "staff" && p.role !== "manager") errors.push(`Prompt ${p.id}: role must be staff or manager.`);
    if (typeof p.prompt !== "string" || !p.prompt.trim()) errors.push(`Prompt ${p.id}: prompt text is missing.`);
    if (typeof p.expectedTool !== "string" || !p.expectedTool.trim()) errors.push(`Prompt ${p.id}: expectedTool is missing.`);
    if (p.expectedScreen !== null && typeof p.expectedScreen !== "string") {
      errors.push(`Prompt ${p.id}: expectedScreen must be a string or null.`);
    }
  }

  const toolNames = toolNamesFromPolicySource();
  for (const p of prompts) {
    if (p.expectedTool && !toolNames.has(p.expectedTool)) {
      errors.push(`Prompt ${p.id}: expectedTool "${p.expectedTool}" is not a registered tool.`);
    }
  }

  const serverUris = registeredUrisFromServerSource();
  const validUris = new Set([...REGISTERED_WIDGET_URIS, ...serverUris]);
  for (const p of prompts) {
    if (p.expectedScreen && !validUris.has(p.expectedScreen)) {
      errors.push(`Prompt ${p.id}: expectedScreen "${p.expectedScreen}" is not a registered widget resource.`);
    }
  }

  if (errors.length) {
    console.error("Validation failed:");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  return prompts;
}

const mode = process.argv[2] ?? "--validate";
const cases = loadCases();

if (mode === "--validate") {
  const roles = { staff: cases.filter((c) => c.role === "staff").length, manager: cases.filter((c) => c.role === "manager").length };
  const screens = cases.filter((c) => c.expectedScreen).length;
  const tools = new Set(cases.map((c) => c.expectedTool));
  console.log(`Validated ${cases.length} eval prompts (staff ${roles.staff}, manager ${roles.manager}); ${screens} expect a widget screen; ${tools.size} distinct expected tools. No API requests made.`);
  process.exit(0);
}

if (!["--choice", "--live"].includes(mode)) {
  throw new Error("Use --validate, --choice, or --live.");
}

const { ANTHROPIC_API_KEY, EVAL_MODEL, EVAL_MCP_URL, EVAL_MCP_TOKEN } = process.env;
if (!ANTHROPIC_API_KEY || !EVAL_MODEL || !EVAL_MCP_URL || !EVAL_MCP_TOKEN) {
  throw new Error("Set ANTHROPIC_API_KEY, EVAL_MODEL, EVAL_MCP_URL and EVAL_MCP_TOKEN (see .dev.vars.example).");
}
const endpoint = new URL(EVAL_MCP_URL);
if (endpoint.protocol !== "https:" || endpoint.pathname !== "/mcp" ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
  throw new Error("EVAL_MCP_URL must be an HTTPS /mcp endpoint without credentials.");
}

const headers = {
  authorization: `Bearer ${EVAL_MCP_TOKEN}`,
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  "mcp-protocol-version": "2026-07-28",
  "mcp-method": "tools/list",
};

const definitions = [];
let cursor;
do {
  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: cursor ? { cursor } : {} }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`tools/list HTTP ${response.status}`);
  const body = await response.text();
  const data = body.trimStart().startsWith("{") ? body :
    body.split(/\r?\n/).find((line) => line.startsWith("data: "))?.slice(6);
  const result = data && JSON.parse(data).result;
  if (!Array.isArray(result?.tools)) throw new Error("tools/list returned no catalog.");
  definitions.push(...result.tools);
  cursor = result.nextCursor;
} while (cursor);

// Live runs are restricted to a small read-only subset to bound paid usage.
const liveIds = new Set(["1", "18", "19"]);
const selected = mode === "--live" ? cases.filter(({ id }) => liveIds.has(String(id))) : cases;
const allowed = [...new Set(selected.map(({ expectedTool }) => expectedTool))];
if (mode === "--live" && allowed.some((name) =>
  !definitions.some((tool) => tool.name === name && tool.annotations?.readOnlyHint === true))) {
  throw new Error("Live eval refused: an allowlisted tool lacks a read-only annotation.");
}

let passed = 0;
for (const example of selected) {
  const request = {
    model: EVAL_MODEL,
    max_tokens: 512,
    messages: [{ role: "user", content: example.prompt }],
    ...(mode === "--live" ? {
      mcp_servers: [{ type: "url", url: endpoint.href, name: "stockroom", authorization_token: EVAL_MCP_TOKEN }],
      tools: [{
        type: "mcp_toolset",
        mcp_server_name: "stockroom",
        default_config: { enabled: false },
        configs: Object.fromEntries(allowed.map((name) => [name, { enabled: true }])),
      }],
    } : {
      tools: definitions.map(({ name, description, inputSchema }) => ({
        name, description, input_schema: inputSchema,
      })),
    }),
  };
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    redirect: "error",
    headers: {
      "content-type": "application/json",
      "x-api-key": ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      ...(mode === "--live" ? { "anthropic-beta": "mcp-client-2025-11-20" } : {}),
    },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`Claude API HTTP ${response.status} on case ${example.id}`);
  const { content } = await response.json();
  const calls = content.filter(({ type }) => type === (mode === "--live" ? "mcp_tool_use" : "tool_use"));
  const actual = calls[0];
  const expectedArgs = example.arguments ?? {};
  const argsMatch = Object.keys(expectedArgs).length === 0 || Object.entries(expectedArgs).every(([key, value]) =>
    isDeepStrictEqual(actual?.input?.[key], value));
  const error = content.some(({ type, is_error }) => type === "mcp_tool_result" && is_error);
  const pass = calls.length === 1 && actual.name === example.expectedTool && argsMatch && !error;
  passed += Number(pass);
  console.log(`| ${example.id} | ${example.role} | ${example.expectedTool}${example.expectedScreen ? ` + ${example.expectedScreen}` : ""} | ${actual?.name ?? "none"} | ${pass ? "PASS" : "FAIL"} |`);
}
console.log(`${passed}/${selected.length} tool choices matched (${mode}). Expected widget screens are confirmed in the manual client pass, which this runner does not perform.`);
process.exitCode = passed === selected.length ? 0 : 1;
