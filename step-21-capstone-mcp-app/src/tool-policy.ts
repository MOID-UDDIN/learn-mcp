import { z } from "zod";

const read = ["inventory:read"] as const;
const write = ["inventory:write"] as const;
const admin = { scopes: write, admin: true } as const;

export const toolPolicy = {
  list_stock: { scopes: read },
  list_suppliers: { scopes: read },
  list_purchase_orders: { scopes: read },
  get_purchase_order: { scopes: read },
  show_reorder_form: { scopes: read },
  show_inventory_dashboard: { scopes: read },
  view_po_draft: { scopes: read },
  get_reorder_playbook: { scopes: read },
  list_my_companies: { scopes: read },
  adjust_stock: { scopes: write },
  add_to_po_draft: { scopes: write },
  clear_po_draft: { scopes: write },
  submit_po_draft: { scopes: write },
  create_purchase_order: { scopes: write },
  receive_purchase_order: admin,
  cancel_purchase_order: admin,
  update_company_playbook: admin,
  list_company_members: { scopes: ["inventory:read", "members:read"], admin: true },
  invite_member: admin,
  remove_member: admin,
} satisfies Record<string, { scopes: readonly string[]; admin?: boolean }>;

export const toolCall = z.object({
  method: z.literal("tools/call"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  params: z.object({ name: z.string().max(128), arguments: z.unknown().optional() }),
});

export function getToolPolicy(name: string): { scopes: readonly string[]; admin?: boolean } | undefined {
  if (!Object.hasOwn(toolPolicy, name)) return undefined;
  return toolPolicy[name as keyof typeof toolPolicy];
}
