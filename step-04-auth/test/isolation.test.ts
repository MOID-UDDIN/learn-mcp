import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { BASE_URL, ensureVitestD1Schema, provisionOAuthAccessToken } from "./helpers/oauth-test-helper";

const PROTOCOL_VERSION = "2026-07-28";

interface JsonRpcResponse<T = Record<string, unknown>> {
  jsonrpc: string;
  id: number;
  result?: T;
  error?: { code: number; message: string };
}

interface ToolCallResult<T = Record<string, unknown>> {
  content?: Array<{ type: string; text: string }>;
  structuredContent?: T;
  isError?: boolean;
}

async function mcpCall<T>(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  id = 1,
): Promise<{ status: number; body: JsonRpcResponse<T> }> {
  const headers: Record<string, string> = {
    Host: "localhost:8787",
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
  };
  if (typeof params.name === "string") {
    headers["Mcp-Name"] = params.name;
  }

  const res = await exports.default.fetch(
    new Request(`${BASE_URL}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params: {
          ...params,
          _meta: {
            [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
            [CLIENT_INFO_META_KEY]: { name: "vitest-isolation", version: "1.0.0" },
            [CLIENT_CAPABILITIES_META_KEY]: {},
          },
        },
      }),
    }),
  );

  const body = (await res.json()) as JsonRpcResponse<T>;
  return { status: res.status, body };
}

async function callTool<T>(
  token: string,
  name: string,
  args: Record<string, unknown>,
  id = 1,
): Promise<ToolCallResult<T>> {
  const { status, body } = await mcpCall<ToolCallResult<T>>(
    token,
    "tools/call",
    { name, arguments: args },
    id,
  );
  expect(status).toBe(200);
  expect(body.error).toBeUndefined();
  expect(body.result).toBeDefined();
  return body.result!;
}

async function issueTokenForSession(opts: {
  sessionCookie: string;
  scope?: string;
}): Promise<{ accessToken: string; orgId: string }> {
  const suffix = crypto.randomUUID().slice(0, 8);
  const testIp = `198.51.100.${(parseInt(suffix.slice(0, 2), 16) % 250) + 1}`;
  const scope = opts.scope ?? "openid profile email notes:read notes:write members:read";
  const redirectUri = "https://claude.ai/api/mcp/auth_callback";

  const regRes = await exports.default.fetch(
    new Request(`${BASE_URL}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": testIp },
      body: JSON.stringify({
        client_name: `iso-client-${suffix}`,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope,
      }),
    }),
  );
  const { client_id: clientId } = (await regRes.json()) as { client_id: string };

  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  const state = `st-${suffix}`;
  const authUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", clientId);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("scope", scope);
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("resource", `${BASE_URL}/mcp`);

  const authRes = await exports.default.fetch(
    new Request(authUrl.toString(), {
      method: "GET",
      headers: { Cookie: opts.sessionCookie, "cf-connecting-ip": testIp },
      redirect: "manual",
    }),
  );
  let nextUrl = new URL(authRes.headers.get("location") ?? "", BASE_URL);
  await authRes.text();

  if (nextUrl.pathname === "/select-org") {
    const contRes = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/continue`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: opts.sessionCookie,
        },
        body: JSON.stringify({ postLogin: true, oauth_query: nextUrl.search.slice(1) }),
      }),
    );
    const contData = (await contRes.json()) as { url?: string };
    nextUrl = new URL(contData.url ?? "", BASE_URL);
  }

  if (nextUrl.pathname === "/consent") {
    // GET /consent to mint a server-signed consent_tx token
    const consentPageRes = await exports.default.fetch(
      new Request(nextUrl.toString(), {
        method: "GET",
        headers: { Cookie: opts.sessionCookie, "cf-connecting-ip": testIp },
      }),
    );
    const consentHtml = await consentPageRes.text();
    const txMatch = consentHtml.match(/var consentTx = "([^"]+)"/);
    if (!txMatch?.[1]) throw new Error("Could not extract consent_tx from /consent page.");
    const consentTx = txMatch[1];
    const orgIdMatch = consentHtml.match(/<code>([^<]+)<\/code>/);
    if (!orgIdMatch?.[1]) throw new Error("Could not extract orgId from /consent page.");
    const displayedOrgId = orgIdMatch[1];

    // POST to /consent-submit (the secure path) with the signed consent_tx
    const consentRes = await exports.default.fetch(
      new Request(`${BASE_URL}/consent-submit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: opts.sessionCookie,
        },
        body: JSON.stringify({
          accept: true,
          scope,
          oauth_query: nextUrl.search.slice(1),
          org_id: displayedOrgId,
          consent_tx: consentTx,
        }),
      }),
    );
    const consentData = (await consentRes.json()) as { url?: string; redirect_uri?: string };
    nextUrl = new URL(consentData.url ?? consentData.redirect_uri ?? "", BASE_URL);
  }

  const code = nextUrl.searchParams.get("code")!;
  const tokenRes = await exports.default.fetch(
    new Request(`${BASE_URL}/api/auth/oauth2/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "cf-connecting-ip": testIp,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: clientId,
        code_verifier: verifier,
        resource: `${BASE_URL}/mcp`,
      }).toString(),
    }),
  );
  const { access_token } = (await tokenRes.json()) as { access_token: string };
  const payload = JSON.parse(
    atob(access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
  ) as { org_id: string };
  return { accessToken: access_token, orgId: payload.org_id };
}

describe("Phase 4 Tenant Isolation, Per-User Notes, and Admin Role Enforcement", () => {
  beforeAll(async () => {
    await ensureVitestD1Schema();
  });

  it("isolates notes per-user within the same org and across orgs, including exact UUIDs, resources, pagination, and legacy keys", async () => {
    // Provision User A (owner of Org A) and User C (owner of Org B)
    const userA = await provisionOAuthAccessToken({
      name: "User A Admin",
      scope: "openid profile email notes:read notes:write members:read",
    });
    const userC = await provisionOAuthAccessToken({
      name: "User C OtherOrg",
      scope: "openid profile email notes:read notes:write members:read",
    });

    // Provision User B and enroll them as 'member' in Org A
    const userBInitial = await provisionOAuthAccessToken({
      name: "User B Member",
      scope: "openid profile email notes:read notes:write members:read",
    });
    await env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(
        `member_${userA.orgId}_${userBInitial.userId}`,
        userA.orgId,
        userBInitial.userId,
        "member",
        new Date().toISOString(),
      )
      .run();

    // Switch User B's active org to Org A and obtain a token bound to Org A
    const setActiveRes = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/organization/set-active`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: userBInitial.sessionCookie,
        },
        body: JSON.stringify({ organizationId: userA.orgId }),
      }),
    );
    expect(setActiveRes.status).toBe(200);
    await setActiveRes.text();

    const userBOrgA = await issueTokenForSession({ sessionCookie: userBInitial.sessionCookie });
    expect(userBOrgA.orgId).toBe(userA.orgId);

    // Seed a legacy unscoped note in KV — must never be reachable
    const legacyId = "99999999-9999-4999-8999-999999999999";
    await env.NOTES.put(
      `note:${legacyId}`,
      JSON.stringify({
        id: legacyId,
        title: "Legacy Unscoped Note",
        body: "Should never be returned.",
        category: "general",
        createdAt: new Date().toISOString(),
      }),
    );

    // 1. User A creates a note in Org A; User B creates a note in Org A; User C creates a note in Org B
    const noteARes = await callTool<{ note: { id: string; title: string } }>(
      userA.accessToken,
      "create_note",
      { title: "User A Secret", body: "Private to A", category: "pricing" },
      1,
    );
    const noteAId = noteARes.structuredContent!.note.id;

    const noteBRes = await callTool<{ note: { id: string; title: string } }>(
      userBOrgA.accessToken,
      "create_note",
      { title: "User B Secret", body: "Private to B", category: "follow_up" },
      2,
    );
    const noteBId = noteBRes.structuredContent!.note.id;

    const noteCRes = await callTool<{ note: { id: string; title: string } }>(
      userC.accessToken,
      "create_note",
      { title: "User C Secret", body: "Private to C", category: "general" },
      3,
    );
    const noteCId = noteCRes.structuredContent!.note.id;

    // 2. Verify each user lists ONLY their own note (never legacy, never another user's, even if admin)
    const listA = await callTool<{ notes: Array<{ id: string }> }>(
      userA.accessToken,
      "list_notes",
      { category: "all", limit: 50 },
      4,
    );
    expect(listA.structuredContent!.notes.map((n) => n.id)).toEqual([noteAId]);

    const listB = await callTool<{ notes: Array<{ id: string }> }>(
      userBOrgA.accessToken,
      "list_notes",
      { category: "all", limit: 50 },
      5,
    );
    expect(listB.structuredContent!.notes.map((n) => n.id)).toEqual([noteBId]);

    const listC = await callTool<{ notes: Array<{ id: string }> }>(
      userC.accessToken,
      "list_notes",
      { category: "all", limit: 50 },
      6,
    );
    expect(listC.structuredContent!.notes.map((n) => n.id)).toEqual([noteCId]);

    // 3. Admin User A CANNOT read or delete User B's private note in the same org (nor User C's or legacy)
    for (const targetId of [noteBId, noteCId, legacyId]) {
      const getAttempt = await callTool(userA.accessToken, "get_note", { id: targetId }, 7);
      expect(getAttempt.isError).toBe(true);
      expect(getAttempt.content?.[0]?.text).toContain("was not found");

      const delAttempt = await callTool(userA.accessToken, "delete_note", { id: targetId }, 8);
      expect(delAttempt.isError).toBe(true);
      expect(delAttempt.content?.[0]?.text).toContain("was not found");

      const readRes = await mcpCall(userA.accessToken, "resources/read", {
        uri: `note://${targetId}`,
      }, 9);
      expect(readRes.body.error).toBeDefined();
    }

    // 4. User B cannot read User A's or User C's notes; User C cannot read Org A's notes
    const bReadsA = await callTool(userBOrgA.accessToken, "get_note", { id: noteAId }, 10);
    expect(bReadsA.isError).toBe(true);
    const cReadsA = await callTool(userC.accessToken, "get_note", { id: noteAId }, 11);
    expect(cReadsA.isError).toBe(true);

    // 5. Resource listing is scoped identically
    const resListA = await mcpCall<{ resources: Array<{ uri: string }> }>(
      userA.accessToken,
      "resources/list",
      {},
      12,
    );
    expect(resListA.body.result?.resources.map((r) => r.uri)).toEqual([`note://${noteAId}`]);

    // 6. Forged userId/orgId/role arguments passed to tools do NOT override verified identity
    const forgedGet = await callTool(
      userBOrgA.accessToken,
      "get_note",
      { id: noteAId, userId: userA.userId, orgId: userA.orgId, role: "owner" },
      13,
    );
    expect(forgedGet.isError).toBe(true);

    // 7. User A can delete their own note
    const delA = await callTool<{ deleted: boolean }>(
      userA.accessToken,
      "delete_note",
      { id: noteAId },
      14,
    );
    expect(delA.structuredContent?.deleted).toBe(true);
  });

  it("enforces admin-only list_company_members, scope checks, role downgrades, and unauthorized org switching", async () => {
    const adminA = await provisionOAuthAccessToken({
      name: "Org A Owner",
      scope: "openid profile email notes:read notes:write members:read",
    });
    const memberBInit = await provisionOAuthAccessToken({
      name: "Org A Member",
      scope: "openid profile email notes:read notes:write members:read",
    });
    const otherOrg = await provisionOAuthAccessToken({
      name: "Org B Owner",
      scope: "openid profile email notes:read notes:write members:read",
    });

    await env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(
        `member_${adminA.orgId}_${memberBInit.userId}`,
        adminA.orgId,
        memberBInit.userId,
        "member",
        new Date().toISOString(),
      )
      .run();

    // Unauthorized org switch: memberB cannot switch to otherOrg
    const badSwitch = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/organization/set-active`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: memberBInit.sessionCookie,
        },
        body: JSON.stringify({ organizationId: otherOrg.orgId }),
      }),
    );
    expect(badSwitch.ok).toBe(false);
    await badSwitch.text();

    // Authorized org switch: memberB switches to Org A
    const goodSwitch = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/organization/set-active`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: memberBInit.sessionCookie,
        },
        body: JSON.stringify({ organizationId: adminA.orgId }),
      }),
    );
    expect(goodSwitch.status).toBe(200);
    await goodSwitch.text();

    const memberBOrgA = await issueTokenForSession({ sessionCookie: memberBInit.sessionCookie });

    // 1. Admin A calls list_company_members -> succeeds, returns ONLY Org A members, no passwords/secrets
    const adminMembers = await callTool<{
      organizationId: string;
      members: Array<{ userId: string; email: string; role: string }>;
      count: number;
    }>(adminA.accessToken, "list_company_members", { limit: 50, offset: 0 }, 20);
    expect(adminMembers.isError).not.toBe(true);
    expect(adminMembers.structuredContent?.organizationId).toBe(adminA.orgId);
    const memberIds = adminMembers.structuredContent!.members.map((m) => m.userId);
    expect(memberIds).toContain(adminA.userId);
    expect(memberIds).toContain(memberBInit.userId);
    expect(memberIds).not.toContain(otherOrg.userId);
    expect(JSON.stringify(adminMembers.structuredContent)).not.toContain("password");

    // 2. Member B calls list_company_members directly (even with forged orgId/role args) -> 403-style error
    const memberCall = await callTool(
      memberBOrgA.accessToken,
      "list_company_members",
      { orgId: adminA.orgId, role: "admin" },
      21,
    );
    expect(memberCall.isError).toBe(true);
    expect(memberCall.content?.[0]?.text).toContain("403");

    // 3. Token missing 'members:read' scope cannot call list_company_members even as owner
    const noMembersScope = await issueTokenForSession({
      sessionCookie: adminA.sessionCookie,
      scope: "openid profile notes:read",
    });
    const scopeDenied = await callTool(noMembersScope.accessToken, "list_company_members", {}, 22);
    expect(scopeDenied.isError).toBe(true);
    expect(scopeDenied.content?.[0]?.text).toContain("members:read");

    // 4. Role downgrade in D1 takes effect immediately on next request
    await env.AUTH_DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`)
      .bind(adminA.userId, adminA.orgId)
      .run();
    const downgradedCall = await callTool(adminA.accessToken, "list_company_members", {}, 23);
    expect(downgradedCall.isError).toBe(true);
    expect(downgradedCall.content?.[0]?.text).toContain("403");
  });
});
