/**
 * test/user-state.test.ts
 *
 * Integration tests for Step 11: Per-User State with Durable Objects (`UserState`).
 * Covers:
 *   1. Tenant isolation: same userId in different orgs never share a UserState object
 *   2. Draft persistence across multiple add_to_draft / view_draft / clear_draft calls
 *   3. End-to-end submit_draft + idempotent retry when Neon already has the order
 *   4. Concurrent rate limiting: 25 simultaneous write calls -> exactly 20 pass, 5 get recoverable retry error; read-only view_draft unaffected
 *   5. 24-hour stale draft cleanup alarm via runDurableObjectAlarm
 */

/// <reference path="../node_modules/@cloudflare/vitest-plugin/types/cloudflare-test.d.ts" />
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm } from "cloudflare:test";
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
  fetchWithFixtureConfirmation,
  provisionOAuthAccessToken,
} from "./helpers/oauth-test-helper";
import { getUserStateStub } from "../src/user-state";
import { selectHyperdriveForTenant } from "../src/db";
import { tenantObjectName } from "../src/tenant";

const PROTOCOL_VERSION = "2026-07-28";

let tokenA = "";
let orgA = "";
let tokenB = "";
let orgB = "";
let rateLimitToken = "";
let rateLimitOrg = "";

function getTestOwnerUrl(): string {
  const url = (env as unknown as { TEST_DATABASE_URL?: string }).TEST_DATABASE_URL ?? "";
  if (!url) throw new Error("TEST_DATABASE_URL not set in test env.");
  return url;
}

async function seedMinimalSalesOrg(targetOrgId: string): Promise<void> {
  const c = new Client({ connectionString: getTestOwnerUrl(), connectionTimeoutMillis: 15_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
    await c.query(
      `INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 'grains', 'Grains') ON CONFLICT DO NOTHING`,
      [targetOrgId],
    );
    await c.query(
      `INSERT INTO sales.products (org_id, product_id, category_id, name, current_price)
       VALUES ($1, 'PROD-01', 'grains', 'Basmati Rice 25kg', 42.00),
              ($1, 'PROD-02', 'grains', 'Wheat Flour 10kg', 15.50)
       ON CONFLICT DO NOTHING`,
      [targetOrgId],
    );
    await c.query(
      `INSERT INTO sales.customers (org_id, customer_id, name, email, city)
       VALUES ($1, 'CUST-01', 'Al-Noor Mart', 'alnoor@example.com', 'Karachi')
       ON CONFLICT DO NOTHING`,
      [targetOrgId],
    );
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await c.end().catch(() => {});
  }
}

async function cleanupSalesOrg(targetOrgId: string): Promise<void> {
  const c = new Client({ connectionString: getTestOwnerUrl(), connectionTimeoutMillis: 15_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
    await c.query(`DELETE FROM sales.order_items WHERE org_id = $1`, [targetOrgId]);
    await c.query(`DELETE FROM sales.orders WHERE org_id = $1`, [targetOrgId]);
    await c.query(`DELETE FROM sales.customers WHERE org_id = $1`, [targetOrgId]);
    await c.query(`DELETE FROM sales.products WHERE org_id = $1`, [targetOrgId]);
    await c.query(`DELETE FROM sales.categories WHERE org_id = $1`, [targetOrgId]);
    await c.query("COMMIT");
  } catch {
    await c.query("ROLLBACK").catch(() => {});
  } finally {
    await c.end().catch(() => {});
  }
}

async function callTool(
  token: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{
  status: number;
  isError: boolean;
  text: string;
  structuredContent: Record<string, unknown> | undefined;
}> {
  const res = await fetchWithFixtureConfirmation(new URL("/mcp", BASE_URL).toString(), {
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
      id: Math.floor(Math.random() * 100000),
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
          [CLIENT_INFO_META_KEY]: { name: "vitest-do-client", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
    if (dataLine) json = JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
  }
  const result = (json.result ?? {}) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
  };
  return {
    status: res.status,
    isError: Boolean(result.isError),
    text: result.content?.[0]?.text ?? "",
    structuredContent: result.structuredContent,
  };
}

beforeAll(async () => {
  await ensureVitestD1Schema();

  const a = await provisionOAuthAccessToken({
    name: "DO Test Org A",
    scope: "openid profile email sales:read sales:write members:read offline_access",
  });
  tokenA = a.accessToken;
  orgA = a.orgId;
  await seedMinimalSalesOrg(orgA);

  const b = await provisionOAuthAccessToken({
    name: "DO Test Org B",
    scope: "openid profile email sales:read sales:write members:read offline_access",
  });
  tokenB = b.accessToken;
  orgB = b.orgId;
  await seedMinimalSalesOrg(orgB);

  const rl = await provisionOAuthAccessToken({
    name: "DO Rate Limit Org",
    scope: "openid profile email sales:read sales:write members:read offline_access",
  });
  rateLimitToken = rl.accessToken;
  rateLimitOrg = rl.orgId;
  await seedMinimalSalesOrg(rateLimitOrg);
});

afterAll(async () => {
  if (orgA) await cleanupSalesOrg(orgA);
  if (orgB) await cleanupSalesOrg(orgB);
  if (rateLimitOrg) await cleanupSalesOrg(rateLimitOrg);
});

describe("Step 11: UserState Durable Object", () => {
  it("isolates UserState objects when the same userId belongs to different companies", async () => {
    const sharedUserId = "user-shared-123";
    expect(tenantObjectName({ orgId: "org-1", userId: sharedUserId }, "user")).toBe(
      "org:org-1:user:user-shared-123",
    );
    expect(tenantObjectName({ orgId: "org-2", userId: sharedUserId }, "user")).toBe(
      "org:org-2:user:user-shared-123",
    );

    const stub1 = getUserStateStub(env, { orgId: "org-1", userId: sharedUserId });
    const stub2 = getUserStateStub(env, { orgId: "org-2", userId: sharedUserId });

    await stub1.addToDraft({
      customer_id: "CUST-01",
      order_date: "2026-12-08",
      items: [{ product_id: "PROD-01", quantity: 3 }],
    });

    const draft1 = await stub1.getDraft();
    const draft2 = await stub2.getDraft();

    expect(draft1).not.toBeNull();
    expect(draft1?.items).toEqual([{ product_id: "PROD-01", quantity: 3 }]);
    expect(draft2).toBeNull();
  });

  it("persists and merges draft order items across multiple calls and clears cleanly", async () => {
    const empty = await callTool(tokenA, "view_draft");
    expect(empty.isError).toBe(false);
    expect(empty.structuredContent?.has_draft).toBe(false);

    const add1 = await callTool(tokenA, "add_to_draft", {
      customer_id: "CUST-01",
      order_date: "2026-12-08",
      items: [{ product_id: "PROD-01", quantity: 2 }],
    });
    expect(add1.isError).toBe(false);
    expect(add1.structuredContent?.has_draft).toBe(true);
    const firstDraftId = add1.structuredContent?.draft_id;

    // Second call adds another product and increments PROD-01
    const add2 = await callTool(tokenA, "add_to_draft", {
      items: [
        { product_id: "PROD-01", quantity: 3 },
        { product_id: "PROD-02", quantity: 1 },
      ],
    });
    expect(add2.isError).toBe(false);
    expect(add2.structuredContent?.draft_id).toBe(firstDraftId);
    expect(add2.structuredContent?.items).toEqual([
      { product_id: "PROD-01", quantity: 5 },
      { product_id: "PROD-02", quantity: 1 },
    ]);

    // Company B does not see Company A's draft
    const viewB = await callTool(tokenB, "view_draft");
    expect(viewB.structuredContent?.has_draft).toBe(false);

    const cleared = await callTool(tokenA, "clear_draft");
    expect(cleared.isError).toBe(false);
    expect(cleared.structuredContent?.cleared).toBe(true);

    const afterClear = await callTool(tokenA, "view_draft");
    expect(afterClear.structuredContent?.has_draft).toBe(false);
  });

  it("submits a draft to Neon and handles idempotent retries without duplicating orders", async () => {
    const add = await callTool(tokenA, "add_to_draft", {
      customer_id: "CUST-01",
      order_date: "2026-12-08",
      items: [{ product_id: "PROD-01", quantity: 2 }],
    });
    expect(add.isError).toBe(false);
    const orderId = String(add.structuredContent?.order_id);

    // Simulate a partial failure on a previous submit attempt: Neon already has the order,
    // but the draft was not yet cleared in UserState.
    const c = new Client({ connectionString: getTestOwnerUrl(), connectionTimeoutMillis: 15_000 });
    c.on("error", () => {});
    await c.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
      await c.query(
        "INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, 'CUST-01', '2026-12-08')",
        [orgA, orderId],
      );
      await c.query(
        "INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, 'PROD-01', 2, 42.00)",
        [orgA, orderId],
      );
      await c.query("COMMIT");
    } finally {
      await c.end().catch(() => {});
    }

    // Retry submit_draft: must return the existing order without duplicating and clear the draft
    const retrySubmit = await callTool(tokenA, "submit_draft");
    expect(retrySubmit.isError).toBe(false);
    expect(retrySubmit.structuredContent?.order_id).toBe(orderId);
    expect(retrySubmit.structuredContent?.already_submitted).toBe(true);
    expect(retrySubmit.structuredContent?.total).toBe("84.00");

    // Draft is now cleared
    const afterSubmit = await callTool(tokenA, "view_draft");
    expect(afterSubmit.structuredContent?.has_draft).toBe(false);

    // Verify only 1 row exists in Neon for that order_id
    const c2 = new Client({ connectionString: getTestOwnerUrl(), connectionTimeoutMillis: 15_000 });
    c2.on("error", () => {});
    await c2.connect();
    try {
      await c2.query("BEGIN");
      await c2.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
      const countRes = await c2.query<{ cnt: string }>(
        "SELECT COUNT(*)::text AS cnt FROM sales.orders WHERE org_id = $1 AND order_id = $2",
        [orgA, orderId],
      );
      await c2.query("COMMIT");
      expect(Number(countRes.rows[0]?.cnt)).toBe(1);
    } finally {
      await c2.end().catch(() => {});
    }
  });

  it("enforces exactly 20 write-tool calls per user per minute under concurrent load", async () => {
    const calls = Array.from({ length: 25 }, (_, i) =>
      callTool(rateLimitToken, "add_to_draft", {
        customer_id: "CUST-01",
        order_date: "2026-12-08",
        items: [{ product_id: i % 2 === 0 ? "PROD-01" : "PROD-02", quantity: 1 }],
      }),
    );

    const results = await Promise.all(calls);
    const successes = results.filter((r) => !r.isError);
    const rateLimited = results.filter((r) => r.isError && r.text.includes("Rate limit exceeded"));

    expect(successes.length).toBe(20);
    expect(rateLimited.length).toBe(5);
    expect(rateLimited[0]?.text).toMatch(/Try again in \d+ second\(s\)/);
    expect(rateLimited[0]?.text).toContain("Retrying sooner will not succeed.");

    // Read-only view_draft is not rate-limited
    const readRes = await callTool(rateLimitToken, "view_draft");
    expect(readRes.isError).toBe(false);
    expect(readRes.structuredContent?.has_draft).toBe(true);
  });

  it("clears stale drafts when the 24-hour alarm fires", async () => {
    const stub = getUserStateStub(env, { orgId: "org-alarm", userId: "user-alarm" });
    await stub.addToDraft({
      customer_id: "CUST-01",
      order_date: "2026-12-08",
      items: [{ product_id: "PROD-01", quantity: 1 }],
    });
    expect(await stub.getDraft()).not.toBeNull();

    const ran = await runDurableObjectAlarm(stub);
    expect(ran).toBe(true);
    expect(await stub.getDraft()).toBeNull();
  });

  it("fails closed when HYPERDRIVE_ENTERPRISE is missing for an enterprise tenant", () => {
    expect(() =>
      selectHyperdriveForTenant(
        { HYPERDRIVE: env.HYPERDRIVE },
        { tier: "enterprise", databaseBindingName: "HYPERDRIVE_ENTERPRISE" },
      ),
    ).toThrow("Enterprise Hyperdrive binding (HYPERDRIVE_ENTERPRISE) is not configured.");
  });
});
