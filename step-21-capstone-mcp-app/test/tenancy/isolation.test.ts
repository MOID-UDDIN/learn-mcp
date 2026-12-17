import { describe, expect, it } from "vitest";
import {
  BASE_URL,
  envelopeMeta,
  fetchWithFixtureConfirmation,
  mcpHeaders,
  provisionOAuthAccessToken,
} from "../helpers/oauth-test-helper";
import { seedInventoryForOrg } from "../helpers/inventory-test-helper";

async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  return fetchWithFixtureConfirmation(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: mcpHeaders(token, "tools/call", name),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, _meta: envelopeMeta("vitest-step21-tenancy") },
    }),
  });
}

describe("Cross-tenant isolation across two sample companies", () => {
  it("never leaks products, suppliers, or purchase orders between two companies", async () => {
    const sessionA = await provisionOAuthAccessToken();
    const sessionB = await provisionOAuthAccessToken();

    const tagA = `compA_${crypto.randomUUID().slice(0, 6)}`;
    const tagB = `compB_${crypto.randomUUID().slice(0, 6)}`;
    const dataA = await seedInventoryForOrg(sessionA.orgId, tagA);
    const dataB = await seedInventoryForOrg(sessionB.orgId, tagB);

    const aStock = await (await callTool(sessionA.accessToken, "list_stock")).text();
    expect(aStock).toContain(`SKU-${tagA}-OK`);
    expect(aStock).not.toContain(`SKU-${tagB}-OK`);

    const bStock = await (await callTool(sessionB.accessToken, "list_stock")).text();
    expect(bStock).toContain(`SKU-${tagB}-OK`);
    expect(bStock).not.toContain(`SKU-${tagA}-OK`);

    const aSuppliers = await (await callTool(sessionA.accessToken, "list_suppliers")).text();
    expect(aSuppliers).toContain(dataA.supplierId);
    expect(aSuppliers).not.toContain(dataB.supplierId);

    const bOrders = await (await callTool(sessionB.accessToken, "list_purchase_orders")).text();
    expect(bOrders).toContain(dataB.poId);
    expect(bOrders).not.toContain(dataA.poId);
  });
});
