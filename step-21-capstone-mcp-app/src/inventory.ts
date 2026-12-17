/**
 * src/inventory.ts — Business data access layer for Stockroom Inventory.
 *
 * All queries run inside forTenantContext() (transaction-local app.tenant_id
 * with FORCE ROW LEVEL SECURITY) AND carry explicit WHERE org_id = $1 clauses.
 */

import { forTenantContext } from "./db";
import type { Client } from "pg";
import type { TenantContext } from "./tenant";
import type {
  InventoryDashboardData,
  PurchaseOrderCardData,
  ReorderFormData,
  StockProduct,
  StockTableData,
} from "./contracts/widgets";

export interface SupplierRecord {
  supplier_id: string;
  name: string;
  contact_email: string;
  lead_time_days: number;
  payment_terms: string;
  notes: string;
}

export async function listStock(
  env: Env,
  ctx: TenantContext,
  options: { lowStockOnly?: boolean; category?: string; search?: string } = {},
): Promise<StockTableData> {
  return forTenantContext(env, ctx, async (c) => {
    const params: unknown[] = [ctx.orgId];
    const where: string[] = ["p.org_id = $1"];

    if (options.lowStockOnly) {
      where.push("p.stock_on_hand <= p.reorder_point");
    }
    if (options.category && options.category.trim()) {
      params.push(options.category.trim());
      where.push(`LOWER(p.category) = LOWER($${params.length})`);
    }
    if (options.search && options.search.trim()) {
      params.push(`%${options.search.trim()}%`);
      where.push(`(p.name ILIKE $${params.length} OR p.sku ILIKE $${params.length})`);
    }

    const res = await c.query<{
      product_id: string;
      sku: string;
      name: string;
      category: string;
      unit_cost_cents: number;
      stock_on_hand: number;
      reorder_point: number;
      preferred_supplier_id: string | null;
      preferred_supplier_name: string | null;
    }>(
      `SELECT p.product_id, p.sku, p.name, p.category,
              p.unit_cost_cents, p.stock_on_hand, p.reorder_point,
              p.preferred_supplier_id,
              s.name AS preferred_supplier_name
       FROM inventory.products p
       LEFT JOIN inventory.suppliers s
         ON s.org_id = p.org_id AND s.supplier_id = p.preferred_supplier_id
       WHERE ${where.join(" AND ")}
       ORDER BY (p.stock_on_hand <= p.reorder_point) DESC, p.name ASC`,
      params,
    );

    const products: StockProduct[] = res.rows.map((r) => ({
      product_id: r.product_id,
      sku: r.sku,
      name: r.name,
      category: r.category,
      unit_cost_cents: Number(r.unit_cost_cents),
      stock_on_hand: Number(r.stock_on_hand),
      reorder_point: Number(r.reorder_point),
      preferred_supplier_id: r.preferred_supplier_id,
      preferred_supplier_name: r.preferred_supplier_name,
      is_low_stock: Number(r.stock_on_hand) <= Number(r.reorder_point),
    }));

    return {
      products,
      totalCount: products.length,
      lowStockCount: products.filter((p) => p.is_low_stock).length,
      lowStockOnly: Boolean(options.lowStockOnly),
    };
  });
}

export async function listSuppliers(
  env: Env,
  ctx: TenantContext,
): Promise<SupplierRecord[]> {
  return forTenantContext(env, ctx, async (c) => {
    const res = await c.query<SupplierRecord>(
      `SELECT supplier_id, name, contact_email, lead_time_days, payment_terms, notes
       FROM inventory.suppliers
       WHERE org_id = $1
       ORDER BY name ASC`,
      [ctx.orgId],
    );
    return res.rows.map((r) => ({
      ...r,
      lead_time_days: Number(r.lead_time_days),
    }));
  });
}

export async function adjustStock(
  env: Env,
  ctx: TenantContext,
  input: {
    product_id: string;
    delta: number;
    reason: "receipt" | "sale" | "adjustment" | "return";
    reference_id?: string;
  },
): Promise<{
  movement_id: string;
  product: StockProduct;
  previous_stock: number;
  new_stock: number;
}> {
  if (input.delta === 0) {
    throw new Error("Stock adjustment delta must be non-zero.");
  }

  return forTenantContext(env, ctx, async (c) => {
    const cur = await c.query<{
      product_id: string;
      sku: string;
      name: string;
      category: string;
      unit_cost_cents: number;
      stock_on_hand: number;
      reorder_point: number;
      preferred_supplier_id: string | null;
    }>(
      `SELECT product_id, sku, name, category, unit_cost_cents, stock_on_hand, reorder_point, preferred_supplier_id
       FROM inventory.products
       WHERE org_id = $1 AND product_id = $2
       FOR UPDATE`,
      [ctx.orgId, input.product_id],
    );

    if (cur.rows.length === 0) {
      throw new Error(`Product "${input.product_id}" was not found.`);
    }

    const row = cur.rows[0];
    const previousStock = Number(row.stock_on_hand);
    const newStock = previousStock + input.delta;
    if (newStock < 0) {
      throw new Error(
        `Insufficient stock for ${row.sku} (${row.name}): current stock is ${previousStock}, cannot apply delta ${input.delta}.`,
      );
    }

    await c.query(
      `UPDATE inventory.products
       SET stock_on_hand = $3, updated_at = now()
       WHERE org_id = $1 AND product_id = $2`,
      [ctx.orgId, input.product_id, newStock],
    );

    // Resolve the preferred supplier's name so the returned card matches list_stock output.
    const supRes = await c.query<{ name: string }>(
      `SELECT s.name
       FROM inventory.suppliers s
       WHERE s.org_id = $1 AND s.supplier_id = $2`,
      [ctx.orgId, row.preferred_supplier_id],
    );

    const movementId = `mov_${crypto.randomUUID().slice(0, 12)}`;
    await c.query(
      `INSERT INTO inventory.stock_movements (movement_id, org_id, product_id, delta, reason, reference_id, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        movementId,
        ctx.orgId,
        input.product_id,
        input.delta,
        input.reason,
        input.reference_id ?? null,
        ctx.userId,
      ],
    );

    return {
      movement_id: movementId,
      previous_stock: previousStock,
      new_stock: newStock,
      product: {
        product_id: row.product_id,
        sku: row.sku,
        name: row.name,
        category: row.category,
        unit_cost_cents: Number(row.unit_cost_cents),
        stock_on_hand: newStock,
        reorder_point: Number(row.reorder_point),
        preferred_supplier_id: row.preferred_supplier_id,
        preferred_supplier_name: supRes.rows[0]?.name ?? null,
        is_low_stock: newStock <= Number(row.reorder_point),
      },
    };
  });
}

export async function getReorderFormData(
  env: Env,
  ctx: TenantContext,
  prefill?: { supplier_id?: string; items?: { product_id: string; quantity: number }[] },
): Promise<ReorderFormData> {
  const [suppliers, stock] = await Promise.all([
    listSuppliers(env, ctx),
    listStock(env, ctx),
  ]);

  return {
    suppliers: suppliers.map((s) => ({
      supplier_id: s.supplier_id,
      name: s.name,
      lead_time_days: s.lead_time_days,
      payment_terms: s.payment_terms,
    })),
    products: stock.products,
    prefillSupplierId: prefill?.supplier_id,
    prefillItems: prefill?.items,
  };
}

export async function createPurchaseOrder(
  env: Env,
  ctx: TenantContext,
  input: {
    supplier_id: string;
    items: { product_id: string; quantity: number }[];
    notes?: string;
  },
): Promise<PurchaseOrderCardData> {
  if (input.items.length === 0) {
    throw new Error("Purchase order must contain at least one line item.");
  }

  return forTenantContext(env, ctx, async (c) => {
    const supRes = await c.query<{ supplier_id: string; name: string }>(
      `SELECT supplier_id, name
       FROM inventory.suppliers
       WHERE org_id = $1 AND supplier_id = $2`,
      [ctx.orgId, input.supplier_id],
    );
    if (supRes.rows.length === 0) {
      throw new Error(`Supplier "${input.supplier_id}" was not found.`);
    }
    const supplier = supRes.rows[0];

    // Deduplicate product quantities
    const merged = new Map<string, number>();
    for (const item of input.items) {
      merged.set(item.product_id, (merged.get(item.product_id) ?? 0) + item.quantity);
    }
    const productIds = Array.from(merged.keys());

    const prodRes = await c.query<{
      product_id: string;
      sku: string;
      name: string;
      unit_cost_cents: number;
    }>(
      `SELECT product_id, sku, name, unit_cost_cents
       FROM inventory.products
       WHERE org_id = $1 AND product_id = ANY($2::text[])`,
      [ctx.orgId, productIds],
    );

    const byId = new Map(prodRes.rows.map((r) => [r.product_id, r]));
    for (const pid of productIds) {
      if (!byId.has(pid)) {
        throw new Error(`Product "${pid}" was not found.`);
      }
    }

    let totalCents = 0;
    const lineItems = productIds.map((pid) => {
      const prod = byId.get(pid)!;
      const quantity = merged.get(pid)!;
      const unitCostCents = Number(prod.unit_cost_cents);
      const lineTotalCents = unitCostCents * quantity;
      totalCents += lineTotalCents;
      return {
        product_id: pid,
        sku: prod.sku,
        product_name: prod.name,
        quantity,
        unit_cost_cents: unitCostCents,
        line_total_cents: lineTotalCents,
      };
    });

    const poId = `po_${crypto.randomUUID().slice(0, 10)}`;
    const notes = (input.notes ?? "").trim();

    const poRes = await c.query<{ created_at: Date | string }>(
      `INSERT INTO inventory.purchase_orders (po_id, org_id, supplier_id, status, total_cents, notes, created_by)
       VALUES ($1, $2, $3, 'submitted', $4, $5, $6)
       RETURNING created_at`,
      [poId, ctx.orgId, supplier.supplier_id, totalCents, notes, ctx.userId],
    );

    for (const item of lineItems) {
      await c.query(
        `INSERT INTO inventory.purchase_order_items (org_id, po_id, product_id, quantity, unit_cost_cents)
         VALUES ($1, $2, $3, $4, $5)`,
        [ctx.orgId, poId, item.product_id, item.quantity, item.unit_cost_cents],
      );
    }

    const createdAt =
      poRes.rows[0].created_at instanceof Date
        ? poRes.rows[0].created_at.toISOString()
        : String(poRes.rows[0].created_at);

    return {
      po_id: poId,
      supplier_id: supplier.supplier_id,
      supplier_name: supplier.name,
      status: "submitted",
      total_cents: totalCents,
      notes,
      created_by: ctx.userId,
      created_at: createdAt,
      items: lineItems,
    };
  });
}

export async function listPurchaseOrders(
  env: Env,
  ctx: TenantContext,
  status?: "draft" | "submitted" | "received" | "cancelled",
): Promise<Omit<PurchaseOrderCardData, "items">[]> {
  return forTenantContext(env, ctx, async (c) => {
    const params: unknown[] = [ctx.orgId];
    const where: string[] = ["po.org_id = $1"];
    if (status) {
      params.push(status);
      where.push(`po.status = $${params.length}`);
    }

    const res = await c.query<{
      po_id: string;
      supplier_id: string;
      supplier_name: string;
      status: "draft" | "submitted" | "received" | "cancelled";
      total_cents: number;
      notes: string;
      created_by: string;
      created_at: Date | string;
    }>(
      `SELECT po.po_id, po.supplier_id, s.name AS supplier_name,
              po.status, po.total_cents, po.notes, po.created_by, po.created_at
       FROM inventory.purchase_orders po
       JOIN inventory.suppliers s
         ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
       WHERE ${where.join(" AND ")}
       ORDER BY po.created_at DESC
       LIMIT 50`,
      params,
    );

    return res.rows.map((r) => ({
      po_id: r.po_id,
      supplier_id: r.supplier_id,
      supplier_name: r.supplier_name,
      status: r.status,
      total_cents: Number(r.total_cents),
      notes: r.notes,
      created_by: r.created_by,
      created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    }));
  });
}

/**
 * Loads the full purchase-order card (header + line items) on an existing,
 * already tenant-scoped client/transaction. Used both by getPurchaseOrder()
 * and by receive/cancel, which must build the returned card from inside their
 * own transaction: a second connection would only see the previously
 * committed status, not the update this transaction just made.
 */
async function loadPurchaseOrderCard(
  c: Client,
  orgId: string,
  poId: string,
): Promise<PurchaseOrderCardData | null> {
  const poRes = await c.query<{
    po_id: string;
    supplier_id: string;
    supplier_name: string;
    status: "draft" | "submitted" | "received" | "cancelled";
    total_cents: number;
    notes: string;
    created_by: string;
    created_at: Date | string;
  }>(
    `SELECT po.po_id, po.supplier_id, s.name AS supplier_name,
            po.status, po.total_cents, po.notes, po.created_by, po.created_at
     FROM inventory.purchase_orders po
     JOIN inventory.suppliers s
       ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
     WHERE po.org_id = $1 AND po.po_id = $2`,
    [orgId, poId],
  );
  if (poRes.rows.length === 0) return null;
  const po = poRes.rows[0];

  const itemsRes = await c.query<{
    product_id: string;
    sku: string;
    product_name: string;
    quantity: number;
    unit_cost_cents: number;
  }>(
    `SELECT i.product_id, p.sku, p.name AS product_name, i.quantity, i.unit_cost_cents
     FROM inventory.purchase_order_items i
     JOIN inventory.products p
       ON p.org_id = i.org_id AND p.product_id = i.product_id
     WHERE i.org_id = $1 AND i.po_id = $2
     ORDER BY p.sku ASC`,
    [orgId, poId],
  );

  return {
    po_id: po.po_id,
    supplier_id: po.supplier_id,
    supplier_name: po.supplier_name,
    status: po.status,
    total_cents: Number(po.total_cents),
    notes: po.notes,
    created_by: po.created_by,
    created_at: po.created_at instanceof Date ? po.created_at.toISOString() : String(po.created_at),
    items: itemsRes.rows.map((i) => ({
      product_id: i.product_id,
      sku: i.sku,
      product_name: i.product_name,
      quantity: Number(i.quantity),
      unit_cost_cents: Number(i.unit_cost_cents),
      line_total_cents: Number(i.quantity) * Number(i.unit_cost_cents),
    })),
  };
}

export async function getPurchaseOrder(
  env: Env,
  ctx: TenantContext,
  poId: string,
): Promise<PurchaseOrderCardData | null> {
  return forTenantContext(env, ctx, (c) => loadPurchaseOrderCard(c, ctx.orgId, poId));
}

export async function receivePurchaseOrder(
  env: Env,
  ctx: TenantContext,
  poId: string,
): Promise<PurchaseOrderCardData> {
  return forTenantContext(env, ctx, async (c) => {
    const poRes = await c.query<{ status: string }>(
      `SELECT status FROM inventory.purchase_orders
       WHERE org_id = $1 AND po_id = $2
       FOR UPDATE`,
      [ctx.orgId, poId],
    );
    if (poRes.rows.length === 0) {
      throw new Error(`Purchase order "${poId}" was not found.`);
    }
    if (poRes.rows[0].status !== "submitted") {
      throw new Error(
        `Purchase order "${poId}" has status "${poRes.rows[0].status}" and cannot be received.`,
      );
    }

    const itemsRes = await c.query<{ product_id: string; quantity: number }>(
      `SELECT product_id, quantity
       FROM inventory.purchase_order_items
       WHERE org_id = $1 AND po_id = $2`,
      [ctx.orgId, poId],
    );

    for (const item of itemsRes.rows) {
      const qty = Number(item.quantity);
      await c.query(
        `UPDATE inventory.products
         SET stock_on_hand = stock_on_hand + $3, updated_at = now()
         WHERE org_id = $1 AND product_id = $2`,
        [ctx.orgId, item.product_id, qty],
      );
      const movId = `mov_${crypto.randomUUID().slice(0, 12)}`;
      await c.query(
        `INSERT INTO inventory.stock_movements (movement_id, org_id, product_id, delta, reason, reference_id, recorded_by)
         VALUES ($1, $2, $3, $4, 'receipt', $5, $6)`,
        [movId, ctx.orgId, item.product_id, qty, poId, ctx.userId],
      );
    }

    await c.query(
      `UPDATE inventory.purchase_orders
       SET status = 'received', updated_at = now()
       WHERE org_id = $1 AND po_id = $2`,
      [ctx.orgId, poId],
    );

    // Build the returned card inside this transaction so the client sees the
    // 'received' status this transaction just wrote (a second connection would
    // still read the previously committed 'submitted' row).
    const updated = await loadPurchaseOrderCard(c, ctx.orgId, poId);
    if (!updated) {
      throw new Error(`Purchase order "${poId}" was not found after update.`);
    }
    return updated;
  });
}

export async function cancelPurchaseOrder(
  env: Env,
  ctx: TenantContext,
  poId: string,
): Promise<PurchaseOrderCardData> {
  return forTenantContext(env, ctx, async (c) => {
    const poRes = await c.query<{ status: string }>(
      `SELECT status FROM inventory.purchase_orders
       WHERE org_id = $1 AND po_id = $2
       FOR UPDATE`,
      [ctx.orgId, poId],
    );
    if (poRes.rows.length === 0) {
      throw new Error(`Purchase order "${poId}" was not found.`);
    }
    const status = poRes.rows[0].status;
    if (status === "received" || status === "cancelled") {
      throw new Error(`Purchase order "${poId}" is already ${status} and cannot be cancelled.`);
    }

    await c.query(
      `UPDATE inventory.purchase_orders
       SET status = 'cancelled', updated_at = now()
       WHERE org_id = $1 AND po_id = $2`,
      [ctx.orgId, poId],
    );

    // Same-transaction read so the returned card reports 'cancelled', not the
    // previously committed status.
    const updated = await loadPurchaseOrderCard(c, ctx.orgId, poId);
    if (!updated) {
      throw new Error(`Purchase order "${poId}" was not found after cancellation.`);
    }
    return updated;
  });
}

export async function getInventoryDashboard(
  env: Env,
  ctx: TenantContext,
): Promise<InventoryDashboardData> {
  return forTenantContext(env, ctx, async (c) => {
    const kpiRes = await c.query<{
      total_skus: string;
      low_stock_count: string;
      total_stock_value_cents: string;
    }>(
      `SELECT COUNT(*)::text AS total_skus,
              COUNT(*) FILTER (WHERE stock_on_hand <= reorder_point)::text AS low_stock_count,
              COALESCE(SUM(stock_on_hand * unit_cost_cents), 0)::text AS total_stock_value_cents
       FROM inventory.products
       WHERE org_id = $1`,
      [ctx.orgId],
    );

    const poKpiRes = await c.query<{
      open_po_count: string;
      open_po_value_cents: string;
    }>(
      `SELECT COUNT(*)::text AS open_po_count,
              COALESCE(SUM(total_cents), 0)::text AS open_po_value_cents
       FROM inventory.purchase_orders
       WHERE org_id = $1 AND status IN ('draft', 'submitted')`,
      [ctx.orgId],
    );

    const lowStockRes = await c.query<{
      product_id: string;
      sku: string;
      name: string;
      stock_on_hand: number;
      reorder_point: number;
    }>(
      `SELECT product_id, sku, name, stock_on_hand, reorder_point
       FROM inventory.products
       WHERE org_id = $1 AND stock_on_hand <= reorder_point
       ORDER BY (reorder_point - stock_on_hand) DESC, name ASC
       LIMIT 10`,
      [ctx.orgId],
    );

    const spendRes = await c.query<{
      supplier_id: string;
      supplier_name: string;
      po_count: string;
      total_cents: string;
    }>(
      `SELECT po.supplier_id, s.name AS supplier_name,
              COUNT(*)::text AS po_count,
              COALESCE(SUM(po.total_cents), 0)::text AS total_cents
       FROM inventory.purchase_orders po
       JOIN inventory.suppliers s
         ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
       WHERE po.org_id = $1 AND po.status <> 'cancelled'
       GROUP BY po.supplier_id, s.name
       ORDER BY SUM(po.total_cents) DESC
       LIMIT 8`,
      [ctx.orgId],
    );

    const movRes = await c.query<{
      movement_id: string;
      sku: string;
      product_name: string;
      delta: number;
      reason: string;
      created_at: Date | string;
    }>(
      `SELECT m.movement_id, p.sku, p.name AS product_name, m.delta, m.reason, m.created_at
       FROM inventory.stock_movements m
       JOIN inventory.products p
         ON p.org_id = m.org_id AND p.product_id = m.product_id
       WHERE m.org_id = $1
       ORDER BY m.created_at DESC
       LIMIT 10`,
      [ctx.orgId],
    );

    const k = kpiRes.rows[0];
    const p = poKpiRes.rows[0];

    return {
      kpis: {
        totalSkus: Number(k?.total_skus ?? 0),
        lowStockCount: Number(k?.low_stock_count ?? 0),
        totalStockValueCents: Number(k?.total_stock_value_cents ?? 0),
        openPoCount: Number(p?.open_po_count ?? 0),
        openPoValueCents: Number(p?.open_po_value_cents ?? 0),
      },
      lowStockItems: lowStockRes.rows.map((r) => ({
        product_id: r.product_id,
        sku: r.sku,
        name: r.name,
        stock_on_hand: Number(r.stock_on_hand),
        reorder_point: Number(r.reorder_point),
        deficit: Math.max(0, Number(r.reorder_point) - Number(r.stock_on_hand)),
      })),
      spendBySupplier: spendRes.rows.map((r) => ({
        supplier_id: r.supplier_id,
        supplier_name: r.supplier_name,
        po_count: Number(r.po_count),
        total_cents: Number(r.total_cents),
      })),
      recentMovements: movRes.rows.map((r) => ({
        movement_id: r.movement_id,
        sku: r.sku,
        product_name: r.product_name,
        delta: Number(r.delta),
        reason: r.reason,
        created_at: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      })),
    };
  });
}
