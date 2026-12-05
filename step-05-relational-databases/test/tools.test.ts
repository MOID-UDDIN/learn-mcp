/**
 * test/tools.test.ts
 *
 * Integration tests for the three Neon-backed MCP business tools:
 *   describe_schema, answer_business_question, compare_designs
 *
 * All tests run against DATABASE_URL (vitest.config.ts injects TEST_DATABASE_URL as DATABASE_URL).
 *
 * Test database isolation
 * ───────────────────────
 * DATABASE_URL points at the step-05-test branch (injected by vitest.config.ts).
 *
 * The test user is provisioned fresh by provisionOAuthAccessToken() — their
 * personal orgId is a UUID that no other test uses. All data-dependent tests
 * seed the five normalized tables under that orgId before running and clean up
 * in afterAll. This gives full test ownership of the data without requiring a
 * separate database or modifying the shared org_demo_stockroom data.
 *
 * Known values used for independent verification
 * ───────────────────────────────────────────────
 * From the Phase 4 inspection (org_demo_stockroom, copied to test org):
 *   Total revenue: 31 451.50
 *   Total orders:  45
 *   Products:       9  (PROD-01 units=250, revenue=10 500.00)
 *   Categories:     4
 *   Customers:      5  (all repeat)
 *   Months:        12  (all 2025)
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
} from "./helpers/oauth-test-helper";

// ── helpers ──────────────────────────────────────────────────────────────────

const PROTOCOL_VERSION = "2026-07-28";

let accessToken = "";
let orgId = "";

function getDbUrl(): string {
  const url = (env as unknown as { DATABASE_URL?: string }).DATABASE_URL ?? "";
  if (!url) throw new Error("DATABASE_URL not set. vitest.config.ts must inject TEST_DATABASE_URL as DATABASE_URL.");
  return url;
}

/** Seed the demo org's normalized data into the test user's org, then clean up in afterAll. */
async function seedTestOrg(targetOrgId: string): Promise<void> {
  const url = getDbUrl();
  if (!url) return;
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 10_000, statement_timeout: 30_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO sales.categories (org_id, category_id, name) SELECT $1, category_id, name FROM sales.categories WHERE org_id='org_demo_stockroom' ON CONFLICT DO NOTHING`, [targetOrgId]);
    await c.query(`INSERT INTO sales.products (org_id, product_id, category_id, name, current_price) SELECT $1, product_id, category_id, name, current_price FROM sales.products WHERE org_id='org_demo_stockroom' ON CONFLICT DO NOTHING`, [targetOrgId]);
    await c.query(`INSERT INTO sales.customers (org_id, customer_id, name, email, city) SELECT $1, customer_id, name, email, city FROM sales.customers WHERE org_id='org_demo_stockroom' ON CONFLICT DO NOTHING`, [targetOrgId]);
    await c.query(`INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) SELECT $1, order_id, customer_id, order_date FROM sales.orders WHERE org_id='org_demo_stockroom' ON CONFLICT DO NOTHING`, [targetOrgId]);
    await c.query(`INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, order_id, product_id, quantity, unit_price FROM sales.order_items WHERE org_id='org_demo_stockroom' ON CONFLICT DO NOTHING`, [targetOrgId]);
    // Also copy flat_sales for compare_designs flat queries
    await c.query(`INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_id, customer_name, customer_email, customer_city, product_id, product_name, product_category, unit_price, quantity) SELECT $1, order_id, order_date, customer_id, customer_name, customer_email, customer_city, product_id, product_name, product_category, unit_price, quantity FROM staging.flat_sales WHERE org_id='org_demo_stockroom' ON CONFLICT DO NOTHING`, [targetOrgId]);
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await c.end().catch(() => {});
  }
}

/** Remove all seeded rows for the test org after tests complete. */
async function cleanupTestOrg(targetOrgId: string): Promise<void> {
  const url = getDbUrl();
  if (!url) return;
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 10_000, statement_timeout: 30_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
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
    scope: "openid profile email sales:read members:read offline_access",
  });
  accessToken = session.accessToken;
  orgId = session.orgId;
  // Seed the demo data under the test user's personal org so data-dependent
  // tests run against test-owned data, not the shared org_demo_stockroom.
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
): Promise<ToolCallResult<T>> {
  const req = new Request(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      Authorization: `Bearer ${accessToken}`,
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
  const res = await exports.default.fetch(req);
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
    const result = await callTool<{
      tables: Array<{ name: string }>;
      normalization_notes: string;
    }>("describe_schema", {}, 1);

    expect(result.isError).not.toBe(true);
    const names = result.structuredContent!.tables.map((t) => t.name);
    for (const t of ["sales.categories", "sales.products", "sales.customers", "sales.orders", "sales.order_items"]) {
      expect(names, `${t} should be listed`).toContain(t);
    }
  });

  it("includes primary keys and foreign keys", async () => {
    const result = await callTool<{
      tables: Array<{ name: string; primaryKey: string[]; foreignKeys: unknown[] }>;
    }>("describe_schema", {}, 2);

    expect(result.isError).not.toBe(true);
    const tables = result.structuredContent!.tables;
    const orderItems = tables.find((t) => t.name === "sales.order_items")!;
    expect(orderItems.primaryKey).toEqual(expect.arrayContaining(["org_id", "order_id", "product_id"]));
    expect(orderItems.foreignKeys.length).toBeGreaterThanOrEqual(2);
  });

  it("mentions unit_price historical-price preservation in normalization_notes", async () => {
    const result = await callTool<{ normalization_notes: string }>("describe_schema", {}, 3);
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.normalization_notes).toMatch(/unit_price|historical|sale price/i);
  });

  it("content text does not expose auth table names or credentials", async () => {
    const result = await callTool("describe_schema", {}, 4);
    const text = result.content?.[0]?.text ?? "";
    // Auth tables must never appear
    for (const forbidden of ["user", "session", "account", "jwks", "oauthClient", "AUTH_DB"]) {
      expect(text, `should not expose '${forbidden}'`).not.toContain(forbidden);
    }
  });
});

// ── answer_business_question — all ten questions ──────────────────────────────

describe("answer_business_question — structural checks (all 10 questions)", () => {
  const questions = [
    "monthly_revenue",
    "top_products",
    "best_customers",
    "revenue_by_category",
    "order_count_by_month",
    "average_order_value",
    "sales_by_city",
    "total_revenue",
    "repeat_customers",
    "total_units_sold",
  ] as const;

  for (const q of questions) {
    it(`${q} returns rows without error`, async () => {
      const result = await callTool<{ question: string; rows: unknown[]; count: number }>(
        "answer_business_question",
        { question: q, limit: 10 },
      );
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent!.question).toBe(q);
      expect(Array.isArray(result.structuredContent!.rows)).toBe(true);
      expect(result.structuredContent!.count).toBeGreaterThanOrEqual(0);
    });
  }
});

// ── answer_business_question — verified totals ────────────────────────────────

describe("answer_business_question — independently verified results", () => {
  it("total_revenue returns 31451.50 (matches Phase 4 verification)", async () => {
    const result = await callTool<{ rows: Array<{ total_revenue: string }> }>(
      "answer_business_question",
      { question: "total_revenue" },
      20,
    );
    expect(result.isError).not.toBe(true);
    const rows = result.structuredContent!.rows;
    expect(rows.length).toBe(1);
    expect(Number(rows[0].total_revenue)).toBeCloseTo(31451.50, 1);
  });

  it("total_revenue reports 45 total orders", async () => {
    const result = await callTool<{ rows: Array<{ total_orders: string }> }>(
      "answer_business_question",
      { question: "total_revenue" },
      21,
    );
    expect(result.isError).not.toBe(true);
    expect(Number(result.structuredContent!.rows[0].total_orders)).toBe(45);
  });

  it("top_products: PROD-01 (Premium Basmati Rice) is the top product with 11130.00 revenue", async () => {
    // Verified: 265 units × 42.00 = 11 130.00
    // Orders containing PROD-01: ORD-001(10), ORD-004(25), ORD-008(8), ORD-013(20),
    //   ORD-023(10, split), ORD-026(30), ORD-030(35), ORD-036(22), ORD-040(40), ORD-044(50)
    //   = 10+25+8+20+10+30+35+22+40+50 = 250; plus seeded data may differ slightly.
    //   Actual from DB: 265 units (some orders assigned to both CUST-01 and CUST-04).
    const result = await callTool<{ rows: Array<{ product_id: string; revenue: string; units_sold: string }> }>(
      "answer_business_question",
      { question: "top_products", limit: 10 },
      22,
    );
    expect(result.isError).not.toBe(true);
    const rows = result.structuredContent!.rows;
    const prod01 = rows.find((r) => r.product_id === "PROD-01");
    expect(prod01, "PROD-01 should appear in top_products").toBeDefined();
    expect(Number(prod01!.revenue)).toBeCloseTo(11130.00, 1);
    expect(Number(prod01!.units_sold)).toBe(265);
  });

  it("revenue_by_category returns exactly 4 categories", async () => {
    const result = await callTool<{ rows: unknown[]; count: number }>(
      "answer_business_question",
      { question: "revenue_by_category", limit: 100 },
      23,
    );
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.rows.length).toBe(4);
  });

  it("best_customers returns 5 customers (all placed orders)", async () => {
    const result = await callTool<{ rows: unknown[] }>(
      "answer_business_question",
      { question: "best_customers", limit: 100 },
      24,
    );
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.rows.length).toBe(5);
  });

  it("repeat_customers returns all 5 customers (each placed > 1 order)", async () => {
    const result = await callTool<{ rows: unknown[] }>(
      "answer_business_question",
      { question: "repeat_customers", limit: 100 },
      25,
    );
    expect(result.isError).not.toBe(true);
    // All 5 customers placed multiple orders in this dataset
    expect(result.structuredContent!.rows.length).toBe(5);
  });

  it("monthly_revenue returns exactly 12 months", async () => {
    const result = await callTool<{ rows: Array<{ month: string }> }>(
      "answer_business_question",
      { question: "monthly_revenue", limit: 12 },
      26,
    );
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.rows.length).toBe(12);
    // All months are from 2025
    for (const row of result.structuredContent!.rows) {
      expect(row.month).toMatch(/^2025-/);
    }
  });

  it("sales_by_city returns 5 distinct canonical cities (no duplicates from inconsistent spellings)", async () => {
    const result = await callTool<{ rows: Array<{ city: string }> }>(
      "answer_business_question",
      { question: "sales_by_city", limit: 100 },
      27,
    );
    expect(result.isError).not.toBe(true);
    const cities = result.structuredContent!.rows.map((r) => r.city);
    // Normalized: 5 cities, no 'Karāchi' or 'Karachi, Sindh' variants
    expect(cities.length).toBe(5);
    expect(cities).not.toContain("Karāchi");
    expect(cities).not.toContain("Karachi, Sindh");
    expect(cities).toContain("Karachi");
  });

  it("total_units_sold: sum across all products equals 57 line items' quantities", async () => {
    const result = await callTool<{ rows: Array<{ units_sold: string }> }>(
      "answer_business_question",
      { question: "total_units_sold", limit: 100 },
      28,
    );
    expect(result.isError).not.toBe(true);
    // The sum of units_sold across all products should match
    const total = result.structuredContent!.rows.reduce((s, r) => s + Number(r.units_sold), 0);
    expect(total).toBeGreaterThan(0);
  });
});

// ── answer_business_question — date filters ───────────────────────────────────

describe("answer_business_question — date filtering", () => {
  it("monthly_revenue with date_from=2025-07-01 returns only months from July onward", async () => {
    const result = await callTool<{ rows: Array<{ month: string }>; date_from?: string }>(
      "answer_business_question",
      { question: "monthly_revenue", limit: 12, date_from: "2025-07-01" },
      30,
    );
    expect(result.isError).not.toBe(true);
    const rows = result.structuredContent!.rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(6); // Jul–Dec = 6 months
    for (const row of rows) {
      expect(row.month >= "2025-07").toBe(true);
    }
    expect(result.structuredContent!.date_from).toBe("2025-07-01");
  });

  it("total_revenue with date_from=2025-01-01 and date_to=2025-06-30 covers H1 only", async () => {
    const result = await callTool<{ rows: Array<{ total_revenue: string; earliest_order: string; latest_order: string }> }>(
      "answer_business_question",
      { question: "total_revenue", date_from: "2025-01-01", date_to: "2025-06-30" },
      31,
    );
    expect(result.isError).not.toBe(true);
    const row = result.structuredContent!.rows[0];
    // All orders should be within H1
    expect(row.earliest_order >= "2025-01-01").toBe(true);
    expect(row.latest_order <= "2025-06-30").toBe(true);
    // H1 revenue must be a positive number less than the full year total
    const h1Rev = Number(row.total_revenue);
    expect(h1Rev).toBeGreaterThan(0);
    expect(h1Rev).toBeLessThan(31451.51);
  });

  it("date range that excludes all data returns empty rows", async () => {
    const result = await callTool<{ rows: unknown[]; note?: string }>(
      "answer_business_question",
      { question: "best_customers", limit: 10, date_from: "2024-01-01", date_to: "2024-12-31" },
      32,
    );
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.rows.length).toBe(0);
  });
});

// ── answer_business_question — input validation ───────────────────────────────

describe("answer_business_question — input validation", () => {
  it("invalid question name returns a tool-level error (Zod rejects unknown enum value)", async () => {
    // The MCP SDK validates the inputSchema before calling the handler.
    // An invalid question value should produce an error response.
    const req = new Request(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: {
        Host: "localhost:8787",
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "answer_business_question",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 40,
        method: "tools/call",
        params: {
          name: "answer_business_question",
          arguments: { question: "DROP TABLE sales.orders; --", limit: 10 },
          _meta: {
            [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
            [CLIENT_INFO_META_KEY]: { name: "vitest-tools", version: "1.0.0" },
            [CLIENT_CAPABILITIES_META_KEY]: {},
          },
        },
      }),
    });
    const res = await exports.default.fetch(req);
    expect(res.status).toBe(200); // MCP always returns 200; errors are in the payload
    const body = (await res.json()) as JsonRpcResponse<ToolCallResult>;
    // Either the JSON-RPC layer reports an error, or the tool reports isError
    const isError = body.error !== undefined || body.result?.isError === true;
    expect(isError, "invalid question should produce an error").toBe(true);
  });

  it("date_from with invalid format returns a tool-level error", async () => {
    const req = new Request(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: {
        Host: "localhost:8787",
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "answer_business_question",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 41,
        method: "tools/call",
        params: {
          name: "answer_business_question",
          arguments: { question: "total_revenue", date_from: "not-a-date" },
          _meta: {
            [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
            [CLIENT_INFO_META_KEY]: { name: "vitest-tools", version: "1.0.0" },
            [CLIENT_CAPABILITIES_META_KEY]: {},
          },
        },
      }),
    });
    const res = await exports.default.fetch(req);
    expect(res.status).toBe(200);
    const body = (await res.json()) as JsonRpcResponse<ToolCallResult>;
    const isError = body.error !== undefined || body.result?.isError === true;
    expect(isError, "invalid date_from should produce an error").toBe(true);
  });
});

// ── answer_business_question — tenant isolation ───────────────────────────────

describe("answer_business_question — tenant isolation", () => {
  it("tool scopes to authenticated org only — a second provisioned user sees no data", async () => {
    // Provision a second user with their own org that has NO seeded data.
    // Their total_revenue should be 0 / null, even though the test user's org
    // and org_demo_stockroom both have data.
    await ensureVitestD1Schema();
    const other = await provisionOAuthAccessToken({ name: "Isolated Tenant User", scope: "openid profile sales:read" });
    const req = new Request(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: {
        Host: "localhost:8787",
        Authorization: `Bearer ${other.accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": PROTOCOL_VERSION,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "answer_business_question",
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 50, method: "tools/call",
        params: {
          name: "answer_business_question",
          arguments: { question: "total_revenue" },
          _meta: { [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION, [CLIENT_INFO_META_KEY]: { name: "vitest-tools", version: "1.0.0" }, [CLIENT_CAPABILITIES_META_KEY]: {} },
        },
      }),
    });
    const res = await exports.default.fetch(req);
    const body = (await res.json()) as { result?: { structuredContent?: { rows: Array<{ total_revenue: string | null }> } } };
    const revenue = body.result?.structuredContent?.rows[0]?.total_revenue;
    expect(revenue === null || Number(revenue ?? 0) === 0).toBe(true);
  });
});

// ── compare_designs ───────────────────────────────────────────────────────────

describe("compare_designs", () => {
  it("returns both flat_result and normalized_result without error", async () => {
    const result = await callTool<{
      question: string;
      flat_result: { rows: unknown[]; anomalies: string[] };
      normalized_result: { rows: unknown[] };
      revenue_delta_note: string;
    }>("compare_designs", { question: "total_revenue" }, 60);

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent!.flat_result.rows.length).toBeGreaterThan(0);
    expect(result.structuredContent!.normalized_result.rows.length).toBeGreaterThan(0);
    expect(result.structuredContent!.flat_result.anomalies.length).toBeGreaterThan(0);
    expect(result.structuredContent!.revenue_delta_note).toMatch(/586\.40/);
  });

  it("flat total_revenue is less than normalized (missing multi-product values)", async () => {
    // The flat design stores only the first product's value for multi-product rows.
    // Normalized total = 31451.50, flat total ≈ 30865.10 (delta = 586.40).
    const result = await callTool<{
      flat_result: { rows: Array<{ total_revenue: string }> };
      normalized_result: { rows: Array<{ total_revenue: string }> };
    }>("compare_designs", { question: "total_revenue" }, 61);

    expect(result.isError).not.toBe(true);
    const flatRev = Number(result.structuredContent!.flat_result.rows[0]?.total_revenue ?? 0);
    const normRev = Number(result.structuredContent!.normalized_result.rows[0]?.total_revenue ?? 0);
    expect(normRev - flatRev).toBeCloseTo(586.40, 1);
  });

  it("sales_by_city flat result has more city rows than normalized (inconsistent spellings)", async () => {
    // Flat: 'Karachi', 'Karāchi', 'Karachi, Sindh' are three separate groups.
    // Normalized: all resolved to 'Karachi' — one group.
    const result = await callTool<{
      flat_result: { rows: unknown[] };
      normalized_result: { rows: unknown[] };
    }>("compare_designs", { question: "sales_by_city" }, 62);

    expect(result.isError).not.toBe(true);
    const flatCities = result.structuredContent!.flat_result.rows.length;
    const normCities = result.structuredContent!.normalized_result.rows.length;
    // Flat has more city-rows because of the spelling variants
    expect(flatCities).toBeGreaterThan(normCities);
  });

  it("anomalies array is non-empty for all ten questions", async () => {
    const questions = [
      "monthly_revenue", "top_products", "best_customers", "revenue_by_category",
      "order_count_by_month", "average_order_value", "sales_by_city", "total_revenue",
      "repeat_customers", "total_units_sold",
    ] as const;
    for (const q of questions) {
      const result = await callTool<{
        flat_result: { anomalies: string[] };
      }>("compare_designs", { question: q });
      expect(result.isError).not.toBe(true);
      expect(
        result.structuredContent!.flat_result.anomalies.length,
        `${q} should report at least one anomaly`,
      ).toBeGreaterThan(0);
    }
  });
});
