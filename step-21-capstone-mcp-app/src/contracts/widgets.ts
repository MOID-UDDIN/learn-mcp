import { z } from "zod";

export const StockProductSchema = z.object({
  product_id: z.string(),
  sku: z.string(),
  name: z.string(),
  category: z.string(),
  unit_cost_cents: z.number().int(),
  stock_on_hand: z.number().int(),
  reorder_point: z.number().int(),
  preferred_supplier_id: z.string().nullable(),
  preferred_supplier_name: z.string().nullable(),
  is_low_stock: z.boolean(),
});

export const StockTableDataSchema = z.object({
  products: z.array(StockProductSchema),
  totalCount: z.number().int(),
  lowStockCount: z.number().int(),
  lowStockOnly: z.boolean(),
});

export type StockProduct = z.infer<typeof StockProductSchema>;
export type StockTableData = z.infer<typeof StockTableDataSchema>;

export const ReorderSupplierSchema = z.object({
  supplier_id: z.string(),
  name: z.string(),
  lead_time_days: z.number().int(),
  payment_terms: z.string(),
});

export const ReorderFormDataSchema = z.object({
  suppliers: z.array(ReorderSupplierSchema),
  products: z.array(StockProductSchema),
  prefillSupplierId: z.string().optional(),
  prefillItems: z
    .array(
      z.object({
        product_id: z.string(),
        quantity: z.number().int().positive(),
      }),
    )
    .optional(),
});

export type ReorderFormData = z.infer<typeof ReorderFormDataSchema>;

export const PurchaseOrderItemSchema = z.object({
  product_id: z.string(),
  sku: z.string(),
  product_name: z.string(),
  quantity: z.number().int(),
  unit_cost_cents: z.number().int(),
  line_total_cents: z.number().int(),
});

export const PurchaseOrderCardDataSchema = z.object({
  po_id: z.string(),
  supplier_id: z.string(),
  supplier_name: z.string(),
  status: z.enum(["draft", "submitted", "received", "cancelled"]),
  total_cents: z.number().int(),
  notes: z.string(),
  created_by: z.string(),
  created_at: z.string(),
  items: z.array(PurchaseOrderItemSchema),
});

export type PurchaseOrderCardData = z.infer<typeof PurchaseOrderCardDataSchema>;

export const InventoryDashboardDataSchema = z.object({
  kpis: z.object({
    totalSkus: z.number().int(),
    lowStockCount: z.number().int(),
    totalStockValueCents: z.number().int(),
    openPoCount: z.number().int(),
    openPoValueCents: z.number().int(),
  }),
  lowStockItems: z.array(
    z.object({
      product_id: z.string(),
      sku: z.string(),
      name: z.string(),
      stock_on_hand: z.number().int(),
      reorder_point: z.number().int(),
      deficit: z.number().int(),
    }),
  ),
  spendBySupplier: z.array(
    z.object({
      supplier_id: z.string(),
      supplier_name: z.string(),
      po_count: z.number().int(),
      total_cents: z.number().int(),
    }),
  ),
  recentMovements: z.array(
    z.object({
      movement_id: z.string(),
      sku: z.string(),
      product_name: z.string(),
      delta: z.number().int(),
      reason: z.string(),
      created_at: z.string(),
    }),
  ),
});

export type InventoryDashboardData = z.infer<typeof InventoryDashboardDataSchema>;
