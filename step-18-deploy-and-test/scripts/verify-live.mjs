/**
 * verify-live.mjs — Programmatic OAuth + MCP verification for step-18 test accounts.
 * Run with: node scripts/verify-live.mjs
 * Reads credentials from .env.test-accounts
 */
import { createHash, randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dir, "..");

// Load .env.test-accounts
const envFile = fs.readFileSync(path.join(root, ".env.test-accounts"), "utf8");
const envVars = Object.fromEntries(
  envFile.split("\n")
    .filter(l => l.trim() && !l.startsWith("#"))
    .map(l => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]; })
);

const endpoint = new URL(process.env.STEP18_MCP_URL ?? "");
if (endpoint.protocol !== "https:" || endpoint.pathname !== "/mcp") {
  throw new Error("Set STEP18_MCP_URL to the HTTPS MCP endpoint for the Step 18 test environment.");
}
const BASE_HOST = endpoint.host;
const BASE = endpoint.origin;
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";
const SCOPE = "openid profile email sales:read sales:write members:read";

function req(method, path, body, headers) {
  return new Promise((resolve, reject) => {
    const opts = { hostname: BASE_HOST, path, method, headers: { ...headers } };
    const bodyStr = body
      ? (typeof body === "string" ? body : JSON.stringify(body))
      : null;
    if (bodyStr) opts.headers["Content-Length"] = Buffer.byteLength(bodyStr);
    const r = https.request(opts, (res) => {
      const chunks = [];
      res.on("data", d => chunks.push(d));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
    });
    r.on("error", reject);
    if (bodyStr) r.write(bodyStr);
    r.end();
  });
}

function parseCookies(existing, setCookieHeaders) {
  const map = new Map();
  if (existing) {
    for (const part of existing.split(";")) {
      const idx = part.indexOf("=");
      if (idx > 0) map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
    }
  }
  const headers = Array.isArray(setCookieHeaders) ? setCookieHeaders : (setCookieHeaders ? [setCookieHeaders] : []);
  for (const h of headers) {
    const first = h.split(";")[0];
    const idx = first.indexOf("=");
    if (idx > 0) map.set(first.slice(0, idx).trim(), first.slice(idx + 1).trim());
  }
  return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join("; ");
}

async function oauthFlow(email, password, label) {
  console.log(`\n=== ${label} ===`);

  // 1. Sign in
  const signIn = await req("POST", "/api/auth/sign-in/email",
    JSON.stringify({ email, password, rememberMe: false }),
    { "Content-Type": "application/json", Origin: BASE }
  );
  if (signIn.status !== 200) throw new Error(`Sign-in failed: ${signIn.status} ${signIn.body}`);
  let cookies = parseCookies("", signIn.headers["set-cookie"] || []);
  console.log("  Sign-in OK");

  // 2. Register DCR client
  const reg = await req("POST", "/api/auth/oauth2/register",
    JSON.stringify({ client_name: `cli-verify-${Date.now()}`, redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      token_endpoint_auth_method: "none", scope: SCOPE }),
    { "Content-Type": "application/json" }
  );
  if (reg.status !== 200 && reg.status !== 201) throw new Error(`DCR failed: ${reg.status} ${reg.body}`);
  const clientId = JSON.parse(reg.body).client_id;
  console.log(`  Client registered: ${clientId}`);

  // 3. PKCE
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = `verify-${Date.now()}`;

  const authParams = new URLSearchParams({ response_type: "code", client_id: clientId,
    redirect_uri: REDIRECT_URI, scope: SCOPE, state, code_challenge: challenge,
    code_challenge_method: "S256", resource: `${BASE}/mcp` });
  const authRes = await req("GET", `/api/auth/oauth2/authorize?${authParams}`, null, { Cookie: cookies });
  cookies = parseCookies(cookies, authRes.headers["set-cookie"] || []);
  if (![200, 302].includes(authRes.status)) throw new Error(`Authorize failed: HTTP ${authRes.status}`);
  const redirect = authRes.headers.location ?? JSON.parse(authRes.body).url;
  if (typeof redirect !== "string" || !redirect) throw new Error("Authorize returned no redirect.");
  let loc = new URL(redirect, BASE);
  console.log(`  Authorize redirect: ${loc.pathname}`);

  // 4. Handle /select-org if triggered
  if (loc.pathname === "/select-org") {
    const cont = await req("POST", "/api/auth/oauth2/continue",
      JSON.stringify({ postLogin: true, oauth_query: loc.search.slice(1) }),
      { "Content-Type": "application/json", Origin: BASE, Cookie: cookies }
    );
    cookies = parseCookies(cookies, cont.headers["set-cookie"] || []);
    if (cont.status !== 200) throw new Error(`oauth2/continue failed: ${cont.status} ${cont.body}`);
    const contBody = JSON.parse(cont.body);
    loc = new URL(contBody.url || contBody.redirect_uri || "", BASE);
    console.log(`  After continue: ${loc.pathname}`);
  }

  // 5. Handle /consent
  if (loc.pathname === "/consent") {
    const consentGet = await req("GET", loc.pathname + loc.search, null, { Cookie: cookies });
    cookies = parseCookies(cookies, consentGet.headers["set-cookie"] || []);
    if (!consentGet.body.includes("consentTx")) throw new Error(`No consent_tx. Body: ${consentGet.body.slice(0, 200)}`);
    const txMatch = consentGet.body.match(/var consentTx = "([^"]+)"/);
    const orgIdMatch = consentGet.body.match(/<code>([^<]+)<\/code>/);
    if (!txMatch) throw new Error("Could not extract consent_tx");
    const consentTx = txMatch[1];
    const displayedOrgId = orgIdMatch?.[1] || "";
    console.log(`  Consent orgId: ${displayedOrgId}`);

    const consentSubmit = await req("POST", "/consent-submit",
      JSON.stringify({ accept: true, scope: SCOPE, oauth_query: loc.search.slice(1),
        org_id: displayedOrgId, consent_tx: consentTx }),
      { "Content-Type": "application/json", Origin: BASE, Cookie: cookies }
    );
    cookies = parseCookies(cookies, consentSubmit.headers["set-cookie"] || []);
    if (consentSubmit.status !== 200) throw new Error(`consent-submit failed: ${consentSubmit.status} ${consentSubmit.body}`);
    const csBody = JSON.parse(consentSubmit.body);
    loc = new URL(csBody.url || csBody.redirect_uri || "", BASE);
    assert.equal(loc.searchParams.get("state"), state, "OAuth callback state mismatch.");
    const code = loc.searchParams.get("code");
    if (!code) throw new Error(`No code in: ${loc.toString()}`);

    // 6. Exchange code for token
    const tokenRes = await req("POST", "/api/auth/oauth2/token",
      new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT_URI,
        client_id: clientId, code_verifier: verifier, resource: `${BASE}/mcp` }).toString(),
      { "Content-Type": "application/x-www-form-urlencoded" }
    );
    if (tokenRes.status !== 200) throw new Error(`Token exchange failed: ${tokenRes.status} ${tokenRes.body}`);
    const tok = JSON.parse(tokenRes.body);
    const accessToken = tok.access_token;
    console.log(`  Access token obtained (${accessToken.length} chars)`);

    // 7. MCP calls
    async function mcpCall(toolName, args) {
      const r = await req("POST", "/mcp",
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: toolName, arguments: args,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
              "io.modelcontextprotocol/clientInfo": { name: "cli-verify", version: "1.0.0" }
            } } }),
        { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}`,
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call", "mcp-name": toolName,
          host: BASE_HOST }
      );
      const raw = r.body.startsWith("{") ? r.body : r.body.split("\n").find(l => l.startsWith("data: "))?.slice(6);
      if (!raw) return { status: r.status, json: {} };
      const parsed = JSON.parse(raw);
      return { status: r.status, json: parsed };
    }

    // list_orders
    const orders = await mcpCall("list_orders", { limit: 5 });
    const sc = orders.json.result?.structuredContent;
    assert(orders.status === 200 && sc?.orders?.length > 0, "Expected a nonempty order page");
    console.log(`  list_orders: status=${orders.status} count=${sc?.count} has_more=${sc?.has_more}`);

    // list_company_members (admin only)
    const members = await mcpCall("list_company_members", { limit: 5 });
    const msc = members.json.result?.structuredContent;
    assert(members.status === 200 && msc?.members?.length > 0
      && msc.members.every((member) => member.email === email), "Unexpected organization membership");
    console.log(`  list_company_members: status=${members.status} members=${JSON.stringify(msc?.members?.map(m => m.email))}`);

    // list_my_companies
    const companies = await mcpCall("list_my_companies", {});
    const csc = companies.json.result?.structuredContent;
    console.log(`  list_my_companies: status=${companies.status} company=${csc?.companies?.[0]?.name}`);

    // describe_schema
    const schema = await mcpCall("describe_schema", {});
    assert(schema.status === 200 && schema.json.result?.structuredContent?.tables?.length === 5,
      "Expected five schema tables");
    console.log(`  describe_schema: status=${schema.status} tables=${schema.json.result?.structuredContent?.tables?.length}`);

    // Verify cross-company arg rejection (extra field should be rejected by strict schema)
    const badArg = await mcpCall("describe_schema", { orgId: "another-company" });
    const badArgText = JSON.stringify(badArg.json);
    const badArgRejected = badArg.status !== 200 || (badArgText.includes("error") && !badArgText.includes('"tables"'));
    console.log(`  orgId-arg rejected: ${badArgRejected ? "PASS" : "FAIL"}`);
    assert(badArgRejected, "Unexpected orgId argument was accepted");

    // Verify unconfirmed write blocked
    const unconfirmed = await mcpCall("create_order", { customer_id: "CUST-01", order_date: "2026-12-09", items: [{ product_id: "PROD-01", quantity: 1 }] });
    const unconfirmedText = JSON.stringify(unconfirmed.json);
    const confirmRequired = unconfirmedText.includes("input_required") || unconfirmedText.includes("confirm") || unconfirmedText.includes("Confirmation");
    console.log(`  Unconfirmed write blocked: ${confirmRequired ? "PASS" : "FAIL"}`);
    assert(confirmRequired && !unconfirmed.json.result?.structuredContent?.order_id,
      "Unconfirmed write did not return an approval challenge");

    return { email, orgId: displayedOrgId, accessToken, ordersCount: sc?.count, companyName: csc?.companies?.[0]?.name };
  }

  throw new Error("Did not reach consent page");
}

async function main() {
  try {
    assert.equal((await req("GET", "/mcp")).status, 401);
    for (const route of ["/widget-preview", "/auditSink", "/setAuditStub"]) {
      assert.equal((await req("GET", route)).status, 404);
    }
    const alice = await oauthFlow(
      envVars.ALICE_EMAIL, envVars.ALICE_PASSWORD,
      "Alice – Stockroom Demo Distributors (shared)"
    );

    // Brief pause to avoid DCR rate limit
    await new Promise(r => setTimeout(r, 3000));

    const bob = await oauthFlow(
      envVars.BOB_EMAIL, envVars.BOB_PASSWORD,
      "Bob – Atlas Cold-Chain Wholesale (enterprise)"
    );

    assert.equal(alice.companyName, "Stockroom Demo Distributors");
    assert.equal(bob.companyName, "Atlas Cold-Chain Wholesale");
    assert(alice.orgId && bob.orgId && alice.orgId !== bob.orgId, "Expected distinct organizations");

    console.log("\n=== SUMMARY ===");
    console.log(`  Alice (${alice.email}): company="${alice.companyName}" orgId=${alice.orgId} ordersCount=${alice.ordersCount} tier=shared`);
    console.log(`  Bob (${bob.email}): company="${bob.companyName}" orgId=${bob.orgId} ordersCount=${bob.ordersCount} tier=enterprise`);
    console.log("  RESULT: PASS");
  } catch (e) {
    console.error("\nLive verification failed:", e instanceof assert.AssertionError ? e.message : "OAuth or MCP request failed");
    process.exit(1);
  }
}

main();
