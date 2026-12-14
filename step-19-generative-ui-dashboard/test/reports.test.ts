import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { expect, it } from "vitest";
import {
  CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { forTenant } from "../src/db";
import { publishReport } from "../src/reports";
import { BASE_URL, fetchWithFixtureConfirmation, provisionOAuthAccessToken } from "./helpers/oauth-test-helper";

async function callReportTool(token: string, name: string, args: Record<string, unknown>) {
  const response = await fetchWithFixtureConfirmation(new URL("/mcp", BASE_URL), {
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
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: {
        name, arguments: args,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
          [CLIENT_INFO_META_KEY]: { name: "vitest-reports", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });
  expect(response.status).toBe(200);
  const body = await response.text();
  return JSON.parse(body.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? body).result;
}

async function waitForApproval(token: string, runId: string) {
  await expect.poll(async () => {
    const result = await callReportTool(token, "get_report_status", { run_id: runId });
    return result.structuredContent?.status;
  }, { timeout: 35000, interval: 500 }).toBe("awaiting_approval");
}

it("retries a sales page, protects cross-tenant access, and publishes exactly once", async () => {
  const starter = await provisionOAuthAccessToken();
  const outsider = await provisionOAuthAccessToken();
  const { orgId, userId } = starter;

  await forTenant(env.HYPERDRIVE, orgId, async (db) => {
    await db.query("INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 'A', 'A')", [orgId]);
    await db.query(
      "INSERT INTO sales.products (org_id, product_id, category_id, name, current_price) VALUES ($1, 'P', 'A', 'P', 1.25)",
      [orgId],
    );
    await db.query(
      "INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 'C', 'C', 'fixture@example.test', 'Karachi')",
      [orgId],
    );
    await db.query(
      `INSERT INTO sales.orders (org_id, order_id, customer_id, order_date)
       SELECT $1, i::text, 'C', DATE '2026-01-01' FROM generate_series(1, 501) i`, [orgId],
    );
    await db.query(
      `INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT org_id, order_id, 'P', 2, 1.25 FROM sales.orders WHERE org_id = $1`, [orgId],
    );
  });

  await using workflow = await introspectWorkflow(env.SALES_REPORT);
  await workflow.modifyAll(async (m) => {
    await m.disableRetryDelays();
    await m.mockStepError({ name: "Read sales page 1" }, new Error("Transient Neon failure"), 1);
  });
  const started = await callReportTool(starter.accessToken, "start_sales_report", { year: 2026 });
  expect(started.isError).toBeFalsy();
  const { run_id } = started.structuredContent;
  expect(run_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(started.content[0].text).toContain(run_id);
  const [instance] = await workflow.get();
  await waitForApproval(starter.accessToken, run_id);

  for (const name of ["get_report_status", "approve_report"]) {
    expect((await callReportTool(outsider.accessToken, name, { run_id })).isError).toBe(true);
  }
  const waiting = await callReportTool(starter.accessToken, "get_report_status", { run_id });
  expect(waiting.structuredContent).toMatchObject({ status: "awaiting_approval", report: null });
  expect(waiting.content[0].text).toContain(run_id);
  expect(waiting.content[0].text).toContain("awaiting_approval");
  const approved = await callReportTool(starter.accessToken, "approve_report", { run_id });
  expect(approved.isError).toBeFalsy();
  expect(approved.structuredContent.run_id).toBe(run_id);
  expect(approved.content[0].text).toContain(run_id);
  await instance.waitForStatus("complete");

  const readPublishedRow = () => forTenant(env.HYPERDRIVE, orgId, async (db) =>
    (await db.query(
      "SELECT status, published_at FROM sales.reports WHERE org_id = $1 AND run_id = $2", [orgId, run_id],
    )).rows[0]);
  const published = await readPublishedRow();
  expect(published).toMatchObject({ status: "published", published_at: expect.any(Date) });
  await publishReport(env, { orgId, userId, tier: "shared", databaseBindingName: "HYPERDRIVE" },
    run_id, { run_id, orgId, userId, requestId: crypto.randomUUID() });
  expect(await readPublishedRow()).toEqual(published);
  const result = await callReportTool(starter.accessToken, "get_report_status", { run_id });
  expect(result.content[0].text).toContain(JSON.stringify(result.structuredContent.report));
  expect(result.structuredContent)
    .toMatchObject({
      status: "published",
      report: {
        revenue: "1252.50",
        months: [{ key: "2026-01", revenue: "1252.50" }],
        products: [{ key: "P", revenue: "1252.50" }],
        customers: [{ key: "C", revenue: "1252.50" }],
      },
    });
}, 90000);

it.each(["demoted approver", "removed starter"])("refuses publication after a %s", async (lostAuthority) => {
  const starter = await provisionOAuthAccessToken();
  const { orgId, userId, accessToken } = starter;
  await using workflow = await introspectWorkflow(env.SALES_REPORT);
  await workflow.modifyAll(async (m) => {
    await m.mockStepError({ name: "Publish report" }, new Error("Pause before publish"), 3);
  });
  const started = await callReportTool(accessToken, "start_sales_report", { year: 2026 });
  expect(started.isError).toBeFalsy();
  const { run_id } = started.structuredContent;
  const [instance] = await workflow.get();
  await waitForApproval(accessToken, run_id);
  expect((await callReportTool(accessToken, "approve_report", { run_id })).isError).toBeFalsy();

  const membership = lostAuthority === "demoted approver"
    ? "UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?"
    : "DELETE FROM member WHERE userId = ? AND organizationId = ?";
  await env.AUTH_DB.prepare(membership).bind(userId, orgId).run();

  await instance.waitForStatus("complete");
  const row = await forTenant(env.HYPERDRIVE, orgId, async (db) => (await db.query(
    "SELECT status, reason, published_at FROM sales.reports WHERE org_id = $1 AND run_id = $2",
    [orgId, run_id],
  )).rows[0]);
  expect(row).toEqual({
    status: "refused",
    reason: lostAuthority === "demoted approver"
      ? "The approver is no longer a company admin."
      : "The starter is no longer a company member.",
    published_at: null,
  });
}, 90000);
