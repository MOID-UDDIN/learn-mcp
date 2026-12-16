/**
 * test/imports.test.ts
 *
 * Integration tests for Step 12: Background Work with Queues.
 * Covers:
 *   1. CSV header, size, and row-limit validation + batching into 50-row messages with TenantEnvelope
 *   2. Idempotent queue consumer: valid rows + invalid rows with reasons, duplicate delivery leaves counts unchanged
 *   3. Tenant & user isolation: get_import_status restricted to the authenticated user's own imports
 *   4. Authority at runtime: mid-import membership removal (and demotion) refuses remaining batches
 *   5. Transient error -> msg.retry(), and DLQ consumer -> marks remaining rows failed & finishes import
 */

/// <reference path="../node_modules/@cloudflare/vitest-plugin/types/cloudflare-test.d.ts" />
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
import {
  getImportStatusForUser,
  handleOrderImportQueue,
  MAX_IMPORT_CSV_BYTES,
  type ImportEnv,
  type OrderImportQueueMessage,
  parseOrderImportCsv,
} from "../src/imports";

const PROTOCOL_VERSION = "2026-07-28";

let tokenA1 = "";
let userA1 = "";
let orgA = "";
let tokenA2 = "";
let orgB = "";
let tokenB = "";
let removedUserId = "";
let removedUserOrg = "";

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
    await c.query(`DELETE FROM sales.import_rows WHERE org_id = $1`, [targetOrgId]);
    await c.query(`DELETE FROM sales.imports WHERE org_id = $1`, [targetOrgId]);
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

async function seedQueuedImport(orgId: string, userId: string, importId: string, totalRows: number): Promise<void> {
  const client = new Client({ connectionString: getTestOwnerUrl(), connectionTimeoutMillis: 15_000 });
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await client.query(
      `INSERT INTO sales.imports (import_id, org_id, user_id, status, total_rows)
       VALUES ($1, $2, $3, 'queued', $4)`,
      [importId, orgId, userId, totalRows],
    );
    await client.query("COMMIT");
  } finally {
    await client.end().catch(() => {});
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
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
          [CLIENT_INFO_META_KEY]: { name: "vitest-imports-client", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });
  const text = await res.text();
  let body: {
    result?: {
      isError?: boolean;
      content?: Array<{ type: string; text?: string }>;
      structuredContent?: Record<string, unknown>;
    };
    error?: { message: string };
  } = {};
  try {
    body = JSON.parse(text);
  } catch {
    const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
    if (dataLine) body = JSON.parse(dataLine.slice(6));
  }
  const result = body.result;
  return {
    status: res.status,
    isError: Boolean(result?.isError || body.error),
    text: result?.content?.[0]?.text ?? body.error?.message ?? "",
    structuredContent: result?.structuredContent,
  };
}

function makeMockBatch(
  queueName: string,
  bodies: OrderImportQueueMessage[],
): {
  batch: MessageBatch<OrderImportQueueMessage>;
  acked: number[];
  retried: number[];
} {
  const acked: number[] = [];
  const retried: number[] = [];
  const messages = bodies.map((body, idx) => ({
    id: `msg-${idx}`,
    timestamp: new Date(),
    body,
    attempts: 1,
    ack: () => acked.push(idx),
    retry: () => retried.push(idx),
  }));
  const batch: MessageBatch<OrderImportQueueMessage> = {
    queue: queueName,
    messages: messages as unknown as Message<OrderImportQueueMessage>[],
    metadata: {} as MessageBatchMetadata,
    ackAll: () => {},
    retryAll: () => {},
  };
  return { batch, acked, retried };
}

beforeAll(async () => {
  await ensureVitestD1Schema();
  const runId = crypto.randomUUID().slice(0, 8);

  const provA1 = await provisionOAuthAccessToken({
    name: `Alice One ${runId}`,
    email: `a1-${runId}@stockroom.test`,
  });
  tokenA1 = provA1.accessToken;
  userA1 = provA1.userId;
  orgA = provA1.orgId;

  const provA2 = await provisionOAuthAccessToken({
    name: `Alice Two ${runId}`,
    email: `a2-${runId}@stockroom.test`,
  });
  tokenA2 = provA2.accessToken;

  const provB = await provisionOAuthAccessToken({
    name: `Bob ${runId}`,
    email: `b-${runId}@atlas.test`,
  });
  tokenB = provB.accessToken;
  orgB = provB.orgId;

  const provRem = await provisionOAuthAccessToken({
    name: `Removed User ${runId}`,
    email: `rem-${runId}@stockroom.test`,
  });
  removedUserId = provRem.userId;
  removedUserOrg = provRem.orgId;

  await seedMinimalSalesOrg(orgA);
  await seedMinimalSalesOrg(orgB);
  await seedMinimalSalesOrg(removedUserOrg);

  // Give orgA a Pro subscription so the multi-import regression suite can run >2 imports
  const c = new Client({ connectionString: getTestOwnerUrl() });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
    await c.query(
      `INSERT INTO sales.company_subscriptions (org_id, plan_id, status)
       VALUES ($1, 'pro', 'active')
       ON CONFLICT (org_id) DO UPDATE SET plan_id = 'pro', status = 'active'`,
      [orgA],
    );
    await c.query("COMMIT");
  } finally {
    await c.end().catch(() => {});
  }
});

afterAll(async () => {
  await cleanupSalesOrg(orgA);
  await cleanupSalesOrg(orgB);
  await cleanupSalesOrg(removedUserOrg);
});

describe("Step 12: Bulk Order Imports with Queues", () => {
  it("validates CSV headers and size limits", async () => {
    const missingCol = parseOrderImportCsv("customer_id,order_date,product_id\nCUST-01,2026-12-01,PROD-01");
    expect(missingCol.ok).toBe(false);
    if (!missingCol.ok) {
      expect(missingCol.error).toContain("quantity");
    }

    const oversized = "customer_id,order_date,product_id,quantity\n" + "CUST-01,2026-12-01,PROD-01,1\n".repeat(4000);
    expect(new TextEncoder().encode(oversized).byteLength).toBeGreaterThan(MAX_IMPORT_CSV_BYTES);
    const overRes = parseOrderImportCsv(oversized);
    expect(overRes.ok).toBe(false);
    if (!overRes.ok) {
      expect(overRes.error).toContain("File Uploads");
    }

    const badTool = await callTool(tokenA1, "bulk_import_orders", {
      csv: "customer_id,order_date\nCUST-01,2026-12-01",
    });
    expect(badTool.isError).toBe(true);
    expect(badTool.text).toContain("missing required column");
  });

  it("enqueues batches of 50, processes valid & invalid rows, and is idempotent on duplicate delivery", async () => {
    const csv = [
      "customer_id,order_date,product_id,quantity",
      "CUST-01,2026-12-01,PROD-01,2",
      "CUST-01,2026-02-30,PROD-01,1",
      "CUST-MISSING,2026-12-01,PROD-01,3",
      "CUST-01,2026-12-02,PROD-02,4",
      "CUST-01,2026-12-02,PROD-01,0",
    ].join("\n");

    const queuedRes = await callTool(tokenA1, "bulk_import_orders", { csv });
    expect(queuedRes.isError).toBe(false);
    const importId = String(queuedRes.structuredContent?.import_id ?? "");
    expect(importId).toMatch(/^IMP-/);
    expect(queuedRes.structuredContent?.total_rows).toBe(5);
    expect(queuedRes.structuredContent?.batch_count).toBe(1);

    const parsed = parseOrderImportCsv(csv);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const msgBody: OrderImportQueueMessage = {
      envelope: { orgId: orgA, userId: userA1, requestId: crypto.randomUUID() },
      importId,
      batchIndex: 0,
      rows: parsed.rows,
    };

    // First delivery
    const first = makeMockBatch("learn-mcp-step-19-order-imports", [msgBody]);
    await handleOrderImportQueue(first.batch, env as unknown as ImportEnv);
    expect(first.acked).toEqual([0]);
    expect(first.retried).toEqual([]);

    // Duplicate delivery (at-least-once simulation)
    const dup = makeMockBatch("learn-mcp-step-19-order-imports", [msgBody]);
    await handleOrderImportQueue(dup.batch, env as unknown as ImportEnv);
    expect(dup.acked).toEqual([0]);

    // Check status: 2 succeeded, 3 failed, no duplicates
    const statusRes = await callTool(tokenA1, "get_import_status", { import_id: importId });
    expect(statusRes.isError).toBe(false);
    expect(statusRes.structuredContent?.status).toBe("completed_with_errors");
    expect(statusRes.structuredContent?.rows_done).toBe(2);
    expect(statusRes.structuredContent?.rows_failed).toBe(3);
    expect(statusRes.structuredContent?.is_finished).toBe(true);
    const failedSample = statusRes.structuredContent?.failed_rows_sample as Array<{
      row_number: number;
      reason: string;
    }>;
    expect(failedSample.map((f) => f.row_number)).toEqual([2, 3, 5]);

    // Verify only 2 orders were inserted in Neon (duplicate delivery created 0 extras)
    const c = new Client({ connectionString: getTestOwnerUrl(), connectionTimeoutMillis: 15_000 });
    c.on("error", () => {});
    await c.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgA]);
      const cnt = await c.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM sales.orders WHERE org_id = $1 AND order_id LIKE $2`,
        [orgA, `ORD-IMP-${importId}-%`],
      );
      expect(Number(cnt.rows[0]?.n)).toBe(2);
      await c.query("COMMIT");
    } finally {
      await c.end();
    }

    // Tenant & user isolation: User B (Org B) and another user in Org A cannot read User A1's import
    const otherOrgStatus = await callTool(tokenB, "get_import_status", { import_id: importId });
    expect(otherOrgStatus.isError).toBe(true);

    const sameOrgOtherUserStatus = await getImportStatusForUser(
      env as unknown as ImportEnv,
      {
        orgId: orgA,
        userId: "usr_other_in_orgA",
        role: "admin",
        tier: "shared",
        databaseBindingName: "HYPERDRIVE",
        scopes: new Set(["sales:read"]),
      },
      importId,
    );
    expect(sameOrgOtherUserStatus).toBeNull();
  });

  it("refuses remaining batches when the user is removed mid-import", async () => {
    // Deliver two small batches ourselves so the local queue cannot race the D1 removal.
    const importId = `IMP-REM-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    await seedQueuedImport(removedUserOrg, removedUserId, importId, 2);
    const parsed = parseOrderImportCsv([
      "customer_id,order_date,product_id,quantity",
      "CUST-01,2026-12-03,PROD-01,1",
      "CUST-01,2026-12-03,PROD-02,1",
    ].join("\n"));
    if (!parsed.ok) throw new Error("Expected valid CSV");

    const batch0Msg: OrderImportQueueMessage = {
      envelope: { orgId: removedUserOrg, userId: removedUserId, requestId: crypto.randomUUID() },
      importId,
      batchIndex: 0,
      rows: parsed.rows.slice(0, 1),
    };
    const batch1Msg: OrderImportQueueMessage = {
      envelope: { orgId: removedUserOrg, userId: removedUserId, requestId: crypto.randomUUID() },
      importId,
      batchIndex: 1,
      rows: parsed.rows.slice(1),
    };

    // Process batch 0 while user is still an active member
    const b0 = makeMockBatch("learn-mcp-step-19-order-imports", [batch0Msg]);
    await handleOrderImportQueue(b0.batch, env as unknown as ImportEnv);
    expect(b0.acked).toEqual([0]);
    expect(b0.retried).toEqual([]);

    // Remove user membership from D1 mid-import
    await env.AUTH_DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`)
      .bind(removedUserId, removedUserOrg)
      .run();

    // Deliver batch 1 -> consumer re-checks D1 and refuses the import
    const b1 = makeMockBatch("learn-mcp-step-19-order-imports", [batch1Msg]);
    await handleOrderImportQueue(b1.batch, env as unknown as ImportEnv);
    expect(b1.acked).toEqual([0]);
    expect(b1.retried).toEqual([]);

    // The first batch committed exactly one order and the refused batch wrote none.
    const c = new Client({ connectionString: getTestOwnerUrl(), connectionTimeoutMillis: 15_000 });
    c.on("error", () => {});
    await c.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [removedUserOrg]);
      const imp = await c.query<{ status: string; status_reason: string; rows_done: number; orders: string }>(
        `SELECT status, status_reason, rows_done,
                (SELECT count(*) FROM sales.orders WHERE org_id = $1 AND order_id LIKE $3) AS orders
         FROM sales.imports WHERE org_id = $1 AND import_id = $2`,
        [removedUserOrg, importId, `ORD-IMP-${importId}-%`],
      );
      expect(imp.rows[0]?.status).toBe("refused");
      expect(imp.rows[0]?.status_reason).toContain("no longer an active member");
      expect(Number(imp.rows[0]?.rows_done)).toBe(1);
      expect(Number(imp.rows[0]?.orders)).toBe(1);
      await c.query("COMMIT");
    } finally {
      await c.end();
    }
  });

  it("retries transient failures and completes the import when the DLQ consumer runs", async () => {
    const csv = [
      "customer_id,order_date,product_id,quantity",
      "CUST-01,2026-12-04,PROD-01,2",
      "CUST-01,2026-12-04,PROD-02,1",
    ].join("\n");

    const importId = `IMP-DLQ-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    await seedQueuedImport(orgA, userA1, importId, 2);

    const parsed = parseOrderImportCsv(csv);
    if (!parsed.ok) throw new Error("Expected valid CSV");

    const msgBody: OrderImportQueueMessage = {
      envelope: { orgId: orgA, userId: userA1, requestId: crypto.randomUUID() },
      importId,
      batchIndex: 0,
      rows: parsed.rows,
    };

    // Simulate transient Hyperdrive failure -> msg.retry() must be called
    const brokenEnv = {
      ...(env as unknown as ImportEnv),
      HYPERDRIVE: { connectionString: "postgres://invalid:invalid@127.0.0.1:1/invalid" } as unknown as Hyperdrive,
    };
    const retryRun = makeMockBatch("learn-mcp-step-19-order-imports", [msgBody]);
    await handleOrderImportQueue(retryRun.batch, brokenEnv);
    expect(retryRun.retried).toEqual([0]);
    expect(retryRun.acked).toEqual([]);

    // Now simulate Cloudflare moving the exhausted message to the DLQ
    const dlqRun = makeMockBatch("learn-mcp-step-19-order-imports-dlq", [msgBody]);
    await handleOrderImportQueue(dlqRun.batch, env as unknown as ImportEnv);
    expect(dlqRun.acked).toEqual([0]);

    const statusRes = await callTool(tokenA1, "get_import_status", { import_id: importId });
    expect(statusRes.isError).toBe(false);
    expect(statusRes.structuredContent?.status).toBe("completed_with_errors");
    expect(statusRes.structuredContent?.rows_done).toBe(0);
    expect(statusRes.structuredContent?.rows_failed).toBe(2);
    expect(statusRes.structuredContent?.is_finished).toBe(true);
    const sample = statusRes.structuredContent?.failed_rows_sample as Array<{ reason: string }>;
    expect(sample[0]?.reason).toContain("dead-letter queue");
  });
});
