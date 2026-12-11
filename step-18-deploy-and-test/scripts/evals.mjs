import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const mode = process.argv[2] ?? "--validate";
const cases = readFileSync(new URL("../evals/tool-selection.jsonl", import.meta.url), "utf8")
  .trim().split(/\r?\n/).map((line) => JSON.parse(line));
if (cases.length !== 30 || new Set(cases.map(({ id }) => id)).size !== 30) {
  throw new Error("Expected 30 unique eval cases.");
}
if (mode === "--validate") {
  console.log("Validated 30 eval cases. No API requests made.");
  process.exit(0);
}
if (!["--choice", "--live"].includes(mode)) {
  throw new Error("Use --validate, --choice, or --live.");
}

const { ANTHROPIC_API_KEY, EVAL_MODEL, STEP_18_EVAL_MCP_URL, STEP_18_EVAL_MCP_TOKEN } = process.env;
if (!ANTHROPIC_API_KEY || !EVAL_MODEL || !STEP_18_EVAL_MCP_URL || !STEP_18_EVAL_MCP_TOKEN) {
  throw new Error("Set ANTHROPIC_API_KEY, EVAL_MODEL, STEP_18_EVAL_MCP_URL and STEP_18_EVAL_MCP_TOKEN.");
}
const endpoint = new URL(STEP_18_EVAL_MCP_URL);
if (endpoint.protocol !== "https:" || endpoint.pathname !== "/mcp" ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
  throw new Error("STEP_18_EVAL_MCP_URL must be an HTTPS /mcp endpoint without credentials.");
}
const headers = {
  authorization: `Bearer ${STEP_18_EVAL_MCP_TOKEN}`,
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

const liveIds = new Set(["01", "07", "20"]);
const selected = mode === "--live" ? cases.filter(({ id }) => liveIds.has(id)) : cases;
const allowed = [...new Set(selected.map(({ tool }) => tool))];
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
      mcp_servers: [{ type: "url", url: endpoint.href, name: "stockroom", authorization_token: STEP_18_EVAL_MCP_TOKEN }],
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
  const argsMatch = Object.entries(example.arguments).every(([key, value]) =>
    isDeepStrictEqual(actual?.input?.[key], value));
  const error = content.some(({ type, is_error }) => type === "mcp_tool_result" && is_error);
  const pass = calls.length === 1 && actual.name === example.tool && argsMatch && !error;
  passed += Number(pass);
  console.log(`| ${example.id} | ${example.tool} | ${actual?.name ?? "none"} | ${argsMatch ? "yes" : "no"} | ${pass ? "PASS" : "FAIL"} |`);
}
console.log(`${passed}/${selected.length} passed (${mode}). Widget rendering requires the client pass.`);
process.exitCode = passed === selected.length ? 0 : 1;
