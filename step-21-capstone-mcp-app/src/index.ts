import { AsyncLocalStorage } from "node:async_hooks";
import { requireMcpAuth } from "@better-auth/mcp";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import {
  createAuth,
  getCanonicalMcpResource,
  isAdminRole,
  verifyUserOrgMembership,
} from "./auth";
import { handleAuthUiRequest } from "./auth-ui";
import { confirmationFields, requireConfirmation } from "./confirmation";
import {
  InventoryDashboardDataSchema,
  PurchaseOrderCardDataSchema,
  ReorderFormDataSchema,
  StockTableDataSchema,
} from "./contracts/widgets";
import {
  adjustStock,
  cancelPurchaseOrder,
  createPurchaseOrder,
  getInventoryDashboard,
  getPurchaseOrder,
  getReorderFormData,
  listPurchaseOrders,
  listStock,
  listSuppliers,
  receivePurchaseOrder,
} from "./inventory";
import { PasswordKdf } from "./password-kdf";
import {
  createInventorySkillsExtension,
  loadCompanyPlaybook,
  renderCompanyPlaybookSkillMd,
  upsertCompanyPlaybook,
} from "./skills/skills";
import { auditTool, auditedOutcome, sanitizeErrorMessage } from "./telemetry";
import type { TenantContext } from "./tenant";
import { getToolPolicy, toolCall } from "./tool-policy";
import {
  getUserStateStub,
  rateLimitErrorResult,
  UserState,
} from "./user-state";
import { INVENTORY_DASHBOARD_HTML } from "./widgets/generated/inventory-dashboard";
import { PO_CARD_HTML } from "./widgets/generated/po-card";
import { REORDER_FORM_HTML } from "./widgets/generated/reorder-form";
import { STOCK_TABLE_HTML } from "./widgets/generated/stock-table";

export { PasswordKdf, UserState };

interface RequestState {
  env: Env;
  auth: TenantContext;
}

const requestStorage = new AsyncLocalStorage<RequestState>();

function getCtx(): RequestState {
  const state = requestStorage.getStore();
  if (!state) {
    throw new Error("Request context is unavailable outside an authenticated MCP call.");
  }
  return state;
}

const STOCK_TABLE_URI = "ui://stockroom/stock-table.html";
const REORDER_FORM_URI = "ui://stockroom/reorder-form.html";
const PO_CARD_URI = "ui://stockroom/po-card.html";
const INVENTORY_DASHBOARD_URI = "ui://stockroom/inventory-dashboard.html";

const MCP_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version, DPoP",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
};

function jsonRpcErrorResponse(
  status: number,
  code: number,
  message: string,
  id: string | number | null = null,
): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }),
    {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...MCP_CORS_HEADERS,
      },
    },
  );
}

function extractScopes(rawScope: unknown): Set<string> {
  if (typeof rawScope !== "string") return new Set();
  return new Set(rawScope.split(/\s+/).filter(Boolean));
}

async function readMcpMessage(request: Request): Promise<unknown> {
  try {
    const clone = request.clone();
    const text = await clone.text();
    if (!text || text.length > 1_048_576) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function recoverableError(err: unknown) {
  return {
    isError: true as const,
    content: [{ type: "text" as const, text: sanitizeErrorMessage(err) }],
  };
}

function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "Stockroom Inventory",
    version: "1.0.0",
  });

  createInventorySkillsExtension(() => getCtx()).attach(server);

  // ---------------------------------------------------------------------------
  // UI Resources (MCP Apps)
  // ---------------------------------------------------------------------------

  const uiResources: Array<[string, string, string]> = [
    [STOCK_TABLE_URI, "Stock Table", STOCK_TABLE_HTML],
    [REORDER_FORM_URI, "Reorder Form", REORDER_FORM_HTML],
    [PO_CARD_URI, "Purchase Order Card", PO_CARD_HTML],
    [INVENTORY_DASHBOARD_URI, "Inventory KPI Dashboard", INVENTORY_DASHBOARD_HTML],
  ];

  for (const [uri, title, html] of uiResources) {
    server.registerResource(
      title,
      uri,
      { mimeType: RESOURCE_MIME_TYPE },
      async () => ({
        contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
      }),
    );
  }

  // ---------------------------------------------------------------------------
  // Core Inventory & Supplier Tools
  // ---------------------------------------------------------------------------

  server.registerTool(
    "list_stock",
    {
      title: "List Stock Levels",
      description:
        "Show current inventory products, SKUs, stock on hand, reorder points, and preferred suppliers in an interactive stock table. Use low_stock_only=true to find items needing reorder.",
      inputSchema: {
        low_stock_only: z.boolean().optional().describe("Return only products at or below reorder_point."),
        category: z.string().max(64).optional().describe("Filter by product category."),
        search: z.string().max(100).optional().describe("Search by product name or SKU."),
      },
      outputSchema: StockTableDataSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: STOCK_TABLE_URI } },
    },
    async (args) => {
      const { env, auth } = getCtx();
      try {
        const data = await listStock(env, auth, {
          lowStockOnly: args.low_stock_only,
          category: args.category,
          search: args.search,
        });
        return {
          content: [
            {
              type: "text" as const,
              text: `Found ${data.totalCount} product(s) (${data.lowStockCount} low stock).`,
            },
          ],
          structuredContent: data,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "list_suppliers",
    {
      title: "List Suppliers",
      description: "List all suppliers for the active company with lead times and payment terms.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const { env, auth } = getCtx();
      try {
        const suppliers = await listSuppliers(env, auth);
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ suppliers }, null, 2) }],
          structuredContent: { suppliers },
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "adjust_stock",
    {
      title: "Adjust Stock Level",
      description:
        "Record a stock movement (receipt, sale, adjustment, or return) and atomically update stock_on_hand in Neon.",
      inputSchema: {
        product_id: z.string().min(1).max(128),
        delta: z.number().int().refine((n) => n !== 0, "delta must be non-zero"),
        reason: z.enum(["receipt", "sale", "adjustment", "return"]),
        reference_id: z.string().max(128).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      const { env, auth } = getCtx();
      const quota = await getUserStateStub(env, auth).checkAndConsumeWriteLimit();
      if (!quota.allowed) return rateLimitErrorResult(quota);

      try {
        const res = await adjustStock(env, auth, args);
        return {
          content: [
            {
              type: "text" as const,
              text: `Adjusted ${res.product.sku} from ${res.previous_stock} to ${res.new_stock} (${res.movement_id}).`,
            },
          ],
          structuredContent: res,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "show_reorder_form",
    {
      title: "Show Reorder Form",
      description:
        "Open the interactive reorder and purchase-order form preloaded with the company's suppliers and products.",
      inputSchema: {
        supplier_id: z.string().max(128).optional(),
        items: z
          .array(z.object({ product_id: z.string().min(1), quantity: z.number().int().positive() }))
          .max(25)
          .optional(),
      },
      outputSchema: ReorderFormDataSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: REORDER_FORM_URI } },
    },
    async (args) => {
      const { env, auth } = getCtx();
      try {
        const data = await getReorderFormData(env, auth, args);
        return {
          content: [
            {
              type: "text" as const,
              text: `Reorder form ready with ${data.suppliers.length} supplier(s) and ${data.products.length} product(s).`,
            },
          ],
          structuredContent: data,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "list_purchase_orders",
    {
      title: "List Purchase Orders",
      description: "List purchase orders for the active company, optionally filtered by status.",
      inputSchema: {
        status: z.enum(["draft", "submitted", "received", "cancelled"]).optional(),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async (args) => {
      const { env, auth } = getCtx();
      try {
        const orders = await listPurchaseOrders(env, auth, args.status);
        return {
          content: [{ type: "text" as const, text: JSON.stringify({ orders }, null, 2) }],
          structuredContent: { orders },
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "get_purchase_order",
    {
      title: "View Purchase Order",
      description:
        "View full details and line items for a single purchase order in an interactive purchase-order card.",
      inputSchema: {
        po_id: z.string().min(1).max(128),
      },
      outputSchema: PurchaseOrderCardDataSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: PO_CARD_URI } },
    },
    async (args) => {
      const { env, auth } = getCtx();
      try {
        const po = await getPurchaseOrder(env, auth, args.po_id);
        if (!po) {
          return recoverableError(new Error(`Purchase order "${args.po_id}" was not found.`));
        }
        return {
          content: [
            {
              type: "text" as const,
              text: `Purchase order ${po.po_id} (${po.status}) for ${po.supplier_name}: $${(po.total_cents / 100).toFixed(2)}.`,
            },
          ],
          structuredContent: po,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "create_purchase_order",
    {
      title: "Create Purchase Order",
      description:
        "Submit a new purchase order to a supplier. Requires explicit user confirmation (type ORDER) before committing.",
      inputSchema: {
        supplier_id: z.string().min(1).max(128),
        items: z
          .array(z.object({ product_id: z.string().min(1), quantity: z.number().int().positive() }))
          .min(1)
          .max(50),
        notes: z.string().max(500).optional(),
        ...confirmationFields,
      },
      outputSchema: PurchaseOrderCardDataSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      _meta: { ui: { resourceUri: PO_CARD_URI } },
    },
    async (args, ctx) => {
      const { env, auth } = getCtx();
      const confirmed = await requireConfirmation(
        env,
        auth,
        ctx,
        "create_purchase_order",
        [args.supplier_id, args.items, args.notes ?? ""],
        `Submit purchase order to ${args.supplier_id} with ${args.items.length} line item(s)?`,
        "ORDER",
        args,
      );
      if (confirmed) return confirmed;

      const quota = await getUserStateStub(env, auth).checkAndConsumeWriteLimit();
      if (!quota.allowed) return rateLimitErrorResult(quota);

      try {
        const po = await createPurchaseOrder(env, auth, args);
        return {
          content: [
            {
              type: "text" as const,
              text: `Submitted purchase order ${po.po_id} to ${po.supplier_name} ($${(po.total_cents / 100).toFixed(2)}).`,
            },
          ],
          structuredContent: po,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "receive_purchase_order",
    {
      title: "Receive Purchase Order",
      description:
        "Manager-only: mark a submitted purchase order as received and increment stock_on_hand for every line item.",
      inputSchema: {
        po_id: z.string().min(1).max(128),
      },
      outputSchema: PurchaseOrderCardDataSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      _meta: { ui: { resourceUri: PO_CARD_URI } },
    },
    async (args) => {
      const { env, auth } = getCtx();
      // Defense in depth: the /mcp policy gate already enforces this, but the
      // handler re-checks the live role so the tool cannot act on a stale one.
      if (!isAdminRole(auth.role)) {
        return recoverableError(new Error("Only a company manager can receive purchase orders."));
      }
      const quota = await getUserStateStub(env, auth).checkAndConsumeWriteLimit();
      if (!quota.allowed) return rateLimitErrorResult(quota);

      try {
        const po = await receivePurchaseOrder(env, auth, args.po_id);
        return {
          content: [
            {
              type: "text" as const,
              text: `Received purchase order ${po.po_id}; stock levels updated for ${po.items.length} SKU(s).`,
            },
          ],
          structuredContent: po,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "cancel_purchase_order",
    {
      title: "Cancel Purchase Order",
      description:
        "Manager-only: cancel an open purchase order. Requires explicit confirmation (type CANCEL).",
      inputSchema: {
        po_id: z.string().min(1).max(128),
        ...confirmationFields,
      },
      outputSchema: PurchaseOrderCardDataSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
      _meta: { ui: { resourceUri: PO_CARD_URI } },
    },
    async (args, ctx) => {
      const { env, auth } = getCtx();
      if (!isAdminRole(auth.role)) {
        return recoverableError(new Error("Only a company manager can cancel purchase orders."));
      }
      const confirmed = await requireConfirmation(
        env,
        auth,
        ctx,
        "cancel_purchase_order",
        [args.po_id],
        `Cancel purchase order ${args.po_id}?`,
        "CANCEL",
        args,
      );
      if (confirmed) return confirmed;

      const quota = await getUserStateStub(env, auth).checkAndConsumeWriteLimit();
      if (!quota.allowed) return rateLimitErrorResult(quota);

      try {
        const po = await cancelPurchaseOrder(env, auth, args.po_id);
        return {
          content: [{ type: "text" as const, text: `Cancelled purchase order ${po.po_id}.` }],
          structuredContent: po,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "show_inventory_dashboard",
    {
      title: "Show Inventory Dashboard",
      description:
        "Show the executive KPI dashboard: total SKUs, low-stock alerts, stock valuation, open POs, supplier spend, and recent stock movements.",
      inputSchema: {},
      outputSchema: InventoryDashboardDataSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      _meta: { ui: { resourceUri: INVENTORY_DASHBOARD_URI } },
    },
    async () => {
      const { env, auth } = getCtx();
      try {
        const data = await getInventoryDashboard(env, auth);
        return {
          content: [
            {
              type: "text" as const,
              text: `Inventory KPIs: ${data.kpis.totalSkus} SKUs, ${data.kpis.lowStockCount} low stock, $${(data.kpis.totalStockValueCents / 100).toFixed(2)} stock value, ${data.kpis.openPoCount} open PO(s).`,
            },
          ],
          structuredContent: data,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Extra 1: Durable Objects — Multi-turn PO Drafts
  // ---------------------------------------------------------------------------

  server.registerTool(
    "add_to_po_draft",
    {
      title: "Add Items to PO Draft",
      description:
        "Save or append line items to your persistent per-user purchase-order draft in Durable Object storage across multiple messages.",
      inputSchema: {
        supplier_id: z.string().max(128).optional(),
        notes: z.string().max(500).optional(),
        items: z
          .array(z.object({ product_id: z.string().min(1), quantity: z.number().int().positive() }))
          .min(1)
          .max(25),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      const { env, auth } = getCtx();
      const stub = getUserStateStub(env, auth);
      const quota = await stub.checkAndConsumeWriteLimit();
      if (!quota.allowed) return rateLimitErrorResult(quota);

      try {
        const res = await stub.addToPoDraft(args);
        return {
          content: [
            {
              type: "text" as const,
              text: `Draft ${res.draft.draftId} for supplier ${res.draft.supplierId} now has ${res.draft.items.length} item(s).`,
            },
          ],
          structuredContent: res,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "view_po_draft",
    {
      title: "View PO Draft",
      description: "View your current multi-turn purchase-order draft stored in your Durable Object.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const { env, auth } = getCtx();
      const res = await getUserStateStub(env, auth).getPoDraft();
      return {
        content: [
          {
            type: "text" as const,
            text: res.draft
              ? JSON.stringify(res.draft, null, 2)
              : res.expired
                ? "Your previous PO draft expired after 24 hours."
                : "You have no active PO draft.",
          },
        ],
        structuredContent: res,
      };
    },
  );

  server.registerTool(
    "clear_po_draft",
    {
      title: "Clear PO Draft",
      description: "Discard your current purchase-order draft.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async () => {
      const { env, auth } = getCtx();
      const stub = getUserStateStub(env, auth);
      const quota = await stub.checkAndConsumeWriteLimit();
      if (!quota.allowed) return rateLimitErrorResult(quota);

      const cleared = await stub.clearPoDraft();
      return {
        content: [
          { type: "text" as const, text: cleared ? "Cleared your PO draft." : "No active PO draft to clear." },
        ],
        structuredContent: { cleared },
      };
    },
  );

  server.registerTool(
    "submit_po_draft",
    {
      title: "Submit PO Draft",
      description:
        "Convert your active Durable Object PO draft into a submitted purchase order in Neon. Requires explicit confirmation (type SUBMIT).",
      inputSchema: {
        ...confirmationFields,
      },
      outputSchema: PurchaseOrderCardDataSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      _meta: { ui: { resourceUri: PO_CARD_URI } },
    },
    async (args, ctx) => {
      const { env, auth } = getCtx();
      const stub = getUserStateStub(env, auth);
      const preview = await stub.getPoDraft();
      if (!preview.draft) {
        return recoverableError(
          new Error(
            preview.expired
              ? "Your PO draft expired after 24 hours. Start a new draft with add_to_po_draft."
              : "No active PO draft found. Add items with add_to_po_draft first.",
          ),
        );
      }

      const confirmed = await requireConfirmation(
        env,
        auth,
        ctx,
        "submit_po_draft",
        [preview.draft.draftId, preview.draft.supplierId, preview.draft.items],
        `Submit draft ${preview.draft.draftId} (${preview.draft.items.length} item(s)) to ${preview.draft.supplierId}?`,
        "SUBMIT",
        args,
      );
      if (confirmed) return confirmed;

      const quota = await stub.checkAndConsumeWriteLimit();
      if (!quota.allowed) return rateLimitErrorResult(quota);

      // Create the purchase order first: if the insert fails (unknown supplier
      // or product), the user's saved draft stays intact in the Durable Object
      // instead of being destroyed by an eager consume.
      try {
        const po = await createPurchaseOrder(env, auth, {
          supplier_id: preview.draft.supplierId,
          items: preview.draft.items,
          notes: preview.draft.notes,
        });
        const consumed = await stub.consumePoDraft();
        return {
          content: [
            {
              type: "text" as const,
              text: `Submitted draft as purchase order ${po.po_id} ($${(po.total_cents / 100).toFixed(2)}).${consumed.draft ? "" : " (Note: the draft had already expired and was cleared.)"}`,
            },
          ],
          structuredContent: po,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Extra 2: Skills over MCP fallback + Playbook Admin
  // ---------------------------------------------------------------------------

  server.registerTool(
    "get_reorder_playbook",
    {
      title: "Get Reorder Playbook",
      description:
        "Fallback tool for clients without Skills over MCP: returns the company's reorder rules, approval thresholds, and supplier notes.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const { env, auth } = getCtx();
      try {
        const playbook = await loadCompanyPlaybook(env, auth);
        const markdown = renderCompanyPlaybookSkillMd(playbook);
        return {
          content: [{ type: "text" as const, text: markdown }],
          structuredContent: { playbook, markdown },
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  server.registerTool(
    "update_company_playbook",
    {
      title: "Update Company Playbook",
      description: "Manager-only: update the company's reorder rules, approvers, and supplier notes.",
      inputSchema: {
        reorder_rules: z.string().min(1).max(2000),
        approvers: z.string().min(1).max(1000),
        supplier_notes: z.string().max(2000).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (args) => {
      const { env, auth } = getCtx();
      if (!isAdminRole(auth.role)) {
        return recoverableError(new Error("Only a company manager can update the company playbook."));
      }
      const quota = await getUserStateStub(env, auth).checkAndConsumeWriteLimit();
      if (!quota.allowed) return rateLimitErrorResult(quota);

      try {
        const record = await upsertCompanyPlaybook(env, auth, {
          reorder_rules: args.reorder_rules,
          approvers: args.approvers,
          supplier_notes: args.supplier_notes ?? "",
        });
        return {
          content: [{ type: "text" as const, text: "Updated company reorder playbook." }],
          structuredContent: record,
        };
      } catch (err) {
        return recoverableError(err);
      }
    },
  );

  // ---------------------------------------------------------------------------
  // Company & Member Governance Tools
  // ---------------------------------------------------------------------------

  server.registerTool(
    "list_my_companies",
    {
      title: "List My Companies",
      description: "List the companies the signed-in user belongs to and show the active company.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const { env, auth } = getCtx();
      const rows = await env.AUTH_DB.prepare(
        `SELECT o.id, o.name, o.slug, m.role
         FROM member m
         JOIN organization o ON o.id = m.organizationId
         WHERE m.userId = ?
         ORDER BY o.name ASC`,
      )
        .bind(auth.userId)
        .all<{ id: string; name: string; slug: string; role: string }>();

      return {
        content: [
          {
            type: "text" as const,
            text: `Active company: ${auth.orgId} (role: ${auth.role}). Total memberships: ${rows.results.length}.`,
          },
        ],
        structuredContent: {
          activeOrgId: auth.orgId,
          activeRole: auth.role,
          companies: rows.results,
        },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description: "Manager-only: list members and roles in the active company.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async () => {
      const { env, auth } = getCtx();
      if (!isAdminRole(auth.role)) {
        return recoverableError(new Error("Only a company manager can list company members."));
      }
      const rows = await env.AUTH_DB.prepare(
        `SELECT m.id, m.userId, m.role, u.email, u.name
         FROM member m
         JOIN "user" u ON u.id = m.userId
         WHERE m.organizationId = ?
         ORDER BY u.email ASC`,
      )
        .bind(auth.orgId)
        .all<{ id: string; userId: string; role: string; email: string; name: string }>();

      return {
        content: [{ type: "text" as const, text: JSON.stringify({ members: rows.results }, null, 2) }],
        structuredContent: { members: rows.results },
      };
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite Company Member",
      description: "Manager-only: invite a user by email to the active company.",
      inputSchema: {
        email: z.string().email(),
        role: z.enum(["member", "admin"]),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async (args) => {
      const { env, auth } = getCtx();
      if (!isAdminRole(auth.role)) {
        return recoverableError(new Error("Only a company manager can invite members."));
      }
      const quota = await getUserStateStub(env, auth).checkAndConsumeWriteLimit();
      if (!quota.allowed) return rateLimitErrorResult(quota);

      const invitationId = `inv_${crypto.randomUUID().slice(0, 12)}`;
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      await env.AUTH_DB.prepare(
        `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, inviterId)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
        .bind(invitationId, auth.orgId, args.email.toLowerCase(), args.role, expiresAt, auth.userId)
        .run();

      return {
        content: [{ type: "text" as const, text: `Invited ${args.email} as ${args.role} (${invitationId}).` }],
        structuredContent: { invitationId, email: args.email, role: args.role },
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove Company Member",
      description: "Manager-only: remove a member from the active company. Requires confirmation (type REMOVE).",
      inputSchema: {
        user_id: z.string().min(1).max(128),
        ...confirmationFields,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async (args, ctx) => {
      const { env, auth } = getCtx();
      if (!isAdminRole(auth.role)) {
        return recoverableError(new Error("Only a company manager can remove members."));
      }
      if (args.user_id === auth.userId) {
        return recoverableError(new Error("You cannot remove yourself from the active company."));
      }

      const confirmed = await requireConfirmation(
        env,
        auth,
        ctx,
        "remove_member",
        [args.user_id],
        `Remove user ${args.user_id} from the active company?`,
        "REMOVE",
        args,
      );
      if (confirmed) return confirmed;

      const quota = await getUserStateStub(env, auth).checkAndConsumeWriteLimit();
      if (!quota.allowed) return rateLimitErrorResult(quota);

      const result = await env.AUTH_DB.prepare(
        `DELETE FROM member WHERE organizationId = ? AND userId = ?`,
      )
        .bind(auth.orgId, args.user_id)
        .run();

      if (!result.meta.changes) {
        return recoverableError(new Error(`Member "${args.user_id}" was not found.`));
      }

      return {
        content: [{ type: "text" as const, text: `Removed member ${args.user_id}.` }],
        structuredContent: { removedUserId: args.user_id },
      };
    },
  );

  return server;
}

const server = createMcpServer();
const mcpHandler = createMcpHandler(() => server);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return new Response(
        JSON.stringify({ ok: true, service: "learn-mcp-step-21", product: "Stockroom Inventory" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (
      url.pathname === "/login" ||
      url.pathname === "/login-submit" ||
      url.pathname === "/select-org" ||
      url.pathname === "/select-org-submit" ||
      url.pathname === "/consent" ||
      url.pathname === "/consent-submit" ||
      url.pathname === "/accept-invitation"
    ) {
      const uiResponse = await handleAuthUiRequest(request, env, () => createAuth(env));
      if (uiResponse) return uiResponse;
      return new Response("Method not allowed", { status: 405 });
    }

    const auth = createAuth(env);

    if (url.pathname === "/api/auth/oauth2/consent" && request.method === "POST") {
      return jsonRpcErrorResponse(403, -32603, "Direct POST to /api/auth/oauth2/consent is not permitted.");
    }

    if (url.pathname.startsWith("/.well-known/") || url.pathname.startsWith("/api/auth/")) {
      if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
        const resource = getCanonicalMcpResource(env.BETTER_AUTH_URL);
        const authServer = env.BETTER_AUTH_URL.replace(/\/+$/, "");
        return new Response(
          JSON.stringify({
            resource,
            authorization_servers: [`${authServer}/api/auth`],
            scopes_supported: ["openid", "profile", "email", "offline_access", "inventory:read", "inventory:write", "members:read"],
            bearer_methods_supported: ["header"],
          }),
          { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=3600", ...MCP_CORS_HEADERS } },
        );
      }
      return auth.handler(request);
    }

    if (url.pathname === "/mcp") {
      const resource = getCanonicalMcpResource(env.BETTER_AUTH_URL);
      const protectedHandler = requireMcpAuth(
        auth,
        async (authedRequest, claims) => {
          const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
          const userInfoAudience = `${env.BETTER_AUTH_URL.replace(/\/+$/, "")}/api/auth/oauth2/userinfo`;
          if (
            !audience.includes(resource) ||
            audience.some((value) => value !== resource && value !== userInfoAudience) ||
            typeof claims.exp !== "number" ||
            !Number.isFinite(claims.exp) ||
            claims.exp <= Date.now() / 1000
          ) {
            return jsonRpcErrorResponse(401, -32001, "Invalid access token audience or lifetime.");
          }

          const userId = typeof claims.sub === "string" ? claims.sub : "";
          const orgId = typeof claims.org_id === "string" ? claims.org_id : "";
          if (!userId || !orgId) {
            return jsonRpcErrorResponse(401, -32001, "Token is missing required sub or org_id claims.");
          }

          const membership = await verifyUserOrgMembership(env.AUTH_DB, userId, orgId);
          if (!membership) {
            return jsonRpcErrorResponse(403, -32003, "User is not an active member of the authorized company.");
          }

          if (!(await getUserStateStub(env, { userId, orgId }).consumeRequestQuota())) {
            return jsonRpcErrorResponse(429, -32000, "Too many requests. Retry in the next minute.");
          }

          const scopes = extractScopes(claims.scope);
          const toolStartedAt = performance.now();
          let auditedTool: string | undefined;

          if (authedRequest.method === "POST") {
            const message = await readMcpMessage(authedRequest);
            if (!message || Array.isArray(message) || typeof message !== "object") {
              return jsonRpcErrorResponse(400, -32600, "Expected a bounded JSON-RPC request object.");
            }
            const call = toolCall.safeParse(message);
            if (call.success) {
              const { id, params: { name } } = call.data;
              const policy = getToolPolicy(name);
              if (!policy) return jsonRpcErrorResponse(400, -32602, "Unknown tool.", id);
              auditedTool = name;

              const missing = policy.scopes.filter((s) => !scopes.has(s));
              if (missing.length) {
                auditTool(orgId, userId, name, "scope_denied", toolStartedAt);
                const resp = jsonRpcErrorResponse(403, -32003, `Insufficient scope. Required: ${policy.scopes.join(", ")}.`, id);
                resp.headers.set(
                  "WWW-Authenticate",
                  `Bearer error="insufficient_scope", scope="${policy.scopes.join(" ")}", resource_metadata="${new URL("/.well-known/oauth-protected-resource/mcp", resource).href}"`,
                );
                return resp;
              }
              if (policy.admin && !isAdminRole(membership.role)) {
                auditTool(orgId, userId, name, "role_denied", toolStartedAt);
                return jsonRpcErrorResponse(403, -32003, "Current company role cannot use this tool.", id);
              }
            }
          }

          const handlerHeaders = new Headers(authedRequest.headers);
          handlerHeaders.delete("Authorization");
          handlerHeaders.delete("DPoP");
          const handlerRequest = new Request(authedRequest, { headers: handlerHeaders });

          const mcpResponse = await requestStorage.run(
            {
              env,
              auth: {
                userId,
                orgId: membership.organizationId,
                role: membership.role,
                tier: "shared",
                databaseBindingName: "HYPERDRIVE",
                scopes,
              },
            },
            () => mcpHandler(handlerRequest, env, ctx),
          );

          if (auditedTool) {
            const name = auditedTool;
            ctx.waitUntil(
              auditedOutcome(mcpResponse.clone()).then((outcome) => {
                auditTool(orgId, userId, name, outcome, toolStartedAt);
              }),
            );
          }

          return mcpResponse;
        },
        { resource, requiredScopes: ["inventory:read"] },
      );

      const response = await protectedHandler(request);
      if (response.status === 401 && !request.headers.get("Authorization")) {
        const headers = new Headers(response.headers);
        const challenge = headers.get("WWW-Authenticate");
        if (challenge) {
          headers.set("WWW-Authenticate", challenge.replace(/scope="[^"]*"/, 'scope="inventory:read inventory:write members:read"'));
        }
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      }
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "private, no-store");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }

    return new Response("Not Found", { status: 404 });
  },
};
