import { env } from "cloudflare:workers";
import { withDb } from "../../src/db";

export async function seedInventoryForOrg(orgId: string, tag: string) {
  const ownerUrl = (env as unknown as Record<string, string>).TEST_DATABASE_URL;
  const supplierId = `sup_${tag}`;
  const productId = `prod_${tag}`;
  const lowProductId = `prod_low_${tag}`;
  const poId = `po_${tag}`;

  await withDb(ownerUrl, async (c) => {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

    await c.query(
      `INSERT INTO inventory.suppliers (supplier_id, org_id, name, contact_email, lead_time_days, payment_terms, notes)
       VALUES ($1, $2, $3, $4, 4, 'Net 30', 'Standard supplier notes.')
       ON CONFLICT (org_id, supplier_id) DO NOTHING`,
      [supplierId, orgId, `Supplier ${tag}`, `orders-${tag}@example.com`],
    );

    await c.query(
      `INSERT INTO inventory.products (product_id, org_id, sku, name, category, unit_cost_cents, stock_on_hand, reorder_point, preferred_supplier_id)
       VALUES
         ($1, $2, $3, $4, 'Fasteners', 1500, 40, 10, $5),
         ($6, $2, $7, $8, 'Packaging', 2500, 4, 15, $5)
       ON CONFLICT (org_id, product_id) DO NOTHING`,
      [
        productId,
        orgId,
        `SKU-${tag}-OK`,
        `Healthy Item ${tag}`,
        supplierId,
        lowProductId,
        `SKU-${tag}-LOW`,
        `Low Item ${tag}`,
      ],
    );

    await c.query(
      `INSERT INTO inventory.purchase_orders (po_id, org_id, supplier_id, status, total_cents, notes, created_by)
       VALUES ($1, $2, $3, 'submitted', 25000, 'Seeded PO', 'seed_user')
       ON CONFLICT (org_id, po_id) DO NOTHING`,
      [poId, orgId, supplierId],
    );

    await c.query(
      `INSERT INTO inventory.purchase_order_items (org_id, po_id, product_id, quantity, unit_cost_cents)
       VALUES ($1, $2, $3, 10, 2500)
       ON CONFLICT (org_id, po_id, product_id) DO NOTHING`,
      [orgId, poId, lowProductId],
    );

    await c.query(
      `INSERT INTO inventory.company_playbooks (org_id, reorder_rules, approvers, supplier_notes)
       VALUES ($1, 'Reorder to 2x reorder_point when low.', 'Manager approval above $500.', 'Use preferred supplier.')
       ON CONFLICT (org_id) DO NOTHING`,
      [orgId],
    );

    await c.query("COMMIT");
  });

  return { supplierId, productId, lowProductId, poId };
}
