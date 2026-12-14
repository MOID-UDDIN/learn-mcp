import { env } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY, CLIENT_INFO_META_KEY, PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { TASKS_EXTENSION_ID_V2 } from "@modelcontextprotocol/ext-tasks/core/v2";
import { expect, it } from "vitest";
import { BASE_URL, fetchWithFixtureConfirmation, provisionOAuthAccessToken } from "./helpers/oauth-test-helper";
import { forTenant } from "../src/db";

async function rpc(token: string, method: string, params: Record<string, unknown>, supportsTasks = true) {
  const response = await fetchWithFixtureConfirmation(new Request(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      Host: new URL(BASE_URL).host,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(typeof params.name === "string" ? { "Mcp-Name": params.name } :
        typeof params.taskId === "string" ? { "Mcp-Name": params.taskId } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {
      ...params,
      _meta: {
        [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
        [CLIENT_INFO_META_KEY]: { name: "vitest-tasks", version: "1.0.0" },
        [CLIENT_CAPABILITIES_META_KEY]: supportsTasks ? { extensions: { [TASKS_EXTENSION_ID_V2]: {} } } : {},
      },
    } }),
  }));
  const body = await response.text();
  return { status: response.status,
    ...JSON.parse(body.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? body) };
}

const confirm = { "confirm-report-range": { action: "accept", content: { confirmed: true } } };

async function start(token: string, through_year = 2025) {
  const response = await rpc(token, "tools/call", {
    name: "generate_sales_report", arguments: { year: 2025, through_year },
  });
  expect(response).toMatchObject({ result: { resultType: "task", status: "working", taskId: expect.any(String) } });
  return response.result.taskId as string;
}

async function waitForTask(token: string, taskId: string, status: string) {
  await expect.poll(async () => (await rpc(token, "tasks/get", { taskId })).result?.status,
    { timeout: 35000, interval: 500 }).toBe(status);
}

it("negotiates Tasks and publishes only after starter confirmation and admin approval", async () => {
  const { accessToken } = await provisionOAuthAccessToken();
  const discovery = await rpc(accessToken, "server/discover", {});
  expect(discovery.result.capabilities.extensions[TASKS_EXTENSION_ID_V2]).toEqual({});
  const unsupported = await rpc(accessToken, "tools/call", {
    name: "generate_sales_report", arguments: { year: 2025 },
  }, false);
  expect(unsupported.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("start_sales_report") }] });
  const taskId = await start(accessToken, 2026);
  await waitForTask(accessToken, taskId, "input_required");
  const waiting = await rpc(accessToken, "tasks/get", { taskId });
  expect(waiting.result.inputRequests["confirm-report-range"]).toMatchObject({
    method: "elicitation/create", params: { message: expect.stringContaining("2-year") },
  });
  expect((await rpc(accessToken, "tasks/update", { taskId, inputResponses: confirm })).result.resultType).toBe("complete");
  await expect.poll(async () => (await rpc(accessToken, "tools/call", {
    name: "get_report_status", arguments: { run_id: taskId },
  })).result?.structuredContent?.status, { timeout: 35000, interval: 500 }).toBe("awaiting_approval");
  expect((await rpc(accessToken, "tools/call", { name: "approve_report", arguments: { run_id: taskId } })).result.isError).toBeFalsy();
  await waitForTask(accessToken, taskId, "completed");
  expect((await rpc(accessToken, "tasks/get", { taskId })).result.result).toMatchObject({
    content: [{ type: "text", text: expect.stringContaining("Published sales summary") }],
    structuredContent: { run_id: taskId, report: { revenue: "0" } },
  });
}, 90000);

it("refuses other tenants and terminates the cancelled Workflow", async () => {
  const owner = await provisionOAuthAccessToken();
  const outsider = await provisionOAuthAccessToken();
  const taskId = await start(owner.accessToken, 2026);
  await waitForTask(owner.accessToken, taskId, "input_required");
  for (const method of ["tasks/get", "tasks/cancel", "tasks/update"]) {
    const params = method === "tasks/update" ? { taskId, inputResponses: confirm } : { taskId };
    expect((await rpc(outsider.accessToken, method, params)).error).toMatchObject({ code: -32602, message: "Task not found." });
  }
  expect((await rpc(owner.accessToken, "tasks/cancel", { taskId })).result.resultType).toBe("complete");
  await waitForTask(owner.accessToken, taskId, "cancelled");
  await expect.poll(async () => (await (await env.SALES_REPORT.get(taskId)).status()).status,
    { timeout: 10000 }).toBe("terminated");
}, 90000);

it("cancels after membership is removed while awaiting confirmation", async () => {
  const { accessToken, orgId, userId } = await provisionOAuthAccessToken();
  const taskId = await start(accessToken, 2026);
  await waitForTask(accessToken, taskId, "input_required");
  await env.AUTH_DB.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(orgId, userId).run();
  expect((await rpc(accessToken, "tasks/update", { taskId, inputResponses: confirm })).status).toBe(403);
  const row = await forTenant(env.HYPERDRIVE, orgId, async (db) => (await db.query(
    "SELECT status, reason, summary FROM sales.reports WHERE org_id = $1 AND run_id = $2", [orgId, taskId],
  )).rows[0]);
  expect(row).toEqual({ status: "cancelled", reason: "The starter is no longer a company member.", summary: null });
}, 90000);
