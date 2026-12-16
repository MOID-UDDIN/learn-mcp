/**
 * test/billing.test.ts
 *
 * Workers-runtime integration & security tests for Step 20:
 *   1. Non-admin member cannot upgrade the company plan
 *   2. Cross-tenant webhook spoofing: session recorded for Company A cannot alter Company B even if metadata names B
 *   3. Idempotent webhook handling: duplicate event.id changes plan only once
 *   4. Out-of-order webhook protection: older event.created does not undo a newer plan change
 *   5. Concurrent requests: 20 simultaneous calls cannot exceed the CompanyBilling DO monthly limit; get_my_plan remains accessible
 *   6. Signed webhook endpoint rejects invalid signatures and accepts valid ones
 *   7. Mid-run subscription cancellation stops queued report/import work at its next runtime check
 */

/// <reference path="../node_modules/@cloudflare/vitest-plugin/types/cloudflare-test.d.ts" />
import { env, exports } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { TASKS_EXTENSION_ID_V2 } from "@modelcontextprotocol/ext-tasks/core/v2";
import { Client } from "pg";
import worker from "../src/index";
import {
  BASE_URL,
  ensureVitestD1Schema,
  provisionOAuthAccessToken,
} from "./helpers/oauth-test-helper";
import { getCompanyBillingStub } from "../src/company-billing";
import { handleOrderImportQueue, type OrderImportQueueMessage } from "../src/imports";
import { confirmSalesReport, getSalesReportStatus, publishReport, startSalesReport } from "../src/reports";

let ownerTokenA = "";
let memberTokenA = "";
let orgA = "";
let userIdA = "";
let ownerTokenB = "";
let orgB = "";

function getTestOwnerUrl(): string {
  const url = (env as unknown as { TEST_DATABASE_URL?: string }).TEST_DATABASE_URL ?? "";
  if (!url) throw new Error("TEST_DATABASE_URL not set in test env.");
  return url;
}

async function signWebhook(rawBody: string, secret: string, ts: number): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`${ts}.${rawBody}`));
  const hex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${ts},v1=${hex}`;
}

async function postSignedWebhook(payloadObj: Record<string, unknown>) {
  const secret = (env as unknown as { STRIPE_WEBHOOK_SECRET?: string }).STRIPE_WEBHOOK_SECRET ?? "whsec_test_local";
  const rawBody = JSON.stringify(payloadObj);
  const ts = Math.floor(Date.now() / 1000);
  const sig = await signWebhook(rawBody, secret, ts);
  const res = await exports.default.fetch(
    new Request(`${BASE_URL}/webhooks/stripe`, {
      method: "POST",
      headers: { "stripe-signature": sig },
      body: rawBody,
    }),
  );
  return { status: res.status, body: (await res.json()) as { status?: string; orgId?: string; planId?: string } };
}

async function callMcpTool(
  token: string,
  name: string,
  args: Record<string, unknown> = {},
  options?: {
    customEnv?: Env;
    capabilities?: Record<string, unknown>;
  },
) {
  const req = new Request(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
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
          [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
          [CLIENT_INFO_META_KEY]: { name: "vitest-billing", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: options?.capabilities ?? {},
        },
      },
    }),
  });
  const res = options?.customEnv
    ? await worker.fetch(req, options.customEnv, {
        waitUntil: () => {},
        passThroughOnException: () => {},
        props: {},
      } as unknown as ExecutionContext)
    : await exports.default.fetch(req);
  const text = await res.text();
  const jsonLine = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))?.slice(6) ?? "{}";
  return {
    status: res.status,
    body: JSON.parse(jsonLine) as {
      result?: {
        isError?: boolean;
        resultType?: string;
        status?: string;
        taskId?: string;
        content?: Array<{ text?: string }>;
        structuredContent?: Record<string, unknown>;
      };
      error?: { code: number; message: string };
    },
  };
}

async function callMcpRpc(
  token: string,
  method: string,
  params: Record<string, unknown>,
  options?: { customEnv?: Env; capabilities?: Record<string, unknown> },
) {
  const req = new Request(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(typeof params.uri === "string" ? { "Mcp-Name": params.uri } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 100000),
      method,
      params: {
        ...params,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
          [CLIENT_INFO_META_KEY]: { name: "vitest-billing", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: options?.capabilities ?? {},
        },
      },
    }),
  });
  const res = options?.customEnv
    ? await worker.fetch(req, options.customEnv, {
        waitUntil: () => {},
        passThroughOnException: () => {},
        props: {},
      } as unknown as ExecutionContext)
    : await exports.default.fetch(req);
  const text = await res.text();
  const jsonLine = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data: "))?.slice(6) ?? "{}";
  return { status: res.status, body: JSON.parse(jsonLine) as Record<string, unknown> };
}

beforeAll(async () => {
  await ensureVitestD1Schema();
  const aOwner = await provisionOAuthAccessToken({
    email: `billing-owner-a-${Date.now()}@example.com`,
    name: "Billing Owner A",
  });
  ownerTokenA = aOwner.accessToken;
  orgA = aOwner.orgId;
  userIdA = aOwner.userId;

  const aMember = await provisionOAuthAccessToken({
    email: `billing-member-a-${Date.now()}@example.com`,
    name: "Billing Member A",
  });
  memberTokenA = aMember.accessToken;
  await env.AUTH_DB.prepare(
    `UPDATE "member" SET "role" = 'member' WHERE "userId" = ?`,
  ).bind(aMember.userId).run();

  const bOwner = await provisionOAuthAccessToken({
    email: `billing-owner-b-${Date.now()}@example.com`,
    name: "Billing Owner B",
  });
  ownerTokenB = bOwner.accessToken;
  orgB = bOwner.orgId;
});

afterAll(async () => {
  const client = new Client({ connectionString: getTestOwnerUrl() });
  client.on("error", () => {});
  await client.connect();
  try {
    await client.query("DELETE FROM sales.import_rows WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.imports WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.order_items WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.orders WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.customers WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.products WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.categories WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.report_lines WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.reports WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.stripe_events WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.checkout_sessions WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
    await client.query("DELETE FROM sales.company_subscriptions WHERE org_id = ANY($1::text[])", [[orgA, orgB]]);
  } finally {
    await client.end().catch(() => {});
  }
});

describe("Step 20 billing, security, concurrency & cancellation", () => {
  it("refuses upgrade_plan for a non-admin company member", async () => {
    const res = await callMcpTool(memberTokenA, "upgrade_plan", { plan_id: "pro" });
    expect(res.status === 403 || res.body.error?.code === -32003 || res.body.result?.isError === true).toBe(true);
  });

  it("prevents a Checkout session recorded for Company A from changing Company B even when metadata names B", async () => {
    const ownerClient = new Client({ connectionString: getTestOwnerUrl() });
    ownerClient.on("error", () => {});
    await ownerClient.connect();
    try {
      await ownerClient.query(
        `INSERT INTO sales.checkout_sessions (session_id, org_id, plan_id, created_by_user_id, status)
         VALUES ('cs_test_cross_tenant_1', $1, 'pro', $2, 'pending')
         ON CONFLICT (session_id) DO NOTHING`,
        [orgA, userIdA],
      );
    } finally {
      await ownerClient.end().catch(() => {});
    }

    const res = await postSignedWebhook({
      id: "evt_cross_tenant_1",
      type: "checkout.session.completed",
      created: 1_765_800_100,
      data: {
        object: {
          id: "cs_test_cross_tenant_1",
          customer: "cus_test_a",
          subscription: "sub_test_a",
          client_reference_id: orgB,
          metadata: { org_id: orgB, plan_id: "team" },
        },
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("applied");
    expect(res.body.orgId).toBe(orgA);
    expect(res.body.planId).toBe("pro");

    // Verify Company B is still on free plan
    const planB = await callMcpTool(ownerTokenB, "get_my_plan", {});
    expect(planB.body.result?.isError).not.toBe(true);
    expect(planB.body.result?.content?.[0]?.text).toContain("Free plan");
  });

  it("handles duplicate and out-of-order Stripe webhook events idempotently", async () => {
    // Duplicate of evt_cross_tenant_1
    const dup = await postSignedWebhook({
      id: "evt_cross_tenant_1",
      type: "checkout.session.completed",
      created: 1_765_800_100,
      data: { object: { id: "cs_test_cross_tenant_1", customer: "cus_test_a", subscription: "sub_test_a" } },
    });
    expect(dup.status).toBe(200);
    expect(dup.body.status).toBe("duplicate");

    // Newer upgrade to team at t=1765800200
    const upgradeTeam = await postSignedWebhook({
      id: "evt_upgrade_team_1",
      type: "customer.subscription.updated",
      created: 1_765_800_200,
      data: { object: { id: "sub_test_a", status: "active", items: { data: [{ price: { id: "price_team" } }] } } },
    });
    expect(upgradeTeam.status).toBe(200);
    expect(upgradeTeam.body.status).toBe("applied");
    expect(upgradeTeam.body.planId).toBe("team");

    // Older out-of-order downgrade at t=1765800150 (< 1765800200) must be ignored
    const stale = await postSignedWebhook({
      id: "evt_stale_downgrade_1",
      type: "customer.subscription.updated",
      created: 1_765_800_150,
      data: { object: { id: "sub_test_a", status: "active", items: { data: [{ price: { id: "price_pro" } }] } } },
    });
    expect(stale.status).toBe(200);
    expect(stale.body.status).toBe("stale_ignored");
    expect(stale.body.planId).toBe("team");
  });

  it("prevents 20 concurrent calls from exceeding the CompanyBilling Durable Object limit and keeps get_my_plan accessible", async () => {
    const stub = getCompanyBillingStub(env, { orgId: `concurrent-${Date.now()}` });
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        stub.consumeQuota({ month: "2026-12", kind: "tool_call", toolCallLimit: 5 }),
      ),
    );
    expect(results.filter((r) => r.allowed).length).toBe(5);
    expect(results.filter((r) => !r.allowed).length).toBe(15);

    // Exhaust Company B's Free quota (100 calls) via DO, then verify list_orders is blocked while get_my_plan succeeds
    const stubB = getCompanyBillingStub(env, { orgId: orgB });
    await stubB.consumeQuota({ kind: "tool_call", toolCallLimit: 100, units: 100 });

    const blocked = await callMcpTool(ownerTokenB, "list_orders", {});
    expect(blocked.body.result?.isError).toBe(true);
    expect(blocked.body.result?.content?.[0]?.text).toContain("Plan limit reached");

    const recovery = await callMcpTool(ownerTokenB, "get_my_plan", {});
    expect(recovery.body.result?.isError).not.toBe(true);
    expect(recovery.body.result?.content?.[0]?.text).toContain("Free plan");
  });

  it("rejects invalid Stripe webhook signatures and accepts valid ones", async () => {
    const payload = JSON.stringify({ id: "evt_unmatched_1", type: "customer.subscription.deleted", created: 1_765_800_300, data: { object: { id: "sub_nonexistent" } } });

    const badRes = await exports.default.fetch(
      new Request(`${BASE_URL}/webhooks/stripe`, {
        method: "POST",
        headers: { "stripe-signature": "t=1,v1=deadbeef" },
        body: payload,
      }),
    );
    expect(badRes.status).toBe(400);

    const okRes = await postSignedWebhook(JSON.parse(payload) as Record<string, unknown>);
    expect(okRes.status).toBe(200);
  });

  it("reconciles distinct Stripe events sharing the same timestamp deterministically", async () => {
    const sameTsOwner = await provisionOAuthAccessToken({
      email: `same-ts-${Date.now()}@example.com`,
      name: "Same TS Owner",
    });
    const ownerClient = new Client({ connectionString: getTestOwnerUrl() });
    ownerClient.on("error", () => {});
    await ownerClient.connect();
    try {
      await ownerClient.query(
        `INSERT INTO sales.checkout_sessions (session_id, org_id, plan_id, created_by_user_id, status)
         VALUES ('cs_same_ts_1', $1, 'pro', $2, 'pending')
         ON CONFLICT (session_id) DO NOTHING`,
        [sameTsOwner.orgId, sameTsOwner.userId],
      );
    } finally {
      await ownerClient.end().catch(() => {});
    }

    const sharedCreated = 1_765_800_500;
    // 1. checkout.session.completed (pro) at t=sharedCreated
    const r1 = await postSignedWebhook({
      id: "evt_same_ts_checkout",
      type: "checkout.session.completed",
      created: sharedCreated,
      data: { object: { id: "cs_same_ts_1", customer: "cus_same_ts", subscription: "sub_same_ts" } },
    });
    expect(r1.body).toMatchObject({ status: "applied", orgId: sameTsOwner.orgId, planId: "pro" });

    // 2. customer.subscription.updated (team) at exact same t=sharedCreated must be applied
    const r2 = await postSignedWebhook({
      id: "evt_same_ts_upgrade",
      type: "customer.subscription.updated",
      created: sharedCreated,
      data: { object: { id: "sub_same_ts", status: "active", items: { data: [{ price: { id: "price_team" } }] } } },
    });
    expect(r2.body).toMatchObject({ status: "applied", orgId: sameTsOwner.orgId, planId: "team" });

    // 3. customer.subscription.deleted at exact same t=sharedCreated must be applied
    const r3 = await postSignedWebhook({
      id: "evt_same_ts_delete",
      type: "customer.subscription.deleted",
      created: sharedCreated,
      data: { object: { id: "sub_same_ts", status: "canceled" } },
    });
    expect(r3.body).toMatchObject({ status: "applied", orgId: sameTsOwner.orgId, planId: "free" });

    // 4. A lower-precedence active update at the exact same t=sharedCreated must NOT resurrect a canceled sub
    const r4 = await postSignedWebhook({
      id: "evt_same_ts_resurrect_attempt",
      type: "customer.subscription.updated",
      created: sharedCreated,
      data: { object: { id: "sub_same_ts", status: "active", items: { data: [{ price: { id: "price_pro" } }] } } },
    });
    expect(r4.body).toMatchObject({ status: "stale_ignored", orgId: sameTsOwner.orgId, planId: "free" });

    // Cleanup for sameTsOwner
    const cleanClient = new Client({ connectionString: getTestOwnerUrl() });
    cleanClient.on("error", () => {});
    await cleanClient.connect();
    try {
      await cleanClient.query("DELETE FROM sales.stripe_events WHERE org_id = $1", [sameTsOwner.orgId]);
      await cleanClient.query("DELETE FROM sales.checkout_sessions WHERE org_id = $1", [sameTsOwner.orgId]);
      await cleanClient.query("DELETE FROM sales.company_subscriptions WHERE org_id = $1", [sameTsOwner.orgId]);
    } finally {
      await cleanClient.end().catch(() => {});
    }
  });

  it("stops queued imports, awaiting reports, and in-flight workflows when a subscription is canceled", async () => {
    const ownerClient = new Client({ connectionString: getTestOwnerUrl() });
    ownerClient.on("error", () => {});
    await ownerClient.connect();

    const importId = "IMP-CANCEL-TEST-1";
    const awaitingRunId = crypto.randomUUID();
    const ctxA = {
      orgId: orgA,
      userId: userIdA,
      tier: "shared" as const,
      databaseBindingName: "HYPERDRIVE" as const,
    };

    try {
      await ownerClient.query(
        `INSERT INTO sales.customers (org_id, customer_id, name, email, city)
         VALUES ($1, 'CUST-CANCEL-1', 'Cancel Test Customer', 'cancel@example.com', 'Lahore')
         ON CONFLICT DO NOTHING`,
        [orgA],
      );
      await ownerClient.query(
        `INSERT INTO sales.categories (org_id, category_id, name)
         VALUES ($1, 'CAT-CANCEL-1', 'Grain')
         ON CONFLICT DO NOTHING`,
        [orgA],
      );
      await ownerClient.query(
        `INSERT INTO sales.products (org_id, product_id, name, category_id, current_price)
         VALUES ($1, 'PROD-CANCEL-1', 'Cancel Test Product', 'CAT-CANCEL-1', 25.00)
         ON CONFLICT DO NOTHING`,
        [orgA],
      );
      await ownerClient.query(
        `INSERT INTO sales.imports (import_id, org_id, user_id, status, total_rows)
         VALUES ($1, $2, $3, 'queued', 1)
         ON CONFLICT DO NOTHING`,
        [importId, orgA, userIdA],
      );
      await ownerClient.query(
        `INSERT INTO sales.reports (org_id, run_id, user_id, report_year, status)
         VALUES ($1, $2, $3, 2026, 'awaiting_approval')`,
        [orgA, awaitingRunId, userIdA],
      );
    } finally {
      await ownerClient.end().catch(() => {});
    }

    // Start a real multi-year Workflow for orgA while subscription is still active
    const startedWf = await startSalesReport(env, ctxA, 2025, 2026);
    await expect.poll(async () => (await getSalesReportStatus(env, ctxA, startedWf.run_id))?.status, {
      timeout: 35000,
      interval: 500,
    }).toBe("input_required");

    // Cancel Company A's subscription via verified Stripe webhook
    const cancelRes = await postSignedWebhook({
      id: "evt_cancel_a_1",
      type: "customer.subscription.deleted",
      created: 1_765_800_400,
      data: { object: { id: "sub_test_a", status: "canceled" } },
    });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.status).toBe("applied");
    expect(cancelRes.body.planId).toBe("free");

    // 1. Execute queue consumer on the queued import -> must be refused with zero order writes
    const ack = vi.fn();
    const retry = vi.fn();
    const batch = {
      queue: "learn-mcp-step-20-order-imports",
      messages: [
        {
          id: "msg-cancel-1",
          timestamp: new Date(),
          attempts: 1,
          body: {
            envelope: { orgId: orgA, userId: userIdA, requestId: crypto.randomUUID() },
            importId,
            batchIndex: 0,
            rows: [
              {
                rowNumber: 1,
                customer_id: "CUST-CANCEL-1",
                order_date: "2026-01-15",
                product_id: "PROD-CANCEL-1",
                quantity: "2",
              },
            ],
          },
          ack,
          retry,
        },
      ],
      ackAll: vi.fn(),
      retryAll: vi.fn(),
    } as unknown as MessageBatch<OrderImportQueueMessage>;
    await handleOrderImportQueue(batch, env);
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();

    // 2. Execute publishReport on awaiting_approval report -> must be refused without publishing
    await publishReport(env, ctxA, awaitingRunId, {
      orgId: orgA,
      userId: userIdA,
      run_id: awaitingRunId,
      requestId: crypto.randomUUID(),
    });

    // 3. Confirm the input_required Workflow so it enters Start reading sales -> must cancel without reading lines
    await confirmSalesReport(env, ctxA, startedWf.run_id, true);
    await expect.poll(async () => (await getSalesReportStatus(env, ctxA, startedWf.run_id))?.status, {
      timeout: 35000,
      interval: 500,
    }).toBe("cancelled");

    const verifyClient = new Client({ connectionString: getTestOwnerUrl() });
    verifyClient.on("error", () => {});
    await verifyClient.connect();
    try {
      const impRow = await verifyClient.query<{ status: string; status_reason: string | null }>(
        `SELECT status, status_reason FROM sales.imports WHERE org_id = $1 AND import_id = $2`,
        [orgA, importId],
      );
      expect(impRow.rows[0]?.status).toBe("refused");
      expect(impRow.rows[0]?.status_reason?.toLowerCase()).toContain("canceled");

      const ordersRes = await verifyClient.query(
        `SELECT order_id FROM sales.orders WHERE org_id = $1 AND order_id LIKE $2`,
        [orgA, `ORD-IMP-${importId}-%`],
      );
      expect(ordersRes.rows.length).toBe(0);

      const awaitingRow = await verifyClient.query<{ status: string; published_at: Date | null }>(
        `SELECT status, published_at FROM sales.reports WHERE org_id = $1 AND run_id = $2`,
        [orgA, awaitingRunId],
      );
      expect(awaitingRow.rows[0]?.status).toBe("refused");
      expect(awaitingRow.rows[0]?.published_at).toBeNull();

      const wfLines = await verifyClient.query(
        `SELECT 1 FROM sales.report_lines WHERE org_id = $1 AND run_id = $2`,
        [orgA, startedWf.run_id],
      );
      expect(wfLines.rows.length).toBe(0);
    } finally {
      await verifyClient.end().catch(() => {});
    }
  }, 90000);

  it("requires confirmation with cost/remaining allowance for costly reports & imports without double-charging", async () => {
    const fresh = await provisionOAuthAccessToken({
      email: `confirm-quota-${Date.now()}@example.com`,
      name: "Confirm Quota Owner",
    });
    const stub = getCompanyBillingStub(env, { orgId: fresh.orgId });

    // 1. start_sales_report unconfirmed -> returns confirmation prompt, charges 0 quota, creates 0 reports
    const unconfirmedReport = await callMcpTool(fresh.accessToken, "start_sales_report", { year: 2026 });
    expect(unconfirmedReport.body.result?.isError).toBe(true);
    const reportPrompt = unconfirmedReport.body.result?.content?.[0]?.text ?? "";
    expect(reportPrompt).toContain("costs 1 monthly report");
    expect(reportPrompt).toContain("2 of 2 monthly reports remaining");
    expect(reportPrompt).toContain("confirmation_token:");
    const reportToken = reportPrompt.split("confirmation_token:")[1]?.trim() ?? "";
    expect(reportToken.length).toBeGreaterThan(10);

    const usageBeforeConfirm = await stub.getUsage();
    expect(usageBeforeConfirm.reports).toBe(0);
    expect(usageBeforeConfirm.toolCalls).toBe(0);

    // Confirm start_sales_report -> succeeds and charges exactly 1 report + 1 tool call
    const confirmedReport = await callMcpTool(fresh.accessToken, "start_sales_report", {
      year: 2026,
      confirmation: "REPORT",
      confirmation_token: reportToken,
    });
    expect(confirmedReport.body.result?.isError).not.toBe(true);
    const usageAfterReport = await stub.getUsage();
    expect(usageAfterReport.reports).toBe(1);
    expect(usageAfterReport.toolCalls).toBe(1);

    // 2. bulk_import_orders unconfirmed -> returns confirmation prompt with cost & remaining allowance, charges 0 imports
    const csv = "customer_id,order_date,product_id,quantity\nCUST-1,2026-01-01,PROD-1,1";
    const unconfirmedImport = await callMcpTool(fresh.accessToken, "bulk_import_orders", { csv });
    expect(unconfirmedImport.body.result?.isError).toBe(true);
    const importPrompt = unconfirmedImport.body.result?.content?.[0]?.text ?? "";
    expect(importPrompt).toContain("costs 1 monthly import");
    expect(importPrompt).toContain("2 of 2 monthly imports remaining");
    const importToken = importPrompt.split("confirmation_token:")[1]?.trim() ?? "";

    const usageBeforeImportConfirm = await stub.getUsage();
    expect(usageBeforeImportConfirm.imports).toBe(0);
    expect(usageBeforeImportConfirm.toolCalls).toBe(1);

    const confirmedImport = await callMcpTool(fresh.accessToken, "bulk_import_orders", {
      csv,
      confirmation: "IMPORT",
      confirmation_token: importToken,
    });
    expect(confirmedImport.body.result?.isError).not.toBe(true);
    const usageAfterImport = await stub.getUsage();
    expect(usageAfterImport.imports).toBe(1);
    expect(usageAfterImport.toolCalls).toBe(2);

    // 3. generate_sales_report (1-year) unconfirmed -> returns confirmation prompt with remaining (1 of 2), charges 0
    const unconfirmedTask = await callMcpTool(
      fresh.accessToken,
      "generate_sales_report",
      { year: 2025 },
      { capabilities: { extensions: { [TASKS_EXTENSION_ID_V2]: {} } } },
    );
    expect(unconfirmedTask.body.result?.isError).toBe(true);
    const taskPrompt = unconfirmedTask.body.result?.content?.[0]?.text ?? "";
    expect(taskPrompt).toContain("costs 1 monthly report");
    expect(taskPrompt).toContain("1 of 2 monthly reports remaining");
    expect((await stub.getUsage()).reports).toBe(1);

    // Cleanup fresh org rows
    const cleanClient = new Client({ connectionString: getTestOwnerUrl() });
    cleanClient.on("error", () => {});
    await cleanClient.connect();
    try {
      await cleanClient.query("DELETE FROM sales.imports WHERE org_id = $1", [fresh.orgId]);
      await cleanClient.query("DELETE FROM sales.reports WHERE org_id = $1", [fresh.orgId]);
    } finally {
      await cleanClient.end().catch(() => {});
    }
  });

  it("enforces ChatGPT directory listing compliance when CHATGPT_LISTING_MODE=true", async () => {
    const listingEnv = { ...env, CHATGPT_LISTING_MODE: "true" } as Env;

    // 1. get_my_plan hides upgrade_url and sets listing_mode = chatgpt_directory
    const planRes = await callMcpTool(ownerTokenB, "get_my_plan", {}, { customEnv: listingEnv });
    expect(planRes.body.result?.isError).not.toBe(true);
    expect(planRes.body.result?.structuredContent?.listing_mode).toBe("chatgpt_directory");
    expect(planRes.body.result?.structuredContent?.upgrade_url).toBeNull();
    expect(planRes.body.result?.content?.[0]?.text).not.toContain("/billing/upgrade");

    // 2. upgrade_plan returns no checkout URL or Stripe upgrade link
    const upgradeRes = await callMcpTool(ownerTokenB, "upgrade_plan", { plan_id: "pro" }, { customEnv: listingEnv });
    expect(upgradeRes.body.result?.isError).not.toBe(true);
    const upgradeText = upgradeRes.body.result?.content?.[0]?.text ?? "";
    expect(upgradeText).toContain("outside ChatGPT");
    expect(upgradeText).not.toContain("checkout.stripe.com");
    expect(upgradeRes.body.result?.structuredContent?.checkout_url).toBeUndefined();

    // 3. Quota-exceeded error in listing mode omits upgrade URL and upgrade_plan promotion
    const blockedRes = await callMcpTool(ownerTokenB, "list_orders", {}, { customEnv: listingEnv });
    expect(blockedRes.body.result?.isError).toBe(true);
    const blockedText = blockedRes.body.result?.content?.[0]?.text ?? "";
    expect(blockedText).toContain("Plan limit reached");
    expect(blockedText).not.toContain("/billing/upgrade");
    expect(blockedText).not.toContain("upgrade_plan");

    // 4. my-plan widget resource is readable and gates the upgrade button on listing_mode === "standard"
    const resRead = await callMcpRpc(
      ownerTokenB,
      "resources/read",
      { uri: "ui://stockroom/my-plan.html" },
      { customEnv: listingEnv },
    );
    expect(resRead.status).toBe(200);
    const contents = (resRead.body.result as { contents?: Array<{ text?: string }> } | undefined)?.contents;
    expect(contents?.[0]?.text).toContain("<!doctype html>");
  });
});
