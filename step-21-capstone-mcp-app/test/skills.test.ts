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
      params: { name, arguments: args, _meta: envelopeMeta("vitest-step21-skills") },
    }),
  });
}

describe("Skills over MCP and plain-tool fallback", () => {
  it("serves tenant-scoped playbook via get_reorder_playbook fallback", async () => {
    const session = await provisionOAuthAccessToken();
    await seedInventoryForOrg(session.orgId, `sk_${crypto.randomUUID().slice(0, 6)}`);

    const fallbackResp = await callTool(session.accessToken, "get_reorder_playbook");
    expect(fallbackResp.status).toBe(200);
    const fallbackText = await fallbackResp.text();
    expect(fallbackText).toContain("Company Reorder Playbook");
    expect(fallbackText).toContain("Data Only");
    expect(fallbackText).toContain("Reorder to 2x reorder_point");
  });
});
