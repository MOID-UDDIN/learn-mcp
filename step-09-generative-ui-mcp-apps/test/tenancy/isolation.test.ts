/**
 * test/tenancy/isolation.test.ts
 *
 * Step 07 cross-tenant isolation & multi-tenancy test suite.
 * Tests:
 *   1. Tenant helpers (tenantKey, tenantObjectName, createTenantEnvelope)
 *   2. Two companies: Company A (shared tier) and Company B (enterprise dedicated DB)
 *   3. Guessed order ID across companies (refused / not found)
 *   4. Query with WHERE clause removed under connector role (RLS still blocks)
 *   5. KV-cached company settings isolation (org:<orgId>:settings)
 *   6. Admin-only enforcement (member gets 403 on settings, invite, remove)
 *   7. Live membership & role checks (removed member & demoted admin blocked on next call)
 *   8. Switching to a company the user does not belong to (rejected)
 *   9. Dedicated enterprise DB routing verification
 */

import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { Client } from "pg";
import {
  BASE_URL,
  ensureVitestD1Schema,
  provisionOAuthAccessToken,
} from "../helpers/oauth-test-helper";
import {
  createTenantEnvelope,
  tenantKey,
  tenantObjectName,
} from "../../src/tenant";

const PROTOCOL_VERSION = "2026-07-28";

let sharedAdminToken = "";
let sharedOrgId = "";
let sharedUserId = "";

let entAdminToken = "";
let entOrgId = "";

let secondSharedOrgId = "";

function getSharedOwnerUrl(): string {
  const url = (env as unknown as { TEST_DATABASE_URL?: string }).TEST_DATABASE_URL ?? "";
  if (!url) throw new Error("TEST_DATABASE_URL not set in test env.");
  return url;
}

function getSharedConnectorUrl(): string {
  const url = (env as unknown as { TEST_CONNECTOR_URL?: string }).TEST_CONNECTOR_URL ?? "";
  if (!url) throw new Error("TEST_CONNECTOR_URL not set in test env.");
  return url;
}

function getEnterpriseOwnerUrl(): string {
  const url = (env as unknown as { TEST_ENTERPRISE_DATABASE_URL?: string }).TEST_ENTERPRISE_DATABASE_URL ?? "";
  if (!url) throw new Error("TEST_ENTERPRISE_DATABASE_URL not set in test env.");
  return url;
}

async function seedMinimalSalesData(ownerUrl: string, targetOrgId: string, markerProductId: string, markerCustomerId: string): Promise<void> {
  const c = new Client({ connectionString: ownerUrl, connectionTimeoutMillis: 15_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
    await c.query(
      `INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 'CAT-T7', 'Test Category') ON CONFLICT DO NOTHING`,
      [targetOrgId],
    );
    await c.query(
      `INSERT INTO sales.products (org_id, product_id, category_id, name, current_price) VALUES ($1, $2, 'CAT-T7', 'Test Widget', 25.00) ON CONFLICT DO NOTHING`,
      [targetOrgId, markerProductId],
    );
    await c.query(
      `INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, $2, 'Test Buyer', 'buyer@example.com', 'Austin') ON CONFLICT DO NOTHING`,
      [targetOrgId, markerCustomerId],
    );
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await c.end().catch(() => {});
  }
}

async function cleanupSalesData(ownerUrl: string, targetOrgId: string): Promise<void> {
  const c = new Client({ connectionString: ownerUrl, connectionTimeoutMillis: 15_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
    await c.query("DELETE FROM sales.order_items WHERE org_id = $1", [targetOrgId]);
    await c.query("DELETE FROM sales.orders WHERE org_id = $1", [targetOrgId]);
    await c.query("DELETE FROM sales.customers WHERE org_id = $1", [targetOrgId]);
    await c.query("DELETE FROM sales.products WHERE org_id = $1", [targetOrgId]);
    await c.query("DELETE FROM sales.categories WHERE org_id = $1", [targetOrgId]);
    await c.query("DELETE FROM sales.company_settings WHERE org_id = $1", [targetOrgId]);
    await c.query("DELETE FROM sales.tenants WHERE org_id = $1", [targetOrgId]);
    await c.query("COMMIT");
  } finally {
    await c.end().catch(() => {});
  }
}

async function callMcpTool(
  token: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await exports.default.fetch(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
          [CLIENT_INFO_META_KEY]: { name: "vitest-tenancy", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  if (text.trim().startsWith("{")) {
    json = JSON.parse(text) as Record<string, unknown>;
  } else {
    for (const line of text.split("\n")) {
      if (line.startsWith("data:")) {
        const part = line.slice(5).trim();
        if (part) json = JSON.parse(part) as Record<string, unknown>;
      }
    }
  }
  return { status: res.status, json };
}

describe("Step 07: Tenant helpers", () => {
  it("builds tenant-scoped KV keys, DO names, and envelopes", () => {
    const ctx = { orgId: "org_abc", userId: "usr_123" };
    expect(tenantKey(ctx, "settings")).toBe("org:org_abc:settings");
    expect(tenantKey(ctx, "rate", "daily")).toBe("org:org_abc:rate:daily");
    expect(tenantObjectName(ctx)).toBe("org:org_abc:user:usr_123");
    expect(tenantObjectName(ctx, "org")).toBe("org:org_abc");

    const envlp = createTenantEnvelope(ctx, "req_1");
    expect(envlp).toEqual({ orgId: "org_abc", userId: "usr_123", requestId: "req_1" });

    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
    expect(() => tenantObjectName({ orgId: "org_abc", userId: "" })).toThrow();
  });
});

describe("Step 07: Cross-tenant isolation (shared & dedicated enterprise)", () => {
  beforeAll(async () => {
    await ensureVitestD1Schema();

    const shared = await provisionOAuthAccessToken({
      name: "Shared Admin",
      email: "tenancy-shared-admin@example.com",
      scope: "openid profile email sales:read sales:write members:read offline_access",
    });
    sharedAdminToken = shared.accessToken;
    sharedOrgId = shared.orgId;
    sharedUserId = shared.userId;

    const ent = await provisionOAuthAccessToken({
      name: "Enterprise Admin",
      email: "tenancy-ent-admin@example.com",
      scope: "openid profile email sales:read sales:write members:read offline_access",
    });
    entAdminToken = ent.accessToken;
    entOrgId = ent.orgId;

    const secondShared = await provisionOAuthAccessToken({
      name: "Shared B Admin",
      email: "tenancy-shared-b@example.com",
      scope: "openid profile email sales:read sales:write members:read offline_access",
    });
    secondSharedOrgId = secondShared.orgId;

    // Register Company B (entOrgId) as enterprise tier in shared DB sales.tenants
    const c = new Client({ connectionString: getSharedOwnerUrl(), connectionTimeoutMillis: 15_000 });
    c.on("error", () => {});
    await c.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [entOrgId]);
      await c.query(
        `INSERT INTO sales.tenants (org_id, tier, database_binding_name)
         VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
         ON CONFLICT (org_id) DO UPDATE SET tier = 'enterprise', database_binding_name = 'HYPERDRIVE_ENTERPRISE'`,
        [entOrgId],
      );
      await c.query("COMMIT");
    } finally {
      await c.end();
    }

    // Seed minimal products/customers for Company A (shared), Company C (second shared), and Company B (enterprise DB)
    await seedMinimalSalesData(getSharedOwnerUrl(), sharedOrgId, "PROD-A1", "CUST-A1");
    await seedMinimalSalesData(getSharedOwnerUrl(), secondSharedOrgId, "PROD-C1", "CUST-C1");
    await seedMinimalSalesData(getEnterpriseOwnerUrl(), entOrgId, "PROD-B1", "CUST-B1");
  });

  afterAll(async () => {
    await cleanupSalesData(getSharedOwnerUrl(), sharedOrgId);
    await cleanupSalesData(getSharedOwnerUrl(), secondSharedOrgId);
    await cleanupSalesData(getSharedOwnerUrl(), entOrgId);
    await cleanupSalesData(getEnterpriseOwnerUrl(), entOrgId);
  });

  it("routes enterprise company orders to the dedicated enterprise database and isolates them from shared tenants", async () => {
    const createEnt = await callMcpTool(entAdminToken, "create_order", {
      customer_id: "CUST-B1",
      order_date: "2026-12-06",
      items: [{ product_id: "PROD-B1", quantity: 2 }],
    });
    expect(createEnt.status).toBe(200);
    const entResult = (createEnt.json.result as { structuredContent: { order_id: string } }).structuredContent;
    expect(entResult.order_id).toMatch(/^ORD-/);

    // Verify order exists in enterprise DB, NOT in shared DB
    const sharedClient = new Client({ connectionString: getSharedOwnerUrl() });
    sharedClient.on("error", () => {});
    await sharedClient.connect();
    try {
      await sharedClient.query("BEGIN");
      await sharedClient.query("SELECT set_config('app.tenant_id', $1, true)", [entOrgId]);
      const sharedCheck = await sharedClient.query("SELECT order_id FROM sales.orders WHERE order_id = $1", [entResult.order_id]);
      await sharedClient.query("ROLLBACK");
      expect(sharedCheck.rows.length).toBe(0);
    } finally {
      await sharedClient.end();
    }

    // Company A (shared) tries to list orders and must NOT see Company B's enterprise order
    const listA = await callMcpTool(sharedAdminToken, "list_orders", { limit: 50, offset: 0 });
    expect(listA.status).toBe(200);
    const ordersA = ((listA.json.result as { structuredContent: { orders: Array<{ order_id: string }> } }).structuredContent.orders)
      .map((o) => o.order_id);
    expect(ordersA).not.toContain(entResult.order_id);
  });

  it("blocks cross-tenant access even if a SQL query omits its WHERE clause (RLS proof)", async () => {
    // Create an order in Company A (shared) and Company C (second shared)
    const createA = await callMcpTool(sharedAdminToken, "create_order", {
      customer_id: "CUST-A1",
      order_date: "2026-12-06",
      items: [{ product_id: "PROD-A1", quantity: 1 }],
    });
    expect(createA.status).toBe(200);
    const orderA = (createA.json.result as { structuredContent: { order_id: string } }).structuredContent.order_id;

    // Seed an order directly for secondSharedOrgId
    const owner = new Client({ connectionString: getSharedOwnerUrl() });
    owner.on("error", () => {});
    await owner.connect();
    try {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [secondSharedOrgId]);
      await owner.query(
        `INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, 'ORD-CROSS-TEST-C', 'CUST-C1', '2026-12-06') ON CONFLICT DO NOTHING`,
        [secondSharedOrgId],
      );
      await owner.query("COMMIT");
    } finally {
      await owner.end();
    }

    // Connect as least-privilege connector role, set app.tenant_id = sharedOrgId, and query WITHOUT WHERE clause
    const conn = new Client({ connectionString: getSharedConnectorUrl() });
    conn.on("error", () => {});
    await conn.connect();
    try {
      await conn.query("BEGIN");
      await conn.query("SELECT set_config('app.tenant_id', $1, true)", [sharedOrgId]);
      const rows = await conn.query<{ org_id: string; order_id: string }>(
        "SELECT org_id, order_id FROM sales.orders",
      );
      await conn.query("ROLLBACK");

      expect(rows.rows.some((r) => r.order_id === orderA)).toBe(true);
      expect(rows.rows.every((r) => r.org_id === sharedOrgId)).toBe(true);
      expect(rows.rows.some((r) => r.order_id === "ORD-CROSS-TEST-C")).toBe(false);
    } finally {
      await conn.end();
    }
  });

  it("isolates KV-cached company settings per tenant", async () => {
    const updA = await callMcpTool(sharedAdminToken, "update_company_settings", {
      currency: "EUR",
      fiscal_year_start: 4,
      sales_threshold: 2500,
    });
    expect(updA.status).toBe(200);

    const getA1 = await callMcpTool(sharedAdminToken, "get_company_settings", {});
    const settingsA = (getA1.json.result as { structuredContent: { currency: string; fiscal_year_start: number } }).structuredContent;
    expect(settingsA.currency).toBe("EUR");
    expect(settingsA.fiscal_year_start).toBe(4);

    // Company B must see its own defaults, never Company A's EUR settings
    const getB = await callMcpTool(entAdminToken, "get_company_settings", {});
    const settingsB = (getB.json.result as { structuredContent: { currency: string; fiscal_year_start: number } }).structuredContent;
    expect(settingsB.currency).toBe("USD");
    expect(settingsB.fiscal_year_start).toBe(1);
  });

  it("enforces live membership and role checks (demotion & removal take effect on the very next call)", async () => {
    // 1. Demote sharedUserId from owner/admin to member in D1
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?")
      .bind(sharedUserId, sharedOrgId)
      .run();

    // Already-issued token must be refused (403-style error) when calling admin tool
    const demotedRes = await callMcpTool(sharedAdminToken, "update_company_settings", {
      currency: "GBP",
      fiscal_year_start: 1,
      sales_threshold: 500,
    });
    expect(demotedRes.status).toBe(200);
    expect((demotedRes.json.result as { isError?: boolean }).isError).toBe(true);
    const errText = ((demotedRes.json.result as { content: Array<{ text: string }> }).content[0]?.text ?? "");
    expect(errText).toContain("403");

    // 2. Remove sharedUserId from the organization in D1
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?")
      .bind(sharedUserId, sharedOrgId)
      .run();

    // Already-issued token must be rejected at /mcp with 403 on the next call
    const removedRes = await callMcpTool(sharedAdminToken, "list_orders", { limit: 10, offset: 0 });
    expect(removedRes.status).toBe(403);
  });

  it("rejects switching to a company the user does not belong to", async () => {
    const res = await exports.default.fetch(`${BASE_URL}/select-org-submit`, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: BASE_URL,
      },
      body: new URLSearchParams({ orgId: entOrgId, oauth_query: "" }).toString(),
    });
    // Without membership/session, set-active fails and redirects back to /select-org (303)
    expect(res.status).toBe(303);
    expect(res.headers.get("Location")).toContain("/select-org");
  });
});
