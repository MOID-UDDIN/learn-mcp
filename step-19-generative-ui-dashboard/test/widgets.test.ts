/**
 * test/widgets.test.ts
 *
 * Integration tests for Step 09 MCP Apps widgets:
 *   - ui:// resource registration & self-contained HTML/JS verification
 *   - Tool _meta.ui.resourceUri linkage & annotations
 *   - show_order_form read-only tool, structuredContent + text fallback, and cross-tenant isolation
 *   - Widget callback flows (list_orders pagination, get_sales_summary grouping, create_order)
 *   - Local-only /widget-preview test host
 */

import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { Client } from "pg";
import dashboardCases from "../evals/dashboard-intents.json";
import {
  BASE_URL,
  ensureVitestD1Schema,
  fetchWithFixtureConfirmation,
  provisionOAuthAccessToken,
} from "./helpers/oauth-test-helper";

const PROTOCOL_VERSION = "2026-07-28";

let tokenA = "";
let orgA = "";
let tokenB = "";
let orgB = "";
const reportId = crypto.randomUUID();
const importId = crypto.randomUUID();
let catalog: Map<string, { uri?: string; readOnly?: boolean }>;

function getTestOwnerUrl(): string {
  const url = (env as unknown as { TEST_DATABASE_URL?: string }).TEST_DATABASE_URL ?? "";
  if (!url) throw new Error("TEST_DATABASE_URL not set in test env.");
  return url;
}

async function seedCompanyCatalog(targetOrgId: string, suffix: string, userId?: string): Promise<void> {
  const c = new Client({ connectionString: getTestOwnerUrl(), connectionTimeoutMillis: 15_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
    await c.query(
      `INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [targetOrgId, `CAT-${suffix}`, `Category ${suffix}`],
    );
    await c.query(
      `INSERT INTO sales.products (org_id, product_id, category_id, name, current_price) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [targetOrgId, `PROD-${suffix}`, `CAT-${suffix}`, `Product ${suffix}`, 25.0],
    );
    await c.query(
      `INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [targetOrgId, `CUST-${suffix}`, `Customer ${suffix}`, `cust-${suffix}@example.com`, "Lahore"],
    );
    await c.query(
      `INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [targetOrgId, `ORD-${suffix}-1`, `CUST-${suffix}`, "2026-11-01"],
    );
    await c.query(
      `INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [targetOrgId, `ORD-${suffix}-1`, `PROD-${suffix}`, 2, 25.0],
    );
    if (userId) {
      await c.query("INSERT INTO sales.imports (import_id, org_id, user_id, total_rows) VALUES ($1, $2, $3, 1)",
        [importId, targetOrgId, userId]);
      await c.query("INSERT INTO sales.reports (run_id, org_id, user_id, report_year) VALUES ($1, $2, $3, 2026)",
        [reportId, targetOrgId, userId]);
    }
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await c.end().catch(() => {});
  }
}

async function cleanupCompany(targetOrgId: string): Promise<void> {
  const c = new Client({ connectionString: getTestOwnerUrl(), connectionTimeoutMillis: 15_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);
    await c.query("DELETE FROM sales.imports WHERE org_id = $1", [targetOrgId]);
    await c.query("DELETE FROM sales.reports WHERE org_id = $1", [targetOrgId]);
    await c.query("DELETE FROM sales.event_outbox WHERE org_id = $1", [targetOrgId]);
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

async function mcpRequest(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    Host: "localhost:8787",
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
  };
  if (method === "tools/call" && typeof params.name === "string") {
    headers["Mcp-Name"] = params.name;
  } else if (method === "resources/read" && typeof params.uri === "string") {
    headers["Mcp-Name"] = params.uri;
  }
  const request = new Request(new URL("/mcp", BASE_URL), {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
          [CLIENT_INFO_META_KEY]: { name: "vitest-client", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });
  const res = params.name === "show_sales_dashboard"
    ? await exports.default.fetch(request)
    : await fetchWithFixtureConfirmation(request);
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
    if (dataLine) json = JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
  }
  return { status: res.status, json };
}

beforeAll(async () => {
  await ensureVitestD1Schema();
  const a = await provisionOAuthAccessToken({
    name: "Widget Test Org A",
    scope: "openid profile email sales:read sales:write members:read offline_access",
  });
  tokenA = a.accessToken;
  orgA = a.orgId;

  const b = await provisionOAuthAccessToken({
    name: "Widget Test Org B",
    scope: "openid profile email sales:read sales:write members:read offline_access",
  });
  tokenB = b.accessToken;
  orgB = b.orgId;

  await seedCompanyCatalog(orgA, "WA", a.userId);
  await seedCompanyCatalog(orgB, "WB");
  const listing = await mcpRequest(tokenA, "tools/list");
  expect(listing.status).toBe(200);
  const { tools } = listing.json.result as {
    tools: { name: string; annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { resourceUri?: string } } }[];
  };
  catalog = new Map(tools.map(tool => [tool.name, {
    uri: tool._meta?.ui?.resourceUri,
    readOnly: tool.annotations?.readOnlyHint,
  }]));
});

afterAll(async () => {
  if (orgA) await cleanupCompany(orgA);
  if (orgB) await cleanupCompany(orgB);
});

describe("Step 19 dashboard", () => {
  const input = { date_from: "2026-11-01", date_to: "2026-11-30", breakdown: "product", panels: ["table", "kpi", "table"] };

  it("uses live membership and returns only the callers' own sales even when their date ranges overlap", async () => {
    for (const [token, own, other] of [[tokenA, "WA", "WB"], [tokenB, "WB", "WA"]]) {
      const response = await mcpRequest(token, "tools/call", { name: "show_sales_dashboard", arguments: input });
      expect(response.status).toBe(200);
      const result = response.json.result as { structuredContent: unknown };
      expect(result.structuredContent).toMatchObject({
        revenue: "50.00", order_count: 1, panels: ["table", "kpi"],
        rows: [{ label: "Product " + own, revenue: "50.00" }],
      });
      expect(JSON.stringify(result)).not.toContain("Product " + other);
    }
  });

  it("refuses open layouts, company selectors and reversed date ranges", async () => {
    for (const inputOverride of [
      { panels: ["arbitrary-html"] },
      { orgId: orgB },
      { date_from: "2026-12-01" },
    ]) {
      const response = await mcpRequest(tokenA, "tools/call", {
        name: "show_sales_dashboard", arguments: { ...input, ...inputOverride },
      });
      const result = response.json.result as { isError?: boolean } | undefined;
      expect(response.json.error || result?.isError).toBeTruthy();
    }
  });
});

describe("Step 19 evaluation cases with explicit local tool selection", () => {
  it.each(dashboardCases)("$id selects its registered read-only widget and returns data", async (item) => {
    const args = { ...item.arguments };
    if (item.fixture === "import_id") args.import_id = importId;
    if (item.fixture === "run_id") args.run_id = reportId;
    expect(catalog.get(item.tool)).toEqual({ uri: `ui://stockroom/${item.widget}.html`, readOnly: true });
    const response = await mcpRequest(tokenA, "tools/call", { name: item.tool, arguments: args });
    expect(response.status).toBe(200);
    expect(response.json.error).toBeUndefined();
    const result = response.json.result as { isError?: boolean; structuredContent?: unknown };
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toBeDefined();
    if (item.panels) {
      expect(result.structuredContent).toMatchObject({
        panels: item.panels,
        breakdown: item.breakdown ?? "month",
        date_from: args.date_from,
        date_to: args.date_to,
      });
    }
  });
});

describe("Step 19: MCP Apps UI resources & tool metadata", () => {
  it("lists the dashboard, progress and inherited widget resources", async () => {
    const res = await mcpRequest(tokenA, "resources/list");
    expect(res.status).toBe(200);
    const result = res.json.result as { resources: Array<{ uri: string; mimeType?: string }> };
    const uris = result.resources.map((r) => r.uri);
    expect(uris).toContain("ui://stockroom/orders-table.html");
    expect(uris).toContain("ui://stockroom/sales-chart.html");
    expect(uris).toContain("ui://stockroom/order-form.html");
    expect(uris).toContain("ui://stockroom/task-status.html");
    expect(uris).toContain("ui://stockroom/dashboard.html");
    expect(uris).toContain("ui://stockroom/order-progress.html");
  });

  it("serves self-contained HTML/JS bundles with text/html;profile=mcp-app and no external CDN scripts", async () => {
    for (const uri of [
      "ui://stockroom/orders-table.html",
      "ui://stockroom/sales-chart.html",
      "ui://stockroom/order-form.html",
      "ui://stockroom/task-status.html",
      "ui://stockroom/dashboard.html",
      "ui://stockroom/order-progress.html",
    ]) {
      const res = await mcpRequest(tokenA, "resources/read", { uri });
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      const result = res.json.result as {
        contents: Array<{ uri: string; mimeType: string; text: string }>;
      };
      expect(result.contents).toHaveLength(1);
      const item = result.contents[0];
      expect(item.mimeType).toBe("text/html;profile=mcp-app");
      expect(item.text).toContain("<!doctype html>");
      expect(item.text).toContain("<script>");
      expect(item.text).not.toMatch(/<script[^>]+src=["']https?:\/\//i);
      expect(item.text).not.toContain("window.openai");
    }
  });

  it("links list_orders, get_sales_summary, and show_order_form to ui:// resources via _meta.ui.resourceUri", async () => {
    const res = await mcpRequest(tokenA, "tools/list");
    expect(res.status).toBe(200);
    const result = res.json.result as {
      tools: Array<{
        name: string;
        annotations?: { readOnlyHint?: boolean };
        _meta?: { ui?: { resourceUri?: string } };
      }>;
    };
    const byName = new Map(result.tools.map((t) => [t.name, t]));

    expect(byName.get("list_orders")?._meta?.ui?.resourceUri).toBe("ui://stockroom/orders-table.html");
    expect(byName.get("list_orders")?.annotations?.readOnlyHint).toBe(true);

    expect(byName.get("get_sales_summary")?._meta?.ui?.resourceUri).toBe("ui://stockroom/sales-chart.html");
    expect(byName.get("get_sales_summary")?.annotations?.readOnlyHint).toBe(true);

    expect(byName.get("show_order_form")?._meta?.ui?.resourceUri).toBe("ui://stockroom/order-form.html");
    expect(byName.get("show_order_form")?.annotations?.readOnlyHint).toBe(true);
  });

  it("advertises no reusable MCP prompts to either authenticated tenant", async () => {
    for (const token of [tokenA, tokenB]) {
      const discovery = await mcpRequest(token, "server/discover");
      expect(discovery.status).toBe(200);
      const result = discovery.json.result as { capabilities: Record<string, unknown> };
      expect(result.capabilities).not.toHaveProperty("prompts");
    }
  });
});

describe("Step 09: Tool fallbacks, callbacks & cross-tenant isolation", () => {
  it("show_order_form isolates customers and products per company and includes text fallback", async () => {
    const resA = await mcpRequest(tokenA, "tools/call", { name: "show_order_form", arguments: {} });
    const resultA = resA.json.result as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
      structuredContent: { customers: Array<{ customer_id: string }>; products: Array<{ product_id: string }> };
    };
    expect(resultA.isError).not.toBe(true);
    expect(resultA.content[0].text).toContain("Order form ready");
    expect(resultA.content[0].text).toContain("create_order");
    expect(resultA.content[0].text).toContain("CUST-WA");
    expect(resultA.content[0].text).toContain("PROD-WA");
    expect(resultA.content[0].text).not.toContain("CUST-WB");
    expect(resultA.content[0].text).not.toContain("PROD-WB");
    expect(resultA.structuredContent.customers.map((c) => c.customer_id)).toContain("CUST-WA");
    expect(resultA.structuredContent.customers.map((c) => c.customer_id)).not.toContain("CUST-WB");
    expect(resultA.structuredContent.products.map((p) => p.product_id)).toContain("PROD-WA");
    expect(resultA.structuredContent.products.map((p) => p.product_id)).not.toContain("PROD-WB");
  });

  it("OrderForm -> create_order callback creates an order for caller org and rejects cross-tenant IDs", async () => {
    const okRes = await mcpRequest(tokenA, "tools/call", {
      name: "create_order",
      arguments: {
        customer_id: "CUST-WA",
        order_date: "2026-12-08",
        items: [{ product_id: "PROD-WA", quantity: 3 }],
      },
    });
    const ok = okRes.json.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
      structuredContent: { order_id: string; total: string };
    };
    expect(ok.isError).not.toBe(true);
    expect(ok.content[0].text).toContain(ok.structuredContent.order_id);
    expect(Number(ok.structuredContent.total)).toBeCloseTo(75.0, 2);

    const recentEvents = await Promise.all([tokenA, tokenB].map((token) =>
      mcpRequest(token, "tools/call", { name: "list_recent_events", arguments: { limit: 10 } })));
    const orderIds = recentEvents.map(({ status, json }) => {
      expect(status).toBe(200);
      const result = json.result as { structuredContent: { events: Array<{ data: { order_id?: string } }> } };
      return result.structuredContent.events.map(({ data }) => data.order_id);
    });
    expect(orderIds[0]).toContain(ok.structuredContent.order_id);
    expect(orderIds[1]).not.toContain(ok.structuredContent.order_id);

    // Cross-tenant customer must be rejected
    const badRes = await mcpRequest(tokenA, "tools/call", {
      name: "create_order",
      arguments: {
        customer_id: "CUST-WB",
        order_date: "2026-12-08",
        items: [{ product_id: "PROD-WA", quantity: 1 }],
      },
    });
    const bad = badRes.json.result as { isError?: boolean; content: Array<{ text: string }> };
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toContain("not found");
  });

  it("serves local /widget-preview test host on localhost and returns 404 on production host", async () => {
    const localRes = await fetchWithFixtureConfirmation("http://localhost:8787/widget-preview?widget=orders-table&theme=dark");
    expect(localRes.status).toBe(200);
    const html = await localRes.text();
    expect(html).toContain("Local MCP Apps Test Host");
    expect(html).toContain('sandbox="allow-scripts"');

    const prodRes = await fetchWithFixtureConfirmation("https://learn-mcp-step-19.moiduddin555.workers.dev/widget-preview?widget=orders-table");
    expect(prodRes.status).toBe(404);
  });
});
