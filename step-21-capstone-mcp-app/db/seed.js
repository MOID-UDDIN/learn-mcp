/**
 * db/seed.js — Idempotent seed data for two sample companies in Stockroom Inventory.
 *
 * Run with: npm run db:seed
 */

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { Client } = require("pg");

async function loadEnvNeon() {
  const __dir = dirname(fileURLToPath(import.meta.url));
  const envPath = resolve(__dir, "../.env.neon");
  // Optional remote env file (git-ignored) supplies staging/prod owner URLs.
  const remotePath = resolve(__dir, "../.env.step21.remote");
  for (const path of [remotePath, envPath]) {
    try {
      const text = await readFile(path, "utf8");
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq < 1) continue;
        const key = trimmed.slice(0, eq).trim();
        const rawValue = trimmed.slice(eq + 1).trim();
        const value =
          (rawValue.startsWith('"') && rawValue.endsWith('"')) ||
          (rawValue.startsWith("'") && rawValue.endsWith("'"))
            ? rawValue.slice(1, -1)
            : rawValue;
        if (!(key in process.env)) process.env[key] = value;
      }
    } catch { /* optional file */ }
  }
}

const SEED_DATA = [
  {
    orgId: "org_demo_stockroom",
    suppliers: [
      {
        supplierId: "sup_pacific_fasteners",
        name: "Pacific Fasteners Co.",
        contactEmail: "orders@pacificfasteners.example",
        leadTimeDays: 4,
        paymentTerms: "Net 30",
        notes: "Primary fastener and bracket vendor. Minimum order $150.",
      },
      {
        supplierId: "sup_apex_packaging",
        name: "Apex Packaging Supply",
        contactEmail: "dispatch@apexpackaging.example",
        leadTimeDays: 7,
        paymentTerms: "Net 15",
        notes: "Corrugated cartons and pallet wrap. Ships Tuesday/Thursday.",
      },
    ],
    products: [
      {
        productId: "prod_steel_bolt_m8",
        sku: "SR-M8-100",
        name: "M8 Stainless Hex Bolt (Box of 100)",
        category: "Fasteners",
        unitCostCents: 1850,
        stockOnHand: 8,
        reorderPoint: 20,
        preferredSupplierId: "sup_pacific_fasteners",
      },
      {
        productId: "prod_shelf_bracket_12",
        sku: "SR-BRK-12",
        name: "12-Inch Heavy-Duty Shelf Bracket",
        category: "Hardware",
        unitCostCents: 640,
        stockOnHand: 45,
        reorderPoint: 15,
        preferredSupplierId: "sup_pacific_fasteners",
      },
      {
        productId: "prod_shipping_box_md",
        sku: "SR-BOX-MD",
        name: "Medium Shipping Carton 16x12x10 (25-pack)",
        category: "Packaging",
        unitCostCents: 3200,
        stockOnHand: 5,
        reorderPoint: 12,
        preferredSupplierId: "sup_apex_packaging",
      },
      {
        productId: "prod_pallet_wrap",
        sku: "SR-WRAP-18",
        name: "18-Inch Stretch Pallet Wrap (4-roll case)",
        category: "Packaging",
        unitCostCents: 5400,
        stockOnHand: 18,
        reorderPoint: 8,
        preferredSupplierId: "sup_apex_packaging",
      },
    ],
    movements: [
      {
        movementId: "mov_sr_001",
        productId: "prod_steel_bolt_m8",
        delta: 20,
        reason: "receipt",
        referenceId: "po_sr_1001",
        recordedBy: "user_demo_manager",
      },
      {
        movementId: "mov_sr_002",
        productId: "prod_steel_bolt_m8",
        delta: -12,
        reason: "sale",
        referenceId: "SO-4012",
        recordedBy: "user_demo_staff",
      },
    ],
    purchaseOrders: [
      {
        poId: "po_sr_1001",
        supplierId: "sup_pacific_fasteners",
        status: "received",
        totalCents: 37000,
        notes: "Initial Q4 fastener restock.",
        createdBy: "user_demo_manager",
        items: [
          { productId: "prod_steel_bolt_m8", quantity: 20, unitCostCents: 1850 },
        ],
      },
      {
        poId: "po_sr_1002",
        supplierId: "sup_apex_packaging",
        status: "submitted",
        totalCents: 32000,
        notes: "Urgent carton replenishment.",
        createdBy: "user_demo_manager",
        items: [
          { productId: "prod_shipping_box_md", quantity: 10, unitCostCents: 3200 },
        ],
      },
    ],
    playbook: {
      reorderRules: "Reorder to 2x reorder_point when stock_on_hand <= reorder_point. Prioritize items with < 7 days of stock.",
      approvers: "Staff may draft POs up to $500. Manager approval required above $500.",
      supplierNotes: "Consolidate Pacific Fasteners orders to clear the $150 minimum.",
    },
  },
  {
    orgId: "org_acme_retail",
    suppliers: [
      {
        supplierId: "sup_northstar_electronics",
        name: "Northstar Electronics Wholesale",
        contactEmail: "wholesale@northstar.example",
        leadTimeDays: 3,
        paymentTerms: "Net 30",
        notes: "Barcode scanners and POS thermal paper.",
      },
    ],
    products: [
      {
        productId: "prod_thermal_paper",
        sku: "AC-THM-80",
        name: "80mm POS Thermal Receipt Paper (50 rolls)",
        category: "POS Supplies",
        unitCostCents: 4100,
        stockOnHand: 3,
        reorderPoint: 10,
        preferredSupplierId: "sup_northstar_electronics",
      },
      {
        productId: "prod_usb_scanner",
        sku: "AC-SCN-2D",
        name: "2D Handheld USB Barcode Scanner",
        category: "Hardware",
        unitCostCents: 7900,
        stockOnHand: 14,
        reorderPoint: 5,
        preferredSupplierId: "sup_northstar_electronics",
      },
    ],
    movements: [
      {
        movementId: "mov_ac_001",
        productId: "prod_thermal_paper",
        delta: -7,
        reason: "sale",
        referenceId: "AC-9001",
        recordedBy: "user_acme_staff",
      },
    ],
    purchaseOrders: [
      {
        poId: "po_ac_2001",
        supplierId: "sup_northstar_electronics",
        status: "draft",
        totalCents: 41000,
        notes: "Weekly thermal paper restock.",
        createdBy: "user_acme_manager",
        items: [
          { productId: "prod_thermal_paper", quantity: 10, unitCostCents: 4100 },
        ],
      },
    ],
    playbook: {
      reorderRules: "Keep at least 10 cases of thermal paper on hand before weekends.",
      approvers: "Store manager signs off all hardware POs.",
      supplierNotes: "Northstar offers free freight over $300.",
    },
  },
];

export async function seedInventoryDatabase(databaseUrl) {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    for (const tenant of SEED_DATA) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant.orgId]);

      for (const s of tenant.suppliers) {
        await client.query(
          `INSERT INTO inventory.suppliers (supplier_id, org_id, name, contact_email, lead_time_days, payment_terms, notes)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (org_id, supplier_id) DO NOTHING`,
          [s.supplierId, tenant.orgId, s.name, s.contactEmail, s.leadTimeDays, s.paymentTerms, s.notes],
        );
      }

      for (const p of tenant.products) {
        await client.query(
          `INSERT INTO inventory.products (product_id, org_id, sku, name, category, unit_cost_cents, stock_on_hand, reorder_point, preferred_supplier_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (org_id, product_id) DO NOTHING`,
          [p.productId, tenant.orgId, p.sku, p.name, p.category, p.unitCostCents, p.stockOnHand, p.reorderPoint, p.preferredSupplierId],
        );
      }

      for (const m of tenant.movements) {
        await client.query(
          `INSERT INTO inventory.stock_movements (movement_id, org_id, product_id, delta, reason, reference_id, recorded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (org_id, movement_id) DO NOTHING`,
          [m.movementId, tenant.orgId, m.productId, m.delta, m.reason, m.referenceId, m.recordedBy],
        );
      }

      for (const po of tenant.purchaseOrders) {
        await client.query(
          `INSERT INTO inventory.purchase_orders (po_id, org_id, supplier_id, status, total_cents, notes, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (org_id, po_id) DO NOTHING`,
          [po.poId, tenant.orgId, po.supplierId, po.status, po.totalCents, po.notes, po.createdBy],
        );
        for (const item of po.items) {
          await client.query(
            `INSERT INTO inventory.purchase_order_items (org_id, po_id, product_id, quantity, unit_cost_cents)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (org_id, po_id, product_id) DO NOTHING`,
            [tenant.orgId, po.poId, item.productId, item.quantity, item.unitCostCents],
          );
        }
      }

      await client.query(
        `INSERT INTO inventory.company_playbooks (org_id, reorder_rules, approvers, supplier_notes)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (org_id) DO NOTHING`,
        [tenant.orgId, tenant.playbook.reorderRules, tenant.playbook.approvers, tenant.playbook.supplierNotes],
      );

      await client.query("COMMIT");
    }
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await loadEnvNeon();
  const targetEnv = (process.env.TARGET_ENV ?? "").toLowerCase();
  if (targetEnv === "prod" && process.env.ALLOW_PROD_DEMO_SEED !== "1") {
    console.error(
      "ERROR: Production seeding is restricted to the dedicated demo tenants (org_demo_stockroom, org_acme_retail). " +
      "Set ALLOW_PROD_DEMO_SEED=1 after verifying there are no ID conflicts and customer data will be preserved.",
    );
    process.exit(1);
  }
  const url =
    targetEnv === "test"
      ? process.env.TEST_OWNER_DATABASE_URL
      : targetEnv === "staging"
        ? process.env.STAGING_OWNER_DATABASE_URL
        : targetEnv === "prod"
          ? process.env.PROD_OWNER_DATABASE_URL
          : process.env.DEV_OWNER_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) {
    console.error("ERROR: Set DEV_OWNER_DATABASE_URL (or DATABASE_URL / TEST_OWNER_DATABASE_URL).");
    process.exit(1);
  }
  await seedInventoryDatabase(url);
  console.log(
    targetEnv === "prod"
      ? "Idempotently provisioned dedicated demo tenants (org_demo_stockroom, org_acme_retail) in production."
      : "Seeded Stockroom Inventory for 2 sample companies.",
  );
}
