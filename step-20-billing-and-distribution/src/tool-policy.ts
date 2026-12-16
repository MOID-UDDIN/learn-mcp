import { z } from "zod";

const read = ["sales:read"] as const;
const write = ["sales:write"] as const;
const admin = { scopes: write, admin: true } as const;

export const toolPolicy = {
  list_recent_events: { scopes: read },
  list_company_members: { scopes: ["sales:read", "members:read"], admin: true },
  describe_schema: { scopes: read },
  answer_business_question: { scopes: read },
  compare_designs: { scopes: read },
  show_sales_dashboard: { scopes: read },
  list_orders: { scopes: read },
  get_sales_summary: { scopes: read },
  show_order_form: { scopes: read },
  create_order: { scopes: write },
  add_to_draft: { scopes: write },
  view_draft: { scopes: read },
  clear_draft: { scopes: write },
  submit_draft: { scopes: write },
  list_my_companies: { scopes: read },
  get_company_settings: { scopes: read },
  update_company_settings: admin,
  update_company_playbook: admin,
  invite_member: admin,
  remove_member: admin,
  search_sales_policy: { scopes: read },
  find_products: { scopes: read },
  add_policy_document: { scopes: ["sales:read", "sales:write"], admin: true },
  bulk_import_orders: { scopes: write, import: true },
  get_import_status: { scopes: read },
  generate_sales_report: { scopes: write },
  start_sales_report: { scopes: write },
  get_report_status: { scopes: read },
  approve_report: admin,
  get_my_plan: { scopes: read },
  upgrade_plan: admin,
} satisfies Record<string, { scopes: readonly string[]; admin?: boolean; import?: boolean }>;

export const toolCall = z.object({
  method: z.literal("tools/call"),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  params: z.object({ name: z.string().max(128), arguments: z.unknown().optional() }),
});

export function getToolPolicy(name: string): { scopes: readonly string[]; admin?: boolean; import?: boolean } | undefined {
  if (!Object.hasOwn(toolPolicy, name)) return undefined;
  return toolPolicy[name as keyof typeof toolPolicy];
}
