import {
  CreateTaskResultV2Schema, DetailedTaskV2Schema, hasTaskClientCapabilityV2,
  TASKS_EXTENSION_ID_V2,
} from "@modelcontextprotocol/ext-tasks/core/v2";
import { isInputRequiredResult, ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { cancelSalesReport, confirmSalesReport, getSalesReportStatus } from "./reports";
import { confirmationFields, requireConfirmation } from "./confirmation";
import { getPlanAndUsage } from "./billing";

type ReportEnv = Parameters<typeof getSalesReportStatus>[0] & Pick<Env, "COMPANY_BILLING">;
type ReportAuth = Parameters<typeof getSalesReportStatus>[1] & { scopes: ReadonlySet<string> };
type ReportStatus = NonNullable<Awaited<ReturnType<typeof getSalesReportStatus>>>;

const taskId = z.object({ taskId: z.uuid() });
const confirmation = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.object({ confirmed: z.boolean() }).optional(),
});
const update = taskId.extend({ inputResponses: z.record(z.string(), z.unknown()).optional() });
const confirmationKey = "confirm-report-range";

export const TASK_STATUS_URI = "ui://stockroom/task-status.html";
export const supportsTasks = (envelope: unknown) => hasTaskClientCapabilityV2({ _meta: envelope });

export function reportText(status: ReportStatus) {
  const years = status.through_year && status.through_year !== status.year
    ? `${status.year}–${status.through_year}` : status.year;
  const lines = [`Report run ${status.run_id} (${years}): ${status.status}. Current step: ${status.current_step}.`];
  if (status.reason) lines.push(status.reason);
  if (status.report) lines.push(`Published sales summary: ${JSON.stringify(status.report)}`);
  return lines.join("\n");
}

function taskFields(report: ReportStatus) {
  return {
    taskId: report.run_id, createdAt: report.created_at, lastUpdatedAt: report.updated_at,
    ttlMs: null, pollIntervalMs: 5000, statusMessage: report.reason ?? report.current_step,
  };
}

export function taskHandle(report: ReportStatus) {
  return CreateTaskResultV2Schema.parse({ ...taskFields(report), resultType: "task", status: "working" });
}

export async function readTask(env: ReportEnv, auth: ReportAuth, id: string) {
  const report = await getSalesReportStatus(env, auth, id);
  if (report?.through_year == null) throw new ProtocolError(-32602, "Task not found.");
  const workflow = await (await env.SALES_REPORT.get(id)).status();
  const fields = taskFields(report);
  if (report.status === "published") {
    return DetailedTaskV2Schema.parse({ ...fields, status: "completed", result: {
      content: [{ type: "text", text: reportText(report) }], structuredContent: report,
    } });
  }
  if (report.status === "cancelled" || workflow.status === "terminated") {
    return DetailedTaskV2Schema.parse({ ...fields, status: "cancelled" });
  }
  if (workflow.status === "errored" || ["refused", "expired", "failed"].includes(report.status)) {
    return DetailedTaskV2Schema.parse({ ...fields, status: "failed",
      error: { code: -32603, message: report.reason ?? "The report Workflow failed." } });
  }
  if (report.status === "input_required") {
    const { subscription, usage } = await getPlanAndUsage(env, auth);
    const remainingReports = Math.max(0, subscription.plan.monthlyReports - usage.reports);
    return DetailedTaskV2Schema.parse({ ...fields, status: "input_required", inputRequests: {
      [confirmationKey]: { method: "elicitation/create", params: {
        mode: "form",
        message: `Generate a ${report.through_year - report.year + 1}-year sales report covering ${report.year}–${report.through_year}? (Costs 1 monthly report; ${remainingReports} of ${subscription.plan.monthlyReports} monthly reports remaining.)`,
        requestedSchema: { type: "object", required: ["confirmed"],
          properties: { confirmed: { type: "boolean", title: "Confirm report range" } } },
      } },
    } });
  }
  return DetailedTaskV2Schema.parse({ ...fields, status: "working" });
}

export function attachReportTasks(server: McpServer, env: Env, auth: ReportAuth,
  consumeWrite: () => Promise<boolean>) {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION_ID_V2]: {} } });
  async function requireWrite() {
    if (!auth.scopes.has("sales:write")) throw new ProtocolError(-32003, "Missing sales:write scope.");
    if (!await consumeWrite()) throw new ProtocolError(-32000, "Write limit reached. Retry in a minute.");
  }
  server.server.setRequestHandler("tasks/get", { params: taskId }, ({ taskId }) => readTask(env, auth, taskId));
  server.server.setRequestHandler("tasks/cancel", { params: taskId.extend(confirmationFields).strict() }, async ({ taskId, ...fallback }, ctx) => {
    await requireWrite();
    const task = await readTask(env, auth, taskId);
    const approval = await requireConfirmation(env, auth, ctx, "tasks/cancel", [taskId, task.status],
      `Cancel the pending sales report ${taskId}.`, "CANCEL", fallback);
    if (approval) {
      if (isInputRequiredResult(approval)) return approval;
      const content = approval.content[0];
      throw new ProtocolError(-32602, content?.type === "text" ? content.text : "Confirmation refused.");
    }
    if (!await cancelSalesReport(env, auth, taskId, "Cancelled by the starter.")) {
      throw new ProtocolError(-32602, "Task not found.");
    }
    return {};
  });
  server.server.setRequestHandler("tasks/update", { params: update }, async ({ taskId, inputResponses }, ctx) => {
    await requireWrite();
    const task = await readTask(env, auth, taskId);
    const responses = inputResponses ?? ctx.mcpReq.inputResponses ?? {};
    if (task.status !== "input_required" || !Object.hasOwn(responses, confirmationKey)) return {};
    const answer = confirmation.safeParse(responses[confirmationKey]);
    if (!answer.success || (answer.data.action === "accept" && !answer.data.content)) {
      throw new ProtocolError(-32602, "Invalid report confirmation.");
    }
    await confirmSalesReport(env, auth, taskId,
      answer.data.action === "accept" && answer.data.content?.confirmed === true);
    return {};
  });
}
