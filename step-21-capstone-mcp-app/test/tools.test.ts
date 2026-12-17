import { describe, expect, it } from "vitest";
import {
  BASE_URL,
  envelopeMeta,
  fetchWithFixtureConfirmation,
  mcpHeaders,
  provisionOAuthAccessToken,
} from "./helpers/oauth-test-helper";
import { seedInventoryForOrg } from "./helpers/inventory-test-helper";

async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  return fetchWithFixtureConfirmation(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: mcpHeaders(token, "tools/call", name),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, _meta: envelopeMeta("vitest-step21-tools") },
    }),
  });
}

describe("Stockroom Inventory core tools & end-to-end PO lifecycle", () => {
  it("lists stock, adjusts stock, builds a DO draft, submits it as a PO, and renders KPI dashboard", async () => {
    const session = await provisionOAuthAccessToken();
    const tag = `t_${crypto.randomUUID().slice(0, 6)}`;
    const data = await seedInventoryForOrg(session.orgId, tag);

    const stockResp = await callTool(session.accessToken, "list_stock", { low_stock_only: true });
    expect(stockResp.status).toBe(200);
    expect(await stockResp.text()).toContain(`SKU-${tag}-LOW`);

    const supResp = await callTool(session.accessToken, "list_suppliers");
    expect(supResp.status).toBe(200);
    expect(await supResp.text()).toContain(`Supplier ${tag}`);

    const formResp = await callTool(session.accessToken, "show_reorder_form");
    expect(formResp.status).toBe(200);
    expect(await formResp.text()).toContain("Reorder form ready");

    const draftResp = await callTool(session.accessToken, "add_to_po_draft", {
      supplier_id: data.supplierId,
      notes: "End-to-end test draft",
      items: [{ product_id: data.lowProductId, quantity: 10 }],
    });
    expect(draftResp.status).toBe(200);
    expect(await draftResp.text()).toContain(data.supplierId);

    const submitResp = await callTool(session.accessToken, "submit_po_draft");
    expect(submitResp.status).toBe(200);
    expect(await submitResp.text()).toContain("Submitted draft as purchase order");

    const dashResp = await callTool(session.accessToken, "show_inventory_dashboard");
    expect(dashResp.status).toBe(200);
    expect(await dashResp.text()).toContain("Inventory KPIs:");
  });

  it("returns the post-update status when receiving or cancelling a purchase order", async () => {
    const session = await provisionOAuthAccessToken();
    const tag = `t_${crypto.randomUUID().slice(0, 6)}`;
    const data = await seedInventoryForOrg(session.orgId, tag);

    const createResp = await callTool(session.accessToken, "create_purchase_order", {
      supplier_id: data.supplierId,
      items: [{ product_id: data.lowProductId, quantity: 3 }],
    });
    expect(createResp.status).toBe(200);
    const createdText = await createResp.text();
    expect(createdText).toContain("Submitted purchase order");
    expect(createdText).toContain('"status":"submitted"');
    const poId = createdText.match(/"po_id":"([^"]+)"/)![1];

    // Receive must report the status this transaction just wrote, not the
    // previously committed 'submitted' row read from a second connection.
    const receiveResp = await callTool(session.accessToken, "receive_purchase_order", { po_id: poId });
    expect(receiveResp.status).toBe(200);
    const receivedText = await receiveResp.text();
    expect(receivedText).toContain("Received purchase order");
    expect(receivedText).toContain('"status":"received"');

    // Cancel a fresh order and require the returned card to say 'cancelled'.
    const secondCreate = await callTool(session.accessToken, "create_purchase_order", {
      supplier_id: data.supplierId,
      items: [{ product_id: data.productId, quantity: 2 }],
    });
    const secondText = await secondCreate.text();
    const secondPoId = secondText.match(/"po_id":"([^"]+)"/)![1];
    const cancelResp = await callTool(session.accessToken, "cancel_purchase_order", { po_id: secondPoId });
    expect(cancelResp.status).toBe(200);
    const cancelledText = await cancelResp.text();
    expect(cancelledText).toContain("Cancelled purchase order");
    expect(cancelledText).toContain('"status":"cancelled"');
  });

  it("keeps the Durable Object draft when submitting it fails", async () => {
    const session = await provisionOAuthAccessToken();
    const tag = `t_${crypto.randomUUID().slice(0, 6)}`;

    // Draft points at a supplier that does not exist in this company.
    const draftResp = await callTool(session.accessToken, "add_to_po_draft", {
      supplier_id: "sup_does_not_exist",
      items: [{ product_id: "prod_missing", quantity: 4 }],
    });
    expect(draftResp.status).toBe(200);

    const submitResp = await callTool(session.accessToken, "submit_po_draft");
    expect(submitResp.status).toBe(200);
    const submitText = await submitResp.text();
    expect(submitText).toContain("isError");
    expect(submitText).toContain("not found");

    // The failed submit must not have destroyed the saved draft.
    const viewResp = await callTool(session.accessToken, "view_po_draft");
    const viewText = await viewResp.text();
    expect(viewText).toContain("sup_does_not_exist");
    expect(viewText).toContain("prod_missing");
  });
});
