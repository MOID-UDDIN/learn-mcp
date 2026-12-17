import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  BASE_URL,
  envelopeMeta,
  fetchWithFixtureConfirmation,
  mcpHeaders,
  provisionOAuthAccessToken,
} from "./helpers/oauth-test-helper";
import { seedInventoryForOrg } from "./helpers/inventory-test-helper";

async function postTool(
  token: string | null,
  name: string,
  args: Record<string, unknown> = {},
  autoConfirm = false,
) {
  const fn = autoConfirm ? fetchWithFixtureConfirmation : exports.default.fetch.bind(exports.default);
  return fn(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: mcpHeaders(token, "tools/call", name),
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args, _meta: envelopeMeta("vitest-step21-security") },
    }),
  });
}

describe("Security hardening & threat model controls", () => {
  it("rejects unauthenticated /mcp requests with 401", async () => {
    const resp = await postTool(null, "list_stock");
    expect(resp.status).toBe(401);
  });

  it("enforces least-privilege scopes and manager-only roles", async () => {
    const readSession = await provisionOAuthAccessToken({ scope: "openid inventory:read" });
    const writeDenied = await postTool(readSession.accessToken, "adjust_stock", {
      product_id: "prod_any",
      delta: 1,
      reason: "adjustment",
    });
    expect(writeDenied.status).toBe(403);

    const staffSession = await provisionOAuthAccessToken();
    await env.AUTH_DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`)
      .bind(staffSession.userId, staffSession.orgId)
      .run();

    const managerDenied = await postTool(staffSession.accessToken, "receive_purchase_order", {
      po_id: "po_any",
    });
    expect(managerDenied.status).toBe(403);
  });

  it("refuses foreign-tenant IDs without leaking existence", async () => {
    const sessionA = await provisionOAuthAccessToken();
    const sessionB = await provisionOAuthAccessToken();
    const dataB = await seedInventoryForOrg(sessionB.orgId, `secb_${crypto.randomUUID().slice(0, 6)}`);

    const resp = await postTool(sessionA.accessToken, "get_purchase_order", { po_id: dataB.poId });
    expect(resp.status).toBe(200);
    const text = await resp.text();
    expect(text).toContain("not found");
    expect(text).not.toContain("Supplier");
  });

  it("requires confirmation for destructive/costly actions and blocks token replay", async () => {
    const session = await provisionOAuthAccessToken();
    const data = await seedInventoryForOrg(session.orgId, `secc_${crypto.randomUUID().slice(0, 6)}`);

    const challengeResp = await postTool(session.accessToken, "create_purchase_order", {
      supplier_id: data.supplierId,
      items: [{ product_id: data.lowProductId, quantity: 5 }],
    });
    expect(challengeResp.status).toBe(200);
    const challengeText = await challengeResp.text();
    expect(challengeText).toContain("Type ORDER to confirm");
    const match = challengeText.match(/confirmation_token: (v1\.[\w-]+\.[\w-]+)/);
    expect(match).toBeTruthy();
    const confToken = match![1];

    const okResp = await postTool(session.accessToken, "create_purchase_order", {
      supplier_id: data.supplierId,
      items: [{ product_id: data.lowProductId, quantity: 5 }],
      confirmation: "ORDER",
      confirmation_token: confToken,
    });
    expect(okResp.status).toBe(200);
    expect(await okResp.text()).toContain("Submitted purchase order");

    const replayResp = await postTool(session.accessToken, "create_purchase_order", {
      supplier_id: data.supplierId,
      items: [{ product_id: data.lowProductId, quantity: 5 }],
      confirmation: "ORDER",
      confirmation_token: confToken,
    });
    expect(replayResp.status).toBe(200);
    expect(await replayResp.text()).toContain("isError");
  });
});
