/**
 * test/semantic-search.test.ts
 *
 * Step 08 integration & unit tests (runs offline with USE_TEST_EMBEDDER=1):
 *   1. 1,024-dimension validation & loud failure on invalid embeddings
 *   2. Tenant isolation: FORCE RLS on policy_documents & policy_passages + cross-company search
 *   3. Citations, similarity threshold & abstention
 *   4. find_products scoped to company (including exact product-code hybrid boost)
 *   5. Admin-only add_policy_document: member 403, size limit, atomic replacement
 */

import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { Client } from "pg";
import {
  BASE_URL,
  ensureVitestD1Schema,
  fetchWithFixtureConfirmation,
  provisionOAuthAccessToken,
} from "./helpers/oauth-test-helper";
import {
  deterministicTestEmbed,
  EMBEDDING_DIMENSIONS,
  embedTexts,
  formatPgVector,
  validateVector,
} from "../src/embeddings";

const PROTOCOL_VERSION = "2026-07-28";

let companyAToken = "";
let companyAUserId = "";
let companyAOrgId = "";

let companyBToken = "";
let companyBOrgId = "";

function getSharedOwnerUrl(): string {
  return (env as unknown as { TEST_DATABASE_URL: string }).TEST_DATABASE_URL;
}

function getSharedConnectorUrl(): string {
  return (env as unknown as { TEST_CONNECTOR_URL: string }).TEST_CONNECTOR_URL;
}

function getEnterpriseOwnerUrl(): string {
  return (env as unknown as { TEST_ENTERPRISE_DATABASE_URL: string }).TEST_ENTERPRISE_DATABASE_URL;
}

async function callMcpTool(
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ status: number; isError: boolean; text: string; structured?: Record<string, unknown> }> {
  const res = await fetchWithFixtureConfirmation(`${BASE_URL}/mcp`, {
    method: "POST",
    headers: {
      Host: "localhost:8787",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 100000),
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
          [CLIENT_INFO_META_KEY]: { name: "vitest", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });

  const bodyText = await res.text();
  let parsed: { result?: { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown> } } = {};
  if (bodyText.trim().startsWith("{")) {
    parsed = JSON.parse(bodyText);
  } else {
    for (const line of bodyText.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        const part = line.slice(5).trim();
        if (part) parsed = JSON.parse(part);
      }
    }
  }
  const result = parsed.result ?? {};
  return {
    status: res.status,
    isError: !res.ok || Boolean(result.isError),
    text: result.content?.[0]?.text ?? `HTTP ${res.status}`,
    structured: result.structuredContent,
  };
}

async function seedPolicyAndProduct(
  ownerUrl: string,
  orgId: string,
  docId: string,
  lineContent: string,
  productId: string,
  productName: string,
  productDesc: string,
): Promise<void> {
  const [docVec, prodVec] = await embedTexts([lineContent, `${productName}: ${productDesc}`], {
    USE_TEST_EMBEDDER: "1",
  });
  const c = new Client({ connectionString: ownerUrl, connectionTimeoutMillis: 15_000 });
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await c.query(
      `INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 'test_cat', 'Test Category') ON CONFLICT DO NOTHING`,
      [orgId],
    );
    await c.query(
      `INSERT INTO sales.products (org_id, product_id, category_id, name, current_price, description, description_embedding)
       VALUES ($1, $2, 'test_cat', $3, 99.00, $4, $5::vector)
       ON CONFLICT (org_id, product_id) DO UPDATE SET description = EXCLUDED.description, description_embedding = EXCLUDED.description_embedding`,
      [orgId, productId, productName, productDesc, formatPgVector(prodVec)],
    );
    await c.query(
      `INSERT INTO sales.policy_documents (org_id, document_id, title) VALUES ($1, $2, 'Test Policy')
       ON CONFLICT (org_id, document_id) DO UPDATE SET updated_at = now()`,
      [orgId, docId],
    );
    await c.query(
      `DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2`,
      [orgId, docId],
    );
    await c.query(
      `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, $2, 1, $3, $4::vector)`,
      [orgId, docId, lineContent, formatPgVector(docVec)],
    );
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await c.end().catch(() => {});
  }
}

async function cleanupOrg(ownerUrl: string, orgId: string): Promise<void> {
  const c = new Client({ connectionString: ownerUrl, connectionTimeoutMillis: 15_000 });
  c.on("error", () => {});
  c.on("error", () => {});
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await c.query("DELETE FROM sales.policy_passages WHERE org_id = $1", [orgId]);
    await c.query("DELETE FROM sales.policy_documents WHERE org_id = $1", [orgId]);
    await c.query("DELETE FROM sales.products WHERE org_id = $1", [orgId]);
    await c.query("DELETE FROM sales.categories WHERE org_id = $1", [orgId]);
    await c.query("DELETE FROM sales.tenants WHERE org_id = $1", [orgId]);
    await c.query("COMMIT");
  } finally {
    await c.end().catch(() => {});
  }
}

beforeAll(async () => {
  await ensureVitestD1Schema();
  const runId = Date.now().toString(36);

  const aAdmin = await provisionOAuthAccessToken({
    email: `s8-a-admin-${runId}@example.com`,
    name: "Company A Admin",
  });
  companyAToken = aAdmin.accessToken;
  companyAUserId = aAdmin.userId;
  companyAOrgId = aAdmin.orgId;

  const bAdmin = await provisionOAuthAccessToken({
    email: `s8-b-admin-${runId}@example.com`,
    name: "Company B Admin",
  });
  companyBToken = bAdmin.accessToken;
  companyBOrgId = bAdmin.orgId;

  // Register Company B on enterprise DB in shared sales.tenants
  const sharedC = new Client({ connectionString: getSharedOwnerUrl(), connectionTimeoutMillis: 15_000 });
  sharedC.on("error", () => {});
  await sharedC.connect();
  try {
    await sharedC.query("BEGIN");
    await sharedC.query("SELECT set_config('app.tenant_id', $1, true)", [companyBOrgId]);
    await sharedC.query(
      `INSERT INTO sales.tenants (org_id, tier, database_binding_name) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENTERPRISE')
       ON CONFLICT (org_id) DO UPDATE SET tier = 'enterprise', database_binding_name = 'HYPERDRIVE_ENTERPRISE'`,
      [companyBOrgId],
    );
    await sharedC.query("COMMIT");
  } finally {
    await sharedC.end().catch(() => {});
  }

  await seedPolicyAndProduct(
    getSharedOwnerUrl(),
    companyAOrgId,
    "discounts.md",
    "Sales representatives may approve up to a 15% discount on wholesale orders.",
    "PROD-A1",
    "Dry Rice Sack 25kg",
    "Bulk dry basmati rice sack for standard pantry storage.",
  );

  await seedPolicyAndProduct(
    getEnterpriseOwnerUrl(),
    companyBOrgId,
    "discounts.md",
    "Atlas cold-chain maximum discount is strictly 5% unless director approves.",
    "PROD-B10",
    "Vaccine Cold-Box 24L",
    "Insulated medical cooler keeping vaccines cold at 2 to 8 degrees Celsius.",
  );
});

afterAll(async () => {
  await cleanupOrg(getSharedOwnerUrl(), companyAOrgId);
  await cleanupOrg(getSharedOwnerUrl(), companyBOrgId);
  await cleanupOrg(getEnterpriseOwnerUrl(), companyBOrgId);
});

describe("Step 08: Semantic search, pgvector, and tenant isolation", () => {
  it("validates 1,024-dimension vectors and fails loudly on mismatches or invalid numbers", async () => {
    const valid = deterministicTestEmbed("test passage");
    expect(valid).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(() => validateVector(new Array(768).fill(0))).toThrow(/dimension mismatch/i);
    expect(() => validateVector([...valid.slice(0, 1023), Number.NaN])).toThrow(/finite number/i);

    await expect(
      embedTexts(["hello"], {
        AI: {
          run: async () => ({ data: [new Array(768).fill(0.1)] }),
        } as unknown as Ai,
      }),
    ).rejects.toThrow(/dimension mismatch/i);
  });

  it("enforces FORCE RLS: connector query without app.tenant_id sees zero policy passages", async () => {
    const c = new Client({ connectionString: getSharedConnectorUrl(), connectionTimeoutMillis: 15_000 });
    c.on("error", () => {});
    await c.connect();
    try {
      const res = await c.query("SELECT COUNT(*)::int AS cnt FROM sales.policy_passages");
      expect(res.rows[0].cnt).toBe(0);
    } finally {
      await c.end().catch(() => {});
    }
  });

  it("isolates search_sales_policy and find_products across companies", async () => {
    // Company A searches for Company B's unique cold-chain term
    const crossSearch = await callMcpTool(companyAToken, "search_sales_policy", {
      question: "Atlas cold-chain director discount",
    });
    expect(crossSearch.isError).toBe(false);
    const hitContents = JSON.stringify(crossSearch.structured?.passages ?? []);
    expect(hitContents).not.toContain("Atlas");

    // Company A cannot see Company B's enterprise product PROD-B10
    const prodSearchA = await callMcpTool(companyAToken, "find_products", {
      query: "keeping vaccines cold",
    });
    expect(prodSearchA.isError).toBe(false);
    expect(JSON.stringify(prodSearchA.structured?.products ?? [])).not.toContain("PROD-B10");

    // Company B finds PROD-B10 both by meaning and by exact product code
    const prodSearchB = await callMcpTool(companyBToken, "find_products", {
      query: "keeping vaccines cold",
    });
    expect(prodSearchB.isError).toBe(false);
    expect((prodSearchB.structured?.products as Array<{ product_id: string }>)[0]?.product_id).toBe("PROD-B10");

    const codeSearchB = await callMcpTool(companyBToken, "find_products", {
      query: "PROD-B10",
    });
    expect(codeSearchB.isError).toBe(false);
    expect((codeSearchB.structured?.products as Array<{ product_id: string }>)[0]?.product_id).toBe("PROD-B10");
  });

  it("returns cited passages when matched and abstains below threshold", async () => {
    const matched = await callMcpTool(companyAToken, "search_sales_policy", {
      question: "wholesale discount approval",
    });
    expect(matched.isError).toBe(false);
    expect(matched.structured?.abstained).toBe(false);
    const passages = matched.structured?.passages as Array<{ document: string; line: number; content: string }>;
    expect(passages.length).toBeGreaterThan(0);
    expect(passages[0].document).toBe("discounts.md");
    expect(passages[0].line).toBe(1);

    const offTopic = await callMcpTool(companyAToken, "search_sales_policy", {
      question: "quantum astrophysics spacecraft propulsion",
    });
    expect(offTopic.isError).toBe(false);
    expect(offTopic.structured?.abstained).toBe(true);
    expect(offTopic.structured?.passages).toEqual([]);
  });

  it("restricts add_policy_document to admins, rejects oversized docs, and replaces atomically", async () => {
    // Demote user to 'member' and verify 403
    await env.AUTH_DB
      .prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?")
      .bind(companyAUserId, companyAOrgId)
      .run();

    const memberTry = await callMcpTool(companyAToken, "add_policy_document", {
      document_id: "shipping.md",
      title: "Shipping",
      content: "Orders ship within 24 hours.",
    });
    expect(memberTry.isError).toBe(true);
    expect(memberTry.text).toContain("403");

    // Restore admin/owner role
    await env.AUTH_DB
      .prepare("UPDATE member SET role = 'owner' WHERE userId = ? AND organizationId = ?")
      .bind(companyAUserId, companyAOrgId)
      .run();

    const tooLarge = await callMcpTool(companyAToken, "add_policy_document", {
      document_id: "huge.md",
      title: "Huge",
      content: "x".repeat(20_005),
    });
    expect(tooLarge.isError).toBe(true);
    expect(tooLarge.text.toLowerCase()).toContain("too large");

    const addV1 = await callMcpTool(companyAToken, "add_policy_document", {
      document_id: "shipping.md",
      title: "Shipping Policy",
      content: "Standard freight ships within 48 hours.\nExpress courier arrives next day.",
    });
    expect(addV1.isError).toBe(false);
    expect(addV1.structured?.passages_stored).toBe(2);

    // Replace shipping.md with 1 line and verify old 2nd line is gone
    const addV2 = await callMcpTool(companyAToken, "add_policy_document", {
      document_id: "shipping.md",
      title: "Shipping Policy v2",
      content: "All wholesale pallets ship within 72 hours.",
    });
    expect(addV2.isError).toBe(false);
    expect(addV2.structured?.passages_stored).toBe(1);

    const verify = await callMcpTool(companyAToken, "search_sales_policy", {
      question: "wholesale pallets ship 72 hours",
    });
    expect(verify.isError).toBe(false);
    const hits = verify.structured?.passages as Array<{ document: string; content: string }>;
    expect(hits.some((h) => h.document === "shipping.md" && h.content.includes("72 hours"))).toBe(true);
    expect(JSON.stringify(hits)).not.toContain("Express courier");
  });
});
