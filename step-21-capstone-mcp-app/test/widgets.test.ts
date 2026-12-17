import { describe, expect, it } from "vitest";
import { STOCK_TABLE_HTML } from "../src/widgets/generated/stock-table";
import { REORDER_FORM_HTML } from "../src/widgets/generated/reorder-form";
import { PO_CARD_HTML } from "../src/widgets/generated/po-card";
import { INVENTORY_DASHBOARD_HTML } from "../src/widgets/generated/inventory-dashboard";
import {
  BASE_URL,
  envelopeMeta,
  fetchWithFixtureConfirmation,
  mcpHeaders,
  provisionOAuthAccessToken,
} from "./helpers/oauth-test-helper";

describe("MCP Apps widgets", () => {
  it("bundles all four widgets as self-contained single-file HTML with zero external requests", () => {
    const htmls = [
      ["stock-table", STOCK_TABLE_HTML],
      ["reorder-form", REORDER_FORM_HTML],
      ["po-card", PO_CARD_HTML],
      ["inventory-dashboard", INVENTORY_DASHBOARD_HTML],
    ] as const;

    for (const [name, html] of htmls) {
      expect(html, `${name} should be non-empty`).toContain("<!doctype html>");
      expect(html, `${name} should mount #root`).toContain('<div id="root"></div>');
      expect(html, `${name} must not load external scripts`).not.toMatch(/<script[^>]+src=/i);
      expect(html, `${name} must not load external stylesheets`).not.toMatch(/<link[^>]+href=/i);
    }
  });

  it("registers UI resources and links tools via _meta.ui.resourceUri", async () => {
    const session = await provisionOAuthAccessToken();

    const listToolsResp = await fetchWithFixtureConfirmation(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: mcpHeaders(session.accessToken, "tools/list"),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: { _meta: envelopeMeta("vitest-step21-widgets") },
      }),
    });
    expect(listToolsResp.status).toBe(200);
    const bodyText = await listToolsResp.text();
    expect(bodyText).toContain("ui://stockroom/stock-table.html");
    expect(bodyText).toContain("ui://stockroom/reorder-form.html");
    expect(bodyText).toContain("ui://stockroom/po-card.html");
    expect(bodyText).toContain("ui://stockroom/inventory-dashboard.html");
  });
});
