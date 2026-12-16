import { ReportIdSchema, ReportStatusSchema } from "./contracts/report-status";
import { tracing } from "cloudflare:workers";
import { backgroundSpan, currentTraceparent } from "./telemetry";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { z } from "zod";
import { isAdminRole, verifyUserOrgMembership } from "./auth";
import { forTenantContext, resolveTenantRouting, type TenantHyperdriveEnv } from "./db";
import { createTenantEnvelope, type TenantContext, type TenantEnvelope } from "./tenant";

interface ReportParams {
  traceparent?: string;
  envelope: TenantEnvelope;
  year: number;
  throughYear?: number;
}

interface ReportEnv extends TenantHyperdriveEnv {
  AUTH_DB: D1Database;
  SALES_REPORT: Workflow<ReportParams>;
}

const approvalEvent = "sales-report-approved";
const confirmationEvent = "sales-report-confirmed";
const pageSize = 500;
const maxPages = 900;
const retry = { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" } } as const;

const ApprovalSchema = ReportIdSchema.extend({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.uuid(),
});
type ReportStatus = z.infer<typeof ReportStatusSchema>["status"];
type ReportAccess = Pick<TenantContext, "orgId" | "userId" | "tier" | "databaseBindingName">;
type Approval = z.infer<typeof ApprovalSchema>;

const currentSteps: Record<ReportStatus, string> = {
  queued: "Reserve report",
  input_required: "Wait for starter confirmation",
  cancelled: "Report cancelled",
  reading: "Read sales pages",
  summarizing: "Compute sales totals",
  awaiting_approval: "Wait for manager approval",
  published: "Publish report",
  refused: "Check live authority",
  expired: "Wait for manager approval",
  failed: "Workflow failed",
};

export async function startSalesReport(env: ReportEnv, ctx: ReportAccess, year: number, throughYear?: number) {
  const envelope = createTenantEnvelope(ctx);
  const runId = envelope.requestId;
  await forTenantContext(env, ctx, async (db) => {
    await db.query(
      "INSERT INTO sales.reports (org_id, run_id, user_id, report_year, through_year) VALUES ($1, $2, $3, $4, $5)",
      [ctx.orgId, runId, ctx.userId, year, throughYear ?? null],
    );
  });
  try {
    await tracing.enterSpan("workflow.sales_report.create", () =>
      env.SALES_REPORT.create({
        id: runId,
        params: { envelope, year, throughYear, traceparent: currentTraceparent() },
      }));
  } catch {
    // Creation may have succeeded even if its response was lost. Check the instance
    // before reporting failure, and leave ownership intact for any in-flight run.
    const status = await env.SALES_REPORT.get(runId)
      .then((instance) => instance.status()).catch(() => null);
    if (!status || status.status === "unknown") {
      if (throughYear !== undefined) throw new Error("Could not confirm task launch.");
      return {
        run_id: runId,
        message: `Could not confirm launch for run ${runId}. Use get_report_status with run_id ${runId} before retrying.`,
      };
    }
  }
  return { run_id: runId, message: `Report started. Use get_report_status with run_id ${runId}.` };
}

export async function getSalesReportStatus(env: ReportEnv, ctx: ReportAccess, runId: string) {
  const row = await forTenantContext(env, ctx, async (db) => {
    const result = await db.query(
      `SELECT run_id::text, report_year AS year, through_year, status, reason,
              created_at, updated_at,
              CASE WHEN status = 'published' THEN jsonb_build_object(
                'revenue', summary->'revenue',
                'months', summary->'months',
                'products', jsonb_path_query_array(summary, '$.products[0 to 4]'),
                'customers', jsonb_path_query_array(summary, '$.customers[0 to 4]')
              ) END AS report
       FROM sales.reports WHERE org_id = $1 AND run_id = $2 AND user_id = $3`,
      [ctx.orgId, runId, ctx.userId],
    );
    return result.rows[0];
  });
  if (!row) return null;
  const status = ReportStatusSchema.shape.status.parse(row.status);
  return {
    ...ReportStatusSchema.parse({ ...row, current_step: currentSteps[status] }),
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

export async function cancelSalesReport(env: ReportEnv, ctx: ReportAccess, runId: string, reason: string) {
  const status = await getSalesReportStatus(env, ctx, runId);
  if (status?.through_year == null) return false;
  if (["queued", "input_required", "reading", "summarizing", "awaiting_approval"].includes(status.status)) {
    await transition(env, ctx, runId,
      ["queued", "input_required", "reading", "summarizing", "awaiting_approval"], "cancelled", reason);
  }
  const saved = await getSalesReportStatus(env, ctx, runId);
  if (saved?.status === "cancelled") {
    const instance = await env.SALES_REPORT.get(runId);
    const workflow = await instance.status();
    if (!["terminated", "complete", "errored"].includes(workflow.status)) {
      try {
        await instance.terminate();
      } catch (error) {
        if (!["terminated", "complete", "errored"].includes((await instance.status()).status)) throw error;
      }
    }
  }
  return true;
}

export async function cancelRemovedStarter(env: ReportEnv, ctx: ReportAccess, runId: string) {
  if ((await getSalesReportStatus(env, ctx, runId))?.status === "input_required") {
    await cancelSalesReport(env, ctx, runId, "The starter is no longer a company member.");
  }
}

export async function confirmSalesReport(env: ReportEnv, ctx: ReportAccess, runId: string, accepted: boolean) {
  const status = await getSalesReportStatus(env, ctx, runId);
  if (status?.through_year == null) return false;
  if (status.status !== "input_required") return true;
  if (!await verifyUserOrgMembership(env.AUTH_DB, ctx.userId, ctx.orgId)) {
    return cancelSalesReport(env, ctx, runId, "The starter is no longer a company member.");
  }
  if (!accepted) return cancelSalesReport(env, ctx, runId, "The starter declined or dismissed confirmation.");
  await (await env.SALES_REPORT.get(runId)).sendEvent({
    type: confirmationEvent,
    payload: { ...createTenantEnvelope(ctx), run_id: runId },
  });
  return true;
}

export async function approveSalesReport(
  env: ReportEnv, ctx: TenantContext, runId: string,
): Promise<string | null> {
  if (!isAdminRole(ctx.role)) return "A company admin must approve this report.";
  const row = await forTenantContext(env, ctx, async (db) => {
    const result = await db.query<{ status: ReportStatus }>(
      "SELECT status FROM sales.reports WHERE org_id = $1 AND run_id = $2",
      [ctx.orgId, runId],
    );
    return result.rows[0];
  });
  if (!row) return "Report not found in your company.";
  if (row.status !== "awaiting_approval") return "This report is not waiting for approval.";
  const instance = await env.SALES_REPORT.get(runId);
  const membership = await verifyUserOrgMembership(env.AUTH_DB, ctx.userId, ctx.orgId);
  if (!membership || !isAdminRole(membership.role)) return "Your admin access has been revoked.";
  await instance.sendEvent({
    type: approvalEvent,
    payload: { ...createTenantEnvelope(ctx), run_id: runId },
  });
  return null;
}

interface PageCursor {
  date: string;
  order_id: string;
  product_id: string;
}

async function readPage(
  env: ReportEnv, ctx: ReportAccess, runId: string, year: number,
  page: number, cursor: PageCursor | null,
  throughYear = year,
) {
  return forTenantContext(env, ctx, async (db) => {
    const locked = await db.query<{ last_page: number; next_cursor: PageCursor | null }>(
      `SELECT last_page, next_cursor FROM sales.reports
       WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND status = 'reading' FOR UPDATE`,
      [ctx.orgId, runId, ctx.userId],
    );
    const progress = locked.rows[0];
    if (!progress) throw new Error("The report is no longer reading sales.");
    if (progress.last_page === page) return progress.next_cursor;

    if (!await verifyUserOrgMembership(env.AUTH_DB, ctx.userId, ctx.orgId)) {
      await db.query(
        `UPDATE sales.reports SET status = 'refused', reason = 'The starter is no longer a company member.'
         WHERE org_id = $1 AND run_id = $2 AND user_id = $3`,
        [ctx.orgId, runId, ctx.userId],
      );
      return null;
    }

    const saved = await db.query<PageCursor>(
      `WITH saved AS (
        INSERT INTO sales.report_lines (org_id, run_id, order_id, product_id, customer_id, order_date, revenue)
        SELECT o.org_id, $2, o.order_id, i.product_id, o.customer_id, o.order_date,
               i.quantity * i.unit_price
        FROM sales.orders o
        JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
        WHERE o.org_id = $1
          AND o.order_date >= make_date($3, 1, 1) AND o.order_date < make_date($8 + 1, 1, 1)
          AND ($4::date IS NULL OR (o.order_date, o.order_id, i.product_id) > ($4::date, $5, $6))
        ORDER BY o.order_date, o.order_id, i.product_id LIMIT $7
        ON CONFLICT DO NOTHING
        RETURNING order_date, order_id, product_id
      )
      SELECT order_date::text AS date, order_id, product_id FROM saved
      ORDER BY order_date DESC, order_id DESC, product_id DESC LIMIT 1`,
      [ctx.orgId, runId, year, cursor?.date ?? null, cursor?.order_id ?? null,
        cursor?.product_id ?? null, pageSize, throughYear],
    );
    const next = saved.rows[0] ?? null;
    await db.query(
      `UPDATE sales.reports SET last_page = $4, next_cursor = $5
       WHERE org_id = $1 AND run_id = $2 AND user_id = $3`,
      [ctx.orgId, runId, ctx.userId, page, next],
    );
    return next;
  });
}

async function summarizeReport(env: ReportEnv, ctx: ReportAccess, runId: string) {
  await forTenantContext(env, ctx, async (db) => {
    const member = await verifyUserOrgMembership(env.AUTH_DB, ctx.userId, ctx.orgId);
    if (!member) {
      await db.query(
        `UPDATE sales.reports SET status = 'refused', reason = 'The starter is no longer a company member.'
         WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND status = 'summarizing'`,
        [ctx.orgId, runId, ctx.userId],
      );
      return;
    }
    await db.query(
      `WITH facts AS (
         SELECT to_char(order_date, 'YYYY-MM') AS month, product_id, customer_id, revenue
         FROM sales.report_lines WHERE org_id = $1 AND run_id = $2
       ), totals AS (
         SELECT month, product_id, customer_id, SUM(revenue) AS revenue
         FROM facts GROUP BY GROUPING SETS ((), (month), (product_id), (customer_id))
       )
       UPDATE sales.reports SET status = 'awaiting_approval', summary = jsonb_build_object(
         'revenue', (SELECT COALESCE(revenue, 0)::text FROM totals
                     WHERE month IS NULL AND product_id IS NULL AND customer_id IS NULL),
         'months', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', month, 'revenue', revenue::text)
                                     ORDER BY month) FROM totals WHERE month IS NOT NULL), '[]'::jsonb),
         'products', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', product_id, 'revenue', revenue::text)
                                       ORDER BY revenue DESC, product_id) FROM totals WHERE product_id IS NOT NULL), '[]'::jsonb),
         'customers', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', customer_id, 'revenue', revenue::text)
                                        ORDER BY revenue DESC, customer_id) FROM totals WHERE customer_id IS NOT NULL), '[]'::jsonb)
       ) WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND status = 'summarizing'`,
      [ctx.orgId, runId, ctx.userId],
    );
  });
}

export async function publishReport(env: ReportEnv, ctx: ReportAccess, runId: string, approval: Approval) {
  if (approval.orgId !== ctx.orgId || approval.run_id !== runId) {
    await transition(env, ctx, runId, ["awaiting_approval"], "refused", "Approval did not match this report.");
    return;
  }
  await forTenantContext(env, ctx, async (db) => {
    const lock = await db.query(
      `SELECT 1 FROM sales.reports
       WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND status = 'awaiting_approval' FOR UPDATE`,
      [ctx.orgId, runId, ctx.userId],
    );
    if (!lock.rowCount) return;

    const [starter, approver, subRes] = await Promise.all([
      verifyUserOrgMembership(env.AUTH_DB, ctx.userId, ctx.orgId),
      verifyUserOrgMembership(env.AUTH_DB, approval.userId, ctx.orgId),
      db.query<{ status: string }>(
        `SELECT status FROM sales.company_subscriptions WHERE org_id = $1 LIMIT 1`,
        [ctx.orgId],
      ),
    ]);
    const subStatus = subRes.rows[0]?.status ?? "active";
    let reason = null;
    if (!starter) reason = "The starter is no longer a company member.";
    else if (!approver || !isAdminRole(approver.role)) reason = "The approver is no longer a company admin.";
    else if (subStatus === "canceled" || subStatus === "past_due") {
      reason = "Company subscription was canceled or became past due before report publication.";
    }

    await db.query(
      `UPDATE sales.reports SET status = $4, reason = $5, approver_id = $6,
              published_at = CASE WHEN $4 = 'published' THEN now() END
       WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND status = 'awaiting_approval'`,
      [ctx.orgId, runId, ctx.userId, reason ? "refused" : "published", reason, approval.userId],
    );
  });
}

async function transition(
  env: ReportEnv, ctx: ReportAccess, runId: string,
  from: ReportStatus[], to: ReportStatus, reason: string | null = null,
) {
  return forTenantContext(env, ctx, async (db) => {
    const result = await db.query<{ status: ReportStatus }>(
      `UPDATE sales.reports SET status = $4, reason = $5
       WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND (status = ANY($6::text[]) OR status = $4)
       RETURNING status`,
      [ctx.orgId, runId, ctx.userId, to, reason, from],
    );
    return result.rows[0]?.status === to;
  });
}

export class GenerateSalesReport extends WorkflowEntrypoint<ReportEnv, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    const { envelope, year, throughYear = year } = event.payload;
    const runId = event.instanceId;
    if (runId !== envelope.requestId) throw new Error("Report run ID does not match its tenant envelope.");

    const ctx = await step.do("Resolve report tenant", retry, () =>
      backgroundSpan("workflow.sales_report.resolve_tenant", [event.payload.traceparent], async () => ({
      ...envelope,
      ...await resolveTenantRouting(this.env.HYPERDRIVE, envelope.orgId),
    })));
    let phase = "Start reading sales";
    try {
      if (throughYear > year) {
        const waiting = await step.do("Request starter confirmation", retry, () =>
          transition(this.env, ctx, runId, ["queued"], "input_required"));
        if (!waiting) return;
        let answer: unknown;
        try {
          answer = (await step.waitForEvent<Approval>("Wait for starter confirmation", {
            type: confirmationEvent, timeout: "24 hours",
          })).payload;
        } catch {
          await step.do("Record confirmation timeout", retry, async () => {
            const member = await verifyUserOrgMembership(this.env.AUTH_DB, ctx.userId, ctx.orgId);
            await transition(this.env, ctx, runId, ["input_required"], "cancelled",
              member ? "No confirmation arrived within 24 hours." : "The starter is no longer a company member.");
          });
          return;
        }
        const confirmation = ApprovalSchema.safeParse(answer);
        if (!confirmation.success || confirmation.data.run_id !== runId ||
            confirmation.data.orgId !== ctx.orgId || confirmation.data.userId !== ctx.userId) {
          await step.do("Reject mismatched confirmation", retry, () =>
            transition(this.env, ctx, runId, ["input_required"], "cancelled", "Invalid starter confirmation."));
          return;
        }
      }
      const started = await step.do(phase, retry, async () => {
        const member = await verifyUserOrgMembership(this.env.AUTH_DB, ctx.userId, ctx.orgId);
        if (!member) {
          await transition(this.env, ctx, runId, ["queued", "input_required"],
            throughYear > year ? "cancelled" : "refused", "The starter is no longer a company member.");
          return false;
        }
        const subAllowed = await forTenantContext(this.env, ctx, async (db) => {
          const res = await db.query<{ status: string }>(
            `SELECT status FROM sales.company_subscriptions WHERE org_id = $1 LIMIT 1`,
            [ctx.orgId],
          );
          const status = res.rows[0]?.status ?? "active";
          return status === "active" || status === "trialing";
        });
        if (!subAllowed) {
          await transition(this.env, ctx, runId, ["queued", "input_required"],
            "cancelled", "Company subscription was canceled before the report started.");
          return false;
        }
        return transition(this.env, ctx, runId, ["queued", "input_required"], "reading");
      });
      if (!started) return;

      let cursor: PageCursor | null = null;
      for (let page = 1; page <= maxPages; page++) {
        phase = `Read sales page ${page}`;
        const after: PageCursor | null = cursor;
        cursor = await step.do(phase, retry, (): Promise<PageCursor | null> =>
          readPage(this.env, ctx, runId, year, page, after, throughYear));
        if (!cursor) break;
      }
      if (cursor) throw new Error("Report page limit reached.");

      phase = "Prepare sales summary";
      if (!await step.do(phase, retry, () =>
        transition(this.env, ctx, runId, ["reading"], "summarizing"))) return;

      phase = "Compute sales totals";
      const waiting = await step.do(phase, retry, async () => {
        await summarizeReport(this.env, ctx, runId);
        const status = await getSalesReportStatus(this.env, ctx, runId);
        return status?.status === "awaiting_approval";
      });
      if (!waiting) return;

      phase = "Wait for manager approval";
      let payload: unknown;
      try {
        const approval = await step.waitForEvent<Approval>(phase, { type: approvalEvent, timeout: "24 hours" });
        payload = approval.payload;
      } catch {
        await step.do("Record approval timeout", retry, () =>
          transition(this.env, ctx, runId, ["awaiting_approval"], "expired", "No approval arrived within 24 hours."));
        return;
      }

      phase = "Publish report";
      await step.do(phase, retry, async () => {
        const approval = ApprovalSchema.safeParse(payload);
        if (!approval.success) {
          await transition(this.env, ctx, runId, ["awaiting_approval"], "refused", "Invalid approval event.");
          return;
        }
        await publishReport(this.env, ctx, runId, approval.data);
      });
    } catch (error) {
      await step.do("Record report failure", retry, () =>
        transition(this.env, ctx, runId, ["queued", "input_required", "reading", "summarizing", "awaiting_approval"],
          "failed", `${phase} failed after retries. Start a new report or contact support if it repeats.`));
      throw error;
    }
  }
}
