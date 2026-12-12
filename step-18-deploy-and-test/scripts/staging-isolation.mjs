import assert from "node:assert/strict";

const endpoint = "https://learn-mcp-step-18-staging.moiduddin555.workers.dev/mcp";
const fixtureConfig = process.env.STEP18_STAGING_TENANTS?.trim();
assert.ok(fixtureConfig, "Set the STEP18_STAGING_TENANTS staging environment secret.");
let tenants;
try {
  tenants = JSON.parse(fixtureConfig);
} catch {
  throw new Error("STEP18_STAGING_TENANTS must contain valid JSON.");
}
assert.ok(Array.isArray(tenants) && tenants.length === 3, "Supply three isolated staging demo identities.");
assert.ok(tenants.every((tenant) => tenant && typeof tenant === "object") &&
  tenants.map(({ tier }) => tier).sort().join(",") === "enterprise,shared,shared",
  "Staging fixtures must cover two shared companies and one enterprise company.");
for (const key of ["token", "customerId", "orderId"]) {
  const values = tenants.map((tenant) => tenant[key]);
  assert.ok(values.every((value) => typeof value === "string" && value.length > 0) &&
    new Set(values).size === values.length, `Staging demo identities need distinct ${key} values.`);
}

async function request(method, params, token) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
  };
  if (method === "tools/call") headers["mcp-name"] = params.name;
  if (token) headers.authorization = `Bearer ${token}`;
  const meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": { name: "step18-release-gate", version: "1.0.0" },
  };
  return fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta } }),
    signal: AbortSignal.timeout(30_000),
  });
}

async function result(method, params, token) {
  const response = await request(method, params, token);
  assert.equal(response.status, 200, `${method} returned unexpected HTTP status.`);
  const text = await response.text();
  const data = text.trimStart().startsWith("{") ? text :
    text.split(/\r?\n/).find((line) => line.startsWith("data: "))?.slice(6);
  assert.ok(data, "Missing MCP response.");
  const json = JSON.parse(data);
  assert.ok(json.result && !json.error && !json.result.isError, `${method} returned an MCP error.`);
  return json.result;
}

const devToken = process.env.STEP18_DEV_TOKEN;
assert.ok(devToken && !tenants.some(({ token }) => token === devToken), "Supply a genuine token issued by the isolated dev environment.");
function fixtureClaims(token, allowedOrigins) {
  let claims;
  try {
    claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  } catch {
    throw new Error("Expected an OAuth fixture JWT.");
  }
  assert.ok(claims && typeof claims.exp === "number" && claims.exp > Date.now() / 1000,
    "An OAuth fixture JWT is expired or invalid. Rotate the environment's fixture credentials.");
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  assert.ok(allowedOrigins.some((origin) => claims.iss === origin + "/api/auth" && audience.includes(origin + "/mcp")),
    "An OAuth fixture JWT has the wrong issuer or audience.");
  return claims;
}
fixtureClaims(devToken, ["http://localhost:8787", "https://learn-mcp-step-18-dev.moiduddin555.workers.dev"]);

for (const { token } of tenants) {
  const { scope } = fixtureClaims(token, [new URL(endpoint).origin]);
  const scopes = typeof scope === "string" ? scope.split(/\s+/) : [];
  assert.ok(scopes.includes("sales:read") && scopes.every((scope) =>
    ["openid", "profile", "email", "sales:read"].includes(scope)),
    "Each staging fixture must use read-only sales scope.");
}
if (process.argv.includes("--check-config")) {
  console.log("Staging fixture inputs passed preflight.");
  process.exit(0);
}

const metadata = await fetch(new URL("/.well-known/oauth-protected-resource/mcp", endpoint), {
  redirect: "error",
  signal: AbortSignal.timeout(30_000),
});
assert.equal(metadata.status, 200, "Staging OAuth metadata is unavailable.");
const resource = await metadata.json();
assert.equal(resource.resource, endpoint, "Staging resource metadata for MCP is incorrect.");
assert.deepEqual(resource.authorization_servers, [new URL("/api/auth", endpoint).href],
  "Staging OAuth issuer is not environment-specific.");

assert.equal((await request("tools/list", {})).status, 401, "Anonymous MCP request was not rejected.");
assert.equal((await request("tools/list", {}, devToken)).status, 401, "Staging accepted a dev token.");

for (const caller of tenants) {
  const { tools } = await result("tools/list", {}, caller.token);
  assert.ok(tools?.some(({ name }) => name === "list_orders"), "Authenticated tool catalog lacks list_orders.");
  for (const fixture of tenants) {
    const response = await result("tools/call", {
      name: "list_orders",
      arguments: { customer_id: fixture.customerId, limit: 5 },
    }, caller.token);
    const orders = response.structuredContent?.orders;
    assert.ok(Array.isArray(orders), "Orders response lacks structured data.");
    if (caller === fixture) {
      assert.ok(orders.some(({ order_id }) => order_id === fixture.orderId), "Own seeded order is missing.");
    } else {
      assert.equal(orders.length, 0, "Cross-tenant order lookup returned data.");
    }
  }
}
console.log("Staging passed authenticated catalog, three own-fixture reads, six cross-tenant reads, and two authentication refusals.");
