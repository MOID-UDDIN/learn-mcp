import { tracing } from "cloudflare:workers";
import { backgroundSpan, currentTraceparent, producerTrace } from "./telemetry";
/**
 * src/imports.ts — Bulk order CSV import producer, idempotent queue consumer,
 * DLQ handler, and import status reader.
 *
 * Security & multi-tenancy invariants:
 * - Tenant identity (orgId, userId) comes ONLY from the verified OAuth token
 *   and is carried in the TenantEnvelope. CSV columns never supply org_id.
 * - Consumers re-verify live D1 membership and role before writing any rows.
 *   If the user was removed or demoted mid-import, the import is marked
 *   'refused' with a clear reason and remaining batches are not written.
 * - Every Neon write runs inside forTenant() (transaction-local app.tenant_id
 *   with FORCE RLS) AND includes explicit WHERE org_id = $1 filters.
 * - At-least-once delivery is safe: rows are keyed by (org_id, import_id, row_number)
 *   and orders use deterministic IDs (ORD-IMP-<importId>-<rowNumber>).
 */

import type { Client } from "pg";
import { canImportOrdersRole, verifyUserOrgMembership } from "./auth";
import {
  forTenant,
  forTenantContext,
  resolveTenantRouting,
  selectHyperdriveForTenant,
  type TenantHyperdriveEnv,
} from "./db";
import { createTenantEnvelope, type TenantContext, type TenantEnvelope } from "./tenant";
import { z } from "zod";

export const MAX_IMPORT_CSV_BYTES = 100_000;
export const MAX_IMPORT_CSV_ROWS = 1_000;
export const IMPORT_BATCH_SIZE = 50;
export const MAX_FAILED_ROWS_IN_STATUS = 20;

const REQUIRED_CSV_COLUMNS = ["customer_id", "order_date", "product_id", "quantity"] as const;

export interface ImportBatchRow {
  rowNumber: number;
  customer_id: string;
  order_date: string;
  product_id: string;
  quantity: string;
}

export interface OrderImportQueueMessage {
  traceparent?: string;
  envelope: TenantEnvelope;
  importId: string;
  batchIndex: number;
  rows: ImportBatchRow[];
}

export interface ImportEnv extends TenantHyperdriveEnv {
  AUTH_DB: D1Database;
  ORDER_IMPORTS_QUEUE: Queue<OrderImportQueueMessage>;
}

export interface ParsedCsvResult {
  ok: true;
  rows: ImportBatchRow[];
}

export interface ParsedCsvError {
  ok: false;
  error: string;
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        fields.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
  }
  fields.push(current.trim());
  return fields;
}

export function parseOrderImportCsv(csvText: string): ParsedCsvResult | ParsedCsvError {
  const cleaned = csvText.replace(/^\uFEFF/, "");
  const byteLength = new TextEncoder().encode(cleaned).byteLength;
  if (byteLength === 0) {
    return { ok: false, error: "CSV input is empty. Provide a header row and at least one order row." };
  }
  if (byteLength > MAX_IMPORT_CSV_BYTES) {
    return {
      ok: false,
      error:
        `CSV exceeds the ${MAX_IMPORT_CSV_BYTES.toLocaleString()} byte limit (received ${byteLength.toLocaleString()} bytes). ` +
        `Split the file into smaller chunks for now; direct file uploads without context limits will use the MCP File Uploads extension.`,
    };
  }

  const rawLines = cleaned.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (rawLines.length < 2) {
    return {
      ok: false,
      error: "CSV must include a header row (customer_id,order_date,product_id,quantity) and at least one data row.",
    };
  }

  const headerFields = parseCsvLine(rawLines[0]!).map((h) => h.toLowerCase());
  const columnIndex = new Map<string, number>();
  for (let i = 0; i < headerFields.length; i++) {
    const col = headerFields[i]!;
    if (col && !columnIndex.has(col)) {
      columnIndex.set(col, i);
    }
  }

  const missingColumns = REQUIRED_CSV_COLUMNS.filter((col) => !columnIndex.has(col));
  if (missingColumns.length > 0) {
    return {
      ok: false,
      error:
        `Invalid CSV header: missing required column(s): ${missingColumns.join(", ")}. ` +
        `Expected header: ${REQUIRED_CSV_COLUMNS.join(",")}.`,
    };
  }

  const dataLines = rawLines.slice(1);
  if (dataLines.length > MAX_IMPORT_CSV_ROWS) {
    return {
      ok: false,
      error:
        `CSV exceeds the ${MAX_IMPORT_CSV_ROWS.toLocaleString()} row limit (received ${dataLines.length.toLocaleString()} rows). ` +
        `Split the import into smaller files.`,
    };
  }

  const custIdx = columnIndex.get("customer_id")!;
  const dateIdx = columnIndex.get("order_date")!;
  const prodIdx = columnIndex.get("product_id")!;
  const qtyIdx = columnIndex.get("quantity")!;

  const rows: ImportBatchRow[] = dataLines.map((line, idx) => {
    const cols = parseCsvLine(line);
    return {
      rowNumber: idx + 1,
      customer_id: cols[custIdx] ?? "",
      order_date: cols[dateIdx] ?? "",
      product_id: cols[prodIdx] ?? "",
      quantity: cols[qtyIdx] ?? "",
    };
  });

  return { ok: true, rows };
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m! - 1 &&
    dt.getUTCDate() === d
  );
}

export async function enqueueOrderImport(
  env: ImportEnv,
  auth: TenantContext,
  rows: ImportBatchRow[],
): Promise<{
  import_id: string;
  status: "queued";
  total_rows: number;
  batch_count: number;
}> {
  const importId = `IMP-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
  const envelope = createTenantEnvelope(auth);

  await forTenantContext(env, auth, async (c) => {
    await c.query(
      `INSERT INTO sales.imports (import_id, org_id, user_id, status, total_rows)
       VALUES ($1, $2, $3, 'queued', $4)`,
      [importId, auth.orgId, auth.userId, rows.length],
    );
  });

  const messages: Array<{ body: OrderImportQueueMessage }> = [];
  for (let i = 0; i < rows.length; i += IMPORT_BATCH_SIZE) {
    messages.push({
      body: {
        envelope,
        importId,
        batchIndex: Math.floor(i / IMPORT_BATCH_SIZE),
        rows: rows.slice(i, i + IMPORT_BATCH_SIZE),
      },
    });
  }

  // Cloudflare Queues sendBatch accepts up to 100 messages per call.
  for (let i = 0; i < messages.length; i += 100) {
    await tracing.enterSpan("queue.order_imports.send", () => {
      const traceparent = currentTraceparent();
      return env.ORDER_IMPORTS_QUEUE.sendBatch(
        messages.slice(i, i + 100).map(({ body }) => ({ body: { ...body, traceparent } })),
      );
    });
  }

  return {
    import_id: importId,
    status: "queued",
    total_rows: rows.length,
    batch_count: messages.length,
  };
}

export interface ImportStatusResult {
  import_id: string;
  status: string;
  status_reason: string | null;
  total_rows: number;
  rows_done: number;
  rows_failed: number;
  is_finished: boolean;
  failed_rows_sample: Array<{ row_number: number; reason: string }>;
  failed_rows_truncated: boolean;
  created_at: string;
  finished_at: string | null;
}

export async function getImportStatusForUser(
  env: TenantHyperdriveEnv,
  auth: TenantContext,
  importId: string,
): Promise<ImportStatusResult | null> {
  return forTenantContext(env, auth, async (c) => {
    const headerRes = await c.query<{
      import_id: string;
      status: string;
      status_reason: string | null;
      total_rows: number;
      rows_done: number;
      rows_failed: number;
      created_at: Date | string;
      finished_at: Date | string | null;
    }>(
      `SELECT import_id, status, status_reason, total_rows, rows_done, rows_failed, created_at, finished_at
       FROM sales.imports
       WHERE org_id = $1 AND import_id = $2 AND user_id = $3`,
      [auth.orgId, importId, auth.userId],
    );

    if (headerRes.rows.length === 0) {
      return null;
    }

    const hdr = headerRes.rows[0]!;
    const failedRes = await c.query<{ row_number: number; error_reason: string | null }>(
      `SELECT row_number, error_reason
       FROM sales.import_rows
       WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
       ORDER BY row_number ASC
       LIMIT $3`,
      [auth.orgId, importId, MAX_FAILED_ROWS_IN_STATUS],
    );

    const rowsDone = Number(hdr.rows_done);
    const rowsFailed = Number(hdr.rows_failed);
    const totalRows = Number(hdr.total_rows);
    const isFinished =
      hdr.status === "completed" ||
      hdr.status === "completed_with_errors" ||
      hdr.status === "refused" ||
      hdr.finished_at !== null;

    return {
      import_id: hdr.import_id,
      status: hdr.status,
      status_reason: hdr.status_reason,
      total_rows: totalRows,
      rows_done: rowsDone,
      rows_failed: rowsFailed,
      is_finished: isFinished,
      failed_rows_sample: failedRes.rows.map((r) => ({
        row_number: Number(r.row_number),
        reason: r.error_reason ?? "Unknown error",
      })),
      failed_rows_truncated: rowsFailed > failedRes.rows.length,
      created_at:
        hdr.created_at instanceof Date ? hdr.created_at.toISOString() : String(hdr.created_at),
      finished_at:
        hdr.finished_at === null
          ? null
          : hdr.finished_at instanceof Date
            ? hdr.finished_at.toISOString()
            : String(hdr.finished_at),
    };
  });
}

async function refreshImportSummary(
  c: Client,
  orgId: string,
  importId: string,
): Promise<void> {
  await c.query(
    `WITH counts AS (
       SELECT
         COUNT(*) FILTER (WHERE status = 'succeeded')::int AS done_cnt,
         COUNT(*) FILTER (WHERE status = 'failed')::int    AS fail_cnt
       FROM sales.import_rows
       WHERE org_id = $1 AND import_id = $2
     )
     UPDATE sales.imports i
     SET
       rows_done = counts.done_cnt,
       rows_failed = counts.fail_cnt,
       status = CASE
         WHEN i.status = 'refused' THEN 'refused'
         WHEN counts.done_cnt + counts.fail_cnt >= i.total_rows THEN
           CASE WHEN counts.fail_cnt > 0 THEN 'completed_with_errors' ELSE 'completed' END
         ELSE 'processing'
       END,
       updated_at = now(),
       finished_at = CASE
         WHEN i.status = 'refused' THEN COALESCE(i.finished_at, now())
         WHEN counts.done_cnt + counts.fail_cnt >= i.total_rows THEN COALESCE(i.finished_at, now())
         ELSE i.finished_at
       END
     FROM counts
     WHERE i.org_id = $1 AND i.import_id = $2`,
    [orgId, importId],
  );
}

async function markImportRefused(
  hyperdrive: Hyperdrive,
  orgId: string,
  userId: string,
  importId: string,
  reason: string,
): Promise<void> {
  await forTenant(hyperdrive, orgId, async (c) => {
    await c.query(
      `UPDATE sales.imports
       SET status = 'refused',
           status_reason = $3,
           updated_at = now(),
           finished_at = COALESCE(finished_at, now())
       WHERE org_id = $1 AND import_id = $2 AND user_id = $4`,
      [orgId, importId, reason, userId],
    );
  });
}

const queueMessage = z.strictObject({
  traceparent: producerTrace.optional(),
  envelope: z.strictObject({ orgId: z.string().min(1).max(128), userId: z.string().min(1).max(128), requestId: z.uuid() }),
  importId: z.string().min(1).max(128),
  batchIndex: z.number().int().min(0).max(Math.ceil(MAX_IMPORT_CSV_ROWS / IMPORT_BATCH_SIZE)),
  rows: z.array(z.strictObject({
    rowNumber: z.number().int().min(1).max(MAX_IMPORT_CSV_ROWS),
    customer_id: z.string().max(200), order_date: z.string().max(200),
    product_id: z.string().max(200), quantity: z.string().max(200),
  })).min(1).max(IMPORT_BATCH_SIZE),
});

function isValidEnvelopeMessage(body: unknown): body is OrderImportQueueMessage {
  return queueMessage.safeParse(body).success;
}

export async function handleOrderImportQueue(
  batch: MessageBatch<OrderImportQueueMessage>,
  env: ImportEnv,
): Promise<void> {
  if (batch.queue.endsWith("-dlq")) {
    await handleOrderImportDlqBatch(batch, env);
    return;
  }
  await backgroundSpan("queue.order_imports.consume", batch.messages.map(({ body }) => body?.traceparent),
    () => handleOrderImportMainBatch(batch, env));
}

async function handleOrderImportMainBatch(
  batch: MessageBatch<OrderImportQueueMessage>,
  env: ImportEnv,
): Promise<void> {
  for (const msg of batch.messages) {
    if (!isValidEnvelopeMessage(msg.body)) {
      console.error("[queue] Dropping malformed order import message.");
      msg.ack();
      continue;
    }

    const { envelope, importId, rows } = msg.body;

    try {
      const routing = await resolveTenantRouting(env.HYPERDRIVE, envelope.orgId);
      const hyperdrive = selectHyperdriveForTenant(env, routing);

      // Runtime authority check: re-verify live membership and role in D1 before writing.
      const membership = await verifyUserOrgMembership(env.AUTH_DB, envelope.userId, envelope.orgId);
      if (!membership) {
        await markImportRefused(
          hyperdrive,
          envelope.orgId,
          envelope.userId,
          importId,
          "Refused: user is no longer an active member of this company.",
        );
        msg.ack();
        continue;
      }
      if (!canImportOrdersRole(membership.role)) {
        await markImportRefused(
          hyperdrive,
          envelope.orgId,
          envelope.userId,
          importId,
          `Refused: user role '${membership.role}' is not permitted to import orders.`,
        );
        msg.ack();
        continue;
      }

      await forTenant(hyperdrive, envelope.orgId, async (c) => {
        const subRes = await c.query<{ status: string }>(
          `SELECT status FROM sales.company_subscriptions WHERE org_id = $1 LIMIT 1`,
          [envelope.orgId],
        );
        const subStatus = subRes.rows[0]?.status ?? "active";
        if (subStatus === "canceled" || subStatus === "past_due") {
          await c.query(
            `UPDATE sales.imports SET status = 'refused', status_reason = 'Refused: company subscription was canceled or became past due.',
             updated_at = now(), finished_at = now() WHERE org_id = $1 AND import_id = $2 AND user_id = $3`,
            [envelope.orgId, importId, envelope.userId],
          );
          return;
        }
        const importRes = await c.query<{ status: string }>(
          `SELECT status FROM sales.imports WHERE org_id = $1 AND import_id = $2 AND user_id = $3`,
          [envelope.orgId, importId, envelope.userId],
        );
        if (importRes.rows.length === 0) {
          return;
        }
        if (importRes.rows[0]!.status === "refused") {
          return;
        }

        // Pre-load valid customers and products for this batch under RLS + org_id.
        const customerIds = Array.from(new Set(rows.map((r) => r.customer_id).filter(Boolean)));
        const productIds = Array.from(new Set(rows.map((r) => r.product_id).filter(Boolean)));

        const validCustomers = new Set<string>();
        if (customerIds.length > 0) {
          const custRows = await c.query<{ customer_id: string }>(
            `SELECT customer_id FROM sales.customers WHERE org_id = $1 AND customer_id = ANY($2::text[])`,
            [envelope.orgId, customerIds],
          );
          for (const r of custRows.rows) validCustomers.add(r.customer_id);
        }

        const productPriceMap = new Map<string, string>();
        if (productIds.length > 0) {
          const prodRows = await c.query<{ product_id: string; current_price: string }>(
            `SELECT product_id, current_price FROM sales.products WHERE org_id = $1 AND product_id = ANY($2::text[])`,
            [envelope.orgId, productIds],
          );
          for (const r of prodRows.rows) productPriceMap.set(r.product_id, String(r.current_price));
        }

        for (const row of rows) {
          // Idempotency: if this (org_id, import_id, row_number) was already recorded, skip.
          const existingRow = await c.query<{ row_number: number }>(
            `SELECT row_number FROM sales.import_rows
             WHERE org_id = $1 AND import_id = $2 AND row_number = $3`,
            [envelope.orgId, importId, row.rowNumber],
          );
          if (existingRow.rows.length > 0) {
            continue;
          }

          const current = await verifyUserOrgMembership(env.AUTH_DB, envelope.userId, envelope.orgId);
          if (!current || !canImportOrdersRole(current.role)) {
            await c.query(
              `UPDATE sales.imports SET status = 'refused', status_reason = 'Import permission was removed during processing.',
               updated_at = now(), finished_at = now() WHERE org_id = $1 AND import_id = $2 AND user_id = $3`,
              [envelope.orgId, importId, envelope.userId],
            );
            return;
          }

          const validationError = validateImportRow(row, validCustomers, productPriceMap);
          if (validationError) {
            await c.query(
              `INSERT INTO sales.import_rows (org_id, import_id, row_number, status, error_reason)
               VALUES ($1, $2, $3, 'failed', $4)
               ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
              [envelope.orgId, importId, row.rowNumber, validationError],
            );
            continue;
          }

          const qty = Number(row.quantity);
          const unitPrice = productPriceMap.get(row.product_id)!;
          const orderId = `ORD-IMP-${importId}-${row.rowNumber}`;

          await c.query(
            `INSERT INTO sales.orders (org_id, order_id, customer_id, order_date)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (org_id, order_id) DO NOTHING`,
            [envelope.orgId, orderId, row.customer_id, row.order_date],
          );
          await c.query(
            `INSERT INTO sales.order_items (org_id, order_id, product_id, quantity, unit_price)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
            [envelope.orgId, orderId, row.product_id, qty, unitPrice],
          );
          await c.query(
            `INSERT INTO sales.import_rows (org_id, import_id, row_number, status, order_id)
             VALUES ($1, $2, $3, 'succeeded', $4)
             ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
            [envelope.orgId, importId, row.rowNumber, orderId],
          );
        }

        await refreshImportSummary(c, envelope.orgId, importId);
      });

      msg.ack();
    } catch (err) {
      console.error(`[queue] Transient error processing import ${importId}`);
      msg.retry();
    }
  }
}

function validateImportRow(
  row: ImportBatchRow,
  validCustomers: ReadonlySet<string>,
  productPriceMap: ReadonlyMap<string, string>,
): string | null {
  if (!row.customer_id) {
    return "Missing customer_id.";
  }
  if (!validCustomers.has(row.customer_id)) {
    return "Unknown customer_id for this company.";
  }
  if (!isValidIsoDate(row.order_date)) {
    return "Invalid order_date (expected YYYY-MM-DD).";
  }
  if (!row.product_id) {
    return "Missing product_id.";
  }
  if (!productPriceMap.has(row.product_id)) {
    return "Unknown product_id for this company.";
  }
  const qty = Number(row.quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > 100_000) {
    return "Invalid quantity (must be an integer between 1 and 100000).";
  }
  return null;
}

async function handleOrderImportDlqBatch(
  batch: MessageBatch<OrderImportQueueMessage>,
  env: ImportEnv,
): Promise<void> {
  for (const msg of batch.messages) {
    if (!isValidEnvelopeMessage(msg.body)) {
      msg.ack();
      continue;
    }

    const { envelope, importId, rows } = msg.body;

    try {
      const routing = await resolveTenantRouting(env.HYPERDRIVE, envelope.orgId);
      const hyperdrive = selectHyperdriveForTenant(env, routing);

      await forTenant(hyperdrive, envelope.orgId, async (c) => {
        const importRes = await c.query<{ status: string }>(
          `SELECT status FROM sales.imports WHERE org_id = $1 AND import_id = $2 AND user_id = $3`,
          [envelope.orgId, importId, envelope.userId],
        );
        if (importRes.rows.length === 0 || importRes.rows[0]!.status === "refused") {
          return;
        }

        for (const row of rows) {
          await c.query(
            `INSERT INTO sales.import_rows (org_id, import_id, row_number, status, error_reason)
             VALUES ($1, $2, $3, 'failed', $4)
             ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
            [
              envelope.orgId,
              importId,
              row.rowNumber,
              "Batch moved to dead-letter queue after exhausting retries.",
            ],
          );
        }

        await refreshImportSummary(c, envelope.orgId, importId);
      });

      msg.ack();
    } catch (err) {
      console.error(`[dlq] Failed to record DLQ rows for import ${importId}`);
      msg.retry();
    }
  }
}
