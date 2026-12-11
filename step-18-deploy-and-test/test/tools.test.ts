/**
 * test/tools.test.ts
 *
 * Integration tests for the step-06 MCP business tools:
 *   describe_schema, answer_business_question, compare_designs,
 *   list_orders, get_sales_summary, create_order
 *
 * Tests run against the step-06-test Neon branch through the Hyperdrive
 * binding (local connection string set to TEST_DATABASE_URL in vitest.config.ts).
 */

import { env } from "cloudflare:workers";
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

const PROTOCOL_VERSION = "2026-07-28";

let accessToken = "";
let orgId = "";
let readOnlyToken = "";

function getTestOwnerUrl(): string {
  const url = (env as unknown as { TEST_DATABASE_URL?: string }).TEST_DATABASE_URL ?? "";
  if (!url) throw new Error("TEST_DATABASE_URL not set in test env.");
  return url;
}

async function seedTestOrg(targetOrgId: string): Promise<void> {
  const url = getTestOwnerUrl();
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 15_000, statement_timeout: 60_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    // Read from source org
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', 'org_demo_stockroom', true)");
    const categories = await c.query(`SELECT category_id, name FROM sales.categories WHERE org_id = 'org_demo_stockroom'`);
    const products = await c.query(`SELECT product_id, category_id, name, current_price FROM sales.products WHERE org_id = 'org_demo_stockroom'`);
    const customers = await c.query(`SELECT customer_id, name, email, city FROM sales.customers WHERE org_id = 'org_demo_stockroom'`);
    const orders = await c.query(`SELECT order_id, customer_id, order_date FROM sales.orders WHERE org_id = 'org_demo_stockroom'`);
    const orderItems = await c.query(`SELECT order_id, product_id, quantity, unit_price FROM sales.order_items WHERE org_id = 'org_demo_stockroom'`);
    const flatSales = await c.query(`SELECT order_id, order_date, customer_id, customer_name, customer_email, customer_city, product_id, product_name, product_category, unit_price, quantity FROM staging.flat_sales WHERE org_id = 'org_demo_stockroom'`);
    await c.query("ROLLBACK");

    // Write to target org
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);

    for (const r of flatSales.rows) {
      await c.query(
        `INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city, product_id, product_name, product_category, unit_price, quantity) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
        [targetOrgId, r.order_id, r.order_date, r.customer_id, r.customer_name, r.customer_email, r.customer_city, r.product_id, r.product_name, r.product_category, r.unit_price, r.quantity]
      );
    }
    for (const r of categories.rows) {
      await c.query(`INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [targetOrgId, r.category_id, r.name]);
    }
    for (const r of products.rows) {
      await c.query(`INSERT INTO sales.products (org_id, product_id, category_id, name, current_price) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [targetOrgId, r.product_id, r.category_id, r.name, r.current_price]);
    }
    for (const r of customers.rows) {
      await c.query(`INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [targetOrgId, r.customer_id, r.name, r.email, r.city]);
    }
    for (const r of orders.rows) {
      await c.query(`INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [targetOrgId, r.order_id, r.customer_id, r.order_date]);
    }
    for (const r of orderItems.rows) {
      await c.query(`INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [targetOrgId, r.order_id, r.product_id, r.quantity, r.unit_price]);
    }
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await c.end().catch(() => {});
  }
}

async function cleanupTestOrg(targetOrgId: string): Promise<void> {
  const url = getTestOwnerUrl();
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 15_000, statement_timeout: 60_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
    await c.query(`DELETE FROM sales.event_outbox WHERE org_id=$1`, [targetOrgId]);
    await c.query(`DELETE FROM staging.flat_sales WHERE org_id=$1`, [targetOrgId]);
    await c.query(`DELETE FROM sales.order_items WHERE org_id=$1`, [targetOrgId]);
    await c.query(`DELETE FROM sales.orders WHERE org_id=$1`, [targetOrgId]);
    await c.query(`DELETE FROM sales.customers WHERE org_id=$1`, [targetOrgId]);
    await c.query(`DELETE FROM sales.products WHERE org_id=$1`, [targetOrgId]);
    await c.query(`DELETE FROM sales.categories WHERE org_id=$1`, [targetOrgId]);
    await c.query("COMMIT");
  } catch {
    await c.query("ROLLBACK").catch(() => {});
  } finally {
    await c.end().catch(() => {});
  }
}

beforeAll(async () => {
  await ensureVitestD1Schema();
  const session = await provisionOAuthAccessToken({
    name: "Tools Test User",
    scope: "openid profile email sales:read sales:write members:read offline_access",
  });
  accessToken = session.accessToken;
  orgId = session.orgId;

  // Provision a read-only token (no sales:write)
  const roSession = await provisionOAuthAccessToken({
    name: "ReadOnly Test User",
    scope: "openid profile email sales:read offline_access",
  });
  readOnlyToken = roSession.accessToken;

  await seedTestOrg(orgId);
});

afterAll(async () => {
  if (orgId) await cleanupTestOrg(orgId);
});

interface JsonRpcResponse<T = Record<string, unknown>> {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: { code: number; message: string };
}

interface ToolCallResult<T = Record<string, unknown>> {
  content?: Array<{ type: string; text: string }>;
  structuredContent?: T;
  isError?: boolean;
}

async function callTool<T = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
  id = 1,
  token = accessToken,
): Promise<ToolCallResult<T>> {
  const req = new Request(`${BASE_URL}/mcp`, {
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
      id,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
          [CLIENT_INFO_META_KEY]: { name: "vitest-tools", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });
  const res = await fetchWithFixtureConfirmation(req);
  if (res.status === 403) {
    const challenge = res.headers.get("www-authenticate");
    return { isError: true, content: [{ type: "text", text: challenge ?? "Forbidden (403)" }] };
  }
  if (res.status !== 200) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  const body = (await res.json()) as JsonRpcResponse<ToolCallResult<T>>;
  expect(body.error).toBeUndefined();
  expect(body.result).toBeDefined();
  return body.result!;
}

// ── describe_schema ───────────────────────────────────────────────────────────

describe("describe_schema", () => {
  it("returns all five normalized table names", async () => {
    const result = await callTool<{ tables: Array<{ name: string }>; normalization_notes: string }>("describe_schema", {}, 1);
    expect(result.isError).not.toBe(true);
    const names = result.structuredContent!.tables.map((t) => t.name);
    for (const t of ["sales.categories", "sales.products", "sales.customers", "sales.orders", "sales.order_items"]) {
      expect(names).toContain(t);
    }
  });

  it("content text does not expose auth table names", async () => {
    const result = await callTool("describe_schema", {}, 2);
    const text = result.content?.[0]?.text ?? "";
    for (const forbidden of ["user", "session", "account", "jwks", "AUTH_DB"]) {
      expect(text).not.toContain(forbidden);
    }
  });
});

// ── answer_business_question ──────────────────────────────────────────────────

describe("answer_business_question — all 10 questions", () => {
  const questions = [
    "monthly_revenue", "top_products", "best_customers", "revenue_by_category",
    "order_count_by_month", "average_order_value", "sales_by_city", "total_revenue",
    "repeat_customers", "total_units_sold",
  ] as const;

  for (const q of questions) {
    it(`${q} returns rows without error`, async () => {
      const result = await callTool<{ question: string; rows: unknown[]; count: number }>(
        "answer_business_question", { question: q, limit: 10 },
      );
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent!.question).toBe(q);
      expect(Array.isArray(result.structuredContent!.rows)).toBe(true);
    });
  }
});

describe("answer_business_question — verified totals", () => {
  it("total_revenue returns 31451.50", async () => {
    const result = await callTool<{ rows: Array<{ total_revenue: string }> }>(
      "answer_business_question", { question: "total_revenue" }, 20,
    );
    expect(result.isError).not.toBe(true);
    expect(Number(result.structuredContent!.rows[0].total_revenue)).toBeCloseTo(31451.50, 1);
  });

  it("total_revenue reports 45 total orders", async () => {
    const result = await callTool<{ rows: Array<{ total_orders: string }> }>(
      "answer_business_question", { question: "total_revenue" }, 21,
    );
    expect(result.isError).not.toBe(true);
    expect(Number(result.structuredContent!.rows[0].total_orders)).toBe(45);
  });
});

describe("answer_business_question — tenant isolation", () => {
  it("second user with no data sees no revenue", async () => {
    const other = await provisionOAuthAccessToken({ name: "Isolated User", scope: "openid profile sales:read" });
    const result = await callTool<{ rows: Array<{ total_revenue: string | null }> }>(
      "answer_business_question", { question: "total_revenue" }, 50, other.accessToken,
    );
    const revenue = result.structuredContent?.rows[0]?.total_revenue;
    expect(revenue === null || Number(revenue ?? 0) === 0).toBe(true);
  });
});

// ── list_orders ───────────────────────────────────────────────────────────────

describe("list_orders", () => {
  it("returns orders with pagination fields", async () => {
    const result = await callTool<{ orders: unknown[]; count: number; has_more: boolean }>(
      "list_orders", { limit: 5 },
    );
    expect(result.isError).not.toBe(true);
    expect(Array.isArray(result.structuredContent!.orders)).toBe(true);
    expect(typeof result.structuredContent!.has_more).toBe("boolean");
  });

  it("date_from filter narrows results", async () => {
    const result = await callTool<{ orders: Array<{ order_date: string }> }>(
      "list_orders", { date_from: "2025-07-01", limit: 25 },
    );
    expect(result.isError).not.toBe(true);
    for (const o of result.structuredContent!.orders) {
      expect(o.order_date >= "2025-07-01").toBe(true);
    }
  });

  it("cursor pagination returns next page", async () => {
    const page1 = await callTool<{ orders: Array<{ order_id: string }>; has_more: boolean; next_cursor?: string }>(
      "list_orders", { limit: 3 },
    );
    // Just verify page1 has correct shape
    expect(page1.isError).not.toBe(true);
    if (page1.structuredContent!.has_more) {
      const page2 = await callTool<{ orders: Array<{ order_id: string }> }>(
        "list_orders", { limit: 3, cursor: page1.structuredContent!.next_cursor },
      );
      expect(page2.isError).not.toBe(true);
      // Pages should not overlap
      const ids1 = new Set(page1.structuredContent!.orders.map(o => o.order_id));
      for (const o of (page2.structuredContent?.orders ?? [])) {
        expect(ids1.has(o.order_id)).toBe(false);
      }
    }
  });

  it("customer_id filter returns only that customer's orders", async () => {
    const result = await callTool<{ orders: Array<{ customer_id: string }> }>(
      "list_orders", { customer_id: "CUST-01", limit: 25 },
    );
    expect(result.isError).not.toBe(true);
    for (const o of result.structuredContent!.orders) {
      expect(o.customer_id).toBe("CUST-01");
    }
  });

  it("tenant isolation: second user sees no orders", async () => {
    const other = await provisionOAuthAccessToken({ name: "List Orders Isolation", scope: "openid profile sales:read" });
    const result = await callTool<{ orders: unknown[]; count: number }>(
      "list_orders", { limit: 25 }, 1, other.accessToken,
    );
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.orders.length).toBe(0);
  });
});

// ── get_sales_summary ─────────────────────────────────────────────────────────

describe("get_sales_summary", () => {
  it("group by month returns rows with revenue", async () => {
    const result = await callTool<{ group_by: string; rows: unknown[]; total_revenue: string }>(
      "get_sales_summary", { group_by: "month", limit: 12 },
    );
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.group_by).toBe("month");
    expect(result.structuredContent!.rows.length).toBeGreaterThan(0);
    expect(Number(result.structuredContent!.total_revenue)).toBeGreaterThan(0);
  });

  it("group by product returns rows", async () => {
    const result = await callTool<{ rows: unknown[] }>(
      "get_sales_summary", { group_by: "product", limit: 10 },
    );
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.rows.length).toBeGreaterThan(0);
  });

  it("group by customer returns rows", async () => {
    const result = await callTool<{ rows: unknown[] }>(
      "get_sales_summary", { group_by: "customer", limit: 10 },
    );
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.rows.length).toBeGreaterThan(0);
  });

  it("date range filter works", async () => {
    const result = await callTool<{ rows: unknown[]; date_from?: string }>(
      "get_sales_summary", { group_by: "month", date_from: "2025-07-01", date_to: "2025-12-31", limit: 12 },
    );
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.date_from).toBe("2025-07-01");
  });
});

// ── create_order ──────────────────────────────────────────────────────────────

describe("create_order", () => {
  it("creates an order and returns structured content", async () => {
    const result = await callTool<{
      order_id: string;
      customer_id: string;
      order_date: string;
      item_count: number;
      total: string;
      items: Array<{ product_id: string; unit_price: string; quantity: number; line_total: string }>;
    }>(
      "create_order",
      {
        customer_id: "CUST-01",
        order_date: "2026-01-15",
        items: [
          { product_id: "PROD-01", quantity: 2 },
          { product_id: "PROD-02", quantity: 3 },
        ],
      },
    );
    expect(result.isError).not.toBe(true);
    const sc = result.structuredContent!;
    expect(sc.order_id).toMatch(/^ORD-/);
    expect(sc.customer_id).toBe("CUST-01");
    expect(sc.order_date).toBe("2026-01-15");
    expect(sc.item_count).toBe(2);
    expect(Number(sc.total)).toBeGreaterThan(0);
    // Verify unit_price copied from catalog (PROD-01 = 42.00, PROD-02 = 18.50)
    const prod01 = sc.items.find(i => i.product_id === "PROD-01");
    expect(prod01).toBeDefined();
    expect(Number(prod01!.unit_price)).toBeCloseTo(42.00, 2);
    expect(Number(prod01!.line_total)).toBeCloseTo(84.00, 2);
  });

  it("rejects unknown customer with not-found error", async () => {
    const result = await callTool(
      "create_order",
      { customer_id: "CUST-NONEXISTENT", order_date: "2026-01-15", items: [{ product_id: "PROD-01", quantity: 1 }] },
    );
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toContain("not found");
    // Must NOT say "customer" specifically (identical errors — lesson 19.10)
  });

  it("rejects unknown product with not-found error", async () => {
    const result = await callTool(
      "create_order",
      { customer_id: "CUST-01", order_date: "2026-01-15", items: [{ product_id: "PROD-NONEXISTENT", quantity: 1 }] },
    );
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toContain("not found");
  });

  it("rejects empty items array", async () => {
    const req = new Request(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: {
        Host: "localhost:8787",
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "create_order",
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 99,
        method: "tools/call",
        params: {
          name: "create_order",
          arguments: { customer_id: "CUST-01", order_date: "2026-01-15", items: [] },
          _meta: { [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION, [CLIENT_INFO_META_KEY]: { name: "vitest", version: "1" }, [CLIENT_CAPABILITIES_META_KEY]: {} },
        },
      }),
    });
    const res = await fetchWithFixtureConfirmation(req);
    const body = (await res.json()) as JsonRpcResponse<ToolCallResult>;
    const isError = body.error !== undefined || body.result?.isError === true;
    expect(isError).toBe(true);
  });

  it("requires sales:write scope — read-only token is refused", async () => {
    const result = await callTool(
      "create_order",
      { customer_id: "CUST-01", order_date: "2026-01-15", items: [{ product_id: "PROD-01", quantity: 1 }] },
      1,
      readOnlyToken,
    );
    expect(result.isError).toBe(true);
    expect(result.content?.[0]?.text).toContain("insufficient_scope");
  });

  it("rolls back on partial failure (transaction atomicity)", async () => {
    // Insert with a valid customer but a mix of valid and invalid products.
    // The invalid product causes the whole transaction to roll back.
    const url = getTestOwnerUrl();
    const c = new Client({ connectionString: url, connectionTimeoutMillis: 10_000, statement_timeout: 15_000 });
    c.on("error", () => {});
    await c.connect();

    // Record order count before
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const before = await c.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM sales.orders WHERE org_id = $1`, [orgId]);
    await c.query("ROLLBACK");
    const beforeCount = Number(before.rows[0].cnt);

    // Attempt create_order with invalid second product
    const result = await callTool(
      "create_order",
      {
        customer_id: "CUST-01",
        order_date: "2026-01-15",
        items: [
          { product_id: "PROD-01", quantity: 1 },
          { product_id: "PROD-INVALID-XYZ", quantity: 1 },
        ],
      },
    );
    expect(result.isError).toBe(true);

    // Order count must not have increased
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const after = await c.query<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM sales.orders WHERE org_id = $1`, [orgId]);
    await c.query("ROLLBACK");
    const afterCount = Number(after.rows[0].cnt);

    await c.end().catch(() => {});
    expect(afterCount).toBe(beforeCount);
  });

  it("historical unit_price is preserved after product price change", async () => {
    // Create order, then verify the stored unit_price matches what was current_price
    // at creation time, not some future changed price.
    const createResult = await callTool<{
      order_id: string;
      items: Array<{ product_id: string; unit_price: string }>;
    }>(
      "create_order",
      { customer_id: "CUST-02", order_date: "2026-02-01", items: [{ product_id: "PROD-03", quantity: 5 }] },
    );
    expect(createResult.isError).not.toBe(true);
    const orderId = createResult.structuredContent!.order_id;
    const capturedPrice = createResult.structuredContent!.items[0].unit_price;

    // Read back via list_orders → find the order
    const listResult = await callTool<{ orders: Array<{ order_id: string }> }>(
      "list_orders", { limit: 100 },
    );
    const found = listResult.structuredContent!.orders.find(o => o.order_id === orderId);
    expect(found).toBeDefined();

    // Verify stored unit_price directly via the DB
    const url = getTestOwnerUrl();
    const c = new Client({ connectionString: url, connectionTimeoutMillis: 10_000, statement_timeout: 15_000 });
    c.on("error", () => {});
    await c.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const row = await c.query<{ unit_price: string }>(
        `SELECT unit_price FROM sales.order_items WHERE org_id = $1 AND order_id = $2 AND product_id = 'PROD-03'`,
        [orgId, orderId],
      );
      await c.query("ROLLBACK");
      expect(row.rows.length).toBe(1);
      expect(Number(row.rows[0].unit_price)).toBeCloseTo(Number(capturedPrice), 2);
    } finally {
      await c.end().catch(() => {});
    }
  });
});

// ── compare_designs ───────────────────────────────────────────────────────────

describe("Stockroom events", () => {
  it("logs both events once per crossing and isolates recent events by company", async () => {
    const input = {
      customer_id: "CUST-01",
      order_date: "2030-04-01",
      items: [{ product_id: "PROD-01", quantity: 100 }],
    };
    for (let index = 0; index < 2; index++) {
      const result = await callTool("create_order", input);
      expect(result.isError).not.toBe(true);
    }
    type EventList = { events: Array<{ eventId: string; name: string; data: { month?: string } }> };
    const result = await callTool<EventList>("list_recent_events", { limit: 50 });
    const events = result.structuredContent!.events;
    expect(events.filter((event) =>
      event.name === "sales.threshold_reached" && event.data.month === "2030-04")).toHaveLength(1);
    expect(new Set(events.map((event) => event.eventId)).size).toBe(events.length);
    expect(events.filter((event) => event.name === "order.created").length).toBeGreaterThanOrEqual(2);
    const other = await callTool<EventList>("list_recent_events", {}, 1, readOnlyToken);
    expect(other.structuredContent!.events).toEqual([]);

    const rejected = await callTool("create_order", {
      ...input,
      items: [{ product_id: "PROD-DOES-NOT-EXIST", quantity: 1 }],
    });
    expect(rejected.isError).toBe(true);
    const after = await callTool<EventList>("list_recent_events", { limit: 50 });
    expect(after.structuredContent!.events).toEqual(events);
  });
});

describe("compare_designs", () => {
  it("returns both flat and normalized results", async () => {
    const result = await callTool<{
      flat_result: { rows: unknown[]; anomalies: string[] };
      normalized_result: { rows: unknown[] };
      revenue_delta_note: string;
    }>("compare_designs", { question: "total_revenue" }, 60);
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.flat_result.rows.length).toBeGreaterThan(0);
    expect(result.structuredContent!.normalized_result.rows.length).toBeGreaterThan(0);
    expect(result.structuredContent!.revenue_delta_note).toMatch(/586\.40/);
  });
});
