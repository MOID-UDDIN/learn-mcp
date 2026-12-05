import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { SignJWT, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createAuth,
  createWorkersCimdFetcher,
  ensurePersonalOrganization,
  isAdminRole,
  validateCimdUrl,
  verifyUserOrgMembership,
} from "../src/auth";
import { getRequestAuth } from "../src/index";
import {
  BASE_URL,
  ensureVitestD1Schema,
  provisionOAuthAccessToken,
} from "./helpers/oauth-test-helper";

const TEST_SECRET = "vitest-only-32-byte-placeholder-secret-value";
const PROTOCOL_VERSION = "2026-07-28";

function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid JWT");
  const normalized = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return JSON.parse(atob(padded)) as Record<string, unknown>;
}

function decodeJwtHeader(token: string): Record<string, unknown> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Invalid JWT");
  const normalized = parts[0].replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return JSON.parse(atob(padded)) as Record<string, unknown>;
}

function mcpCallRequest(
  token: string | null,
  method = "tools/list",
  params: Record<string, unknown> = {},
  id = 1,
): Request {
  const headers: Record<string, string> = {
    Host: "localhost:8787",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
  };
  if (token !== null) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (typeof params.name === "string") {
    headers["Mcp-Name"] = params.name;
  }
  return new Request(`${BASE_URL}/mcp`, {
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
          [CLIENT_INFO_META_KEY]: { name: "vitest-auth", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });
}

describe("Step 05 — Better Auth, OAuth Discovery, and /mcp Protection", () => {
  beforeAll(async () => {
    await ensureVitestD1Schema();
  });

  it("serves RFC 9728 protected-resource metadata, RFC 8414 auth-server metadata, and JWKS", async () => {
    const prmRes = await exports.default.fetch(
      new Request(`${BASE_URL}/.well-known/oauth-protected-resource`),
    );
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as {
      resource?: string;
      authorization_servers?: string[];
      bearer_methods_supported?: string[];
      scopes_supported?: string[];
    };
    expect(prm.resource).toBe(`${BASE_URL}/mcp`);
    expect(prm.authorization_servers).toContain(`${BASE_URL}/api/auth`);
    expect(prm.bearer_methods_supported).toContain("header");
    // Step 05 exposes sales:read instead of notes:read
    expect(prm.scopes_supported).toContain("sales:read");
    expect(prm.scopes_supported).not.toContain("notes:read");
    expect(prm.scopes_supported).not.toContain("notes:write");

    const prmMcpRes = await exports.default.fetch(
      new Request(`${BASE_URL}/.well-known/oauth-protected-resource/mcp`),
    );
    expect(prmMcpRes.status).toBe(200);

    const asRes = await exports.default.fetch(
      new Request(`${BASE_URL}/.well-known/oauth-authorization-server/api/auth`),
    );
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as {
      issuer?: string;
      authorization_endpoint?: string;
      token_endpoint?: string;
      registration_endpoint?: string;
      client_id_metadata_document_supported?: boolean;
      code_challenge_methods_supported?: string[];
    };
    expect(asMeta.issuer).toBe(`${BASE_URL}/api/auth`);
    expect(asMeta.authorization_endpoint).toContain("/api/auth/oauth2/authorize");
    expect(asMeta.token_endpoint).toContain("/api/auth/oauth2/token");
    expect(asMeta.registration_endpoint).toContain("/api/auth/oauth2/register");
    expect(asMeta.client_id_metadata_document_supported).toBe(true);
    expect(asMeta.code_challenge_methods_supported).toContain("S256");

    const jwksRes = await exports.default.fetch(new Request(`${BASE_URL}/api/auth/jwks`));
    expect(jwksRes.status).toBe(200);
    const jwks = (await jwksRes.json()) as { keys?: unknown[] };
    expect(Array.isArray(jwks.keys)).toBe(true);
    expect(jwks.keys!.length).toBeGreaterThan(0);
  });

  it("renders hardened /login, /select-org, and /consent pages without XSS or open redirects", async () => {
    const loginRes = await exports.default.fetch(new Request(`${BASE_URL}/login`));
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers.get("x-frame-options")).toBe("DENY");
    expect(loginRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");

    const unauthedSelectOrg = await exports.default.fetch(
      new Request(`${BASE_URL}/select-org`, { redirect: "manual" }),
    );
    expect(unauthedSelectOrg.status).toBe(302);
    expect(unauthedSelectOrg.headers.get("location")).toBe(`${BASE_URL}/login`);

    const provisioned = await provisionOAuthAccessToken({ name: "UI XSS Tester" });
    const xssPayload = `<script>alert("xss")</script>`;
    const consentRes = await exports.default.fetch(
      new Request(
        `${BASE_URL}/consent?client_id=${encodeURIComponent(xssPayload)}&scope=sales:read`,
        {
          headers: { Cookie: provisioned.sessionCookie },
        },
      ),
    );
    expect(consentRes.status).toBe(200);
    const consentHtml = await consentRes.text();
    expect(consentHtml).not.toContain(xssPayload);
    expect(consentHtml).toContain("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;");
  });

  it("creates a personal organization idempotently on sign-up and verifies role behavior", async () => {
    const auth = createAuth({
      AUTH_DB: env.AUTH_DB,
      BETTER_AUTH_SECRET: TEST_SECRET,
      BETTER_AUTH_URL: BASE_URL,
    });

    const email = `alice-${crypto.randomUUID().slice(0, 8)}@stockroom.example`;
    const signUpRes = await auth.api.signUpEmail({
      body: {
        name: "Alice Rep",
        email,
        password: "StrongPassword!123",
      },
    });

    expect(signUpRes.user.id).toBeTruthy();

    const firstOrgId = await ensurePersonalOrganization(env.AUTH_DB, signUpRes.user);
    const secondOrgId = await ensurePersonalOrganization(env.AUTH_DB, signUpRes.user);
    expect(firstOrgId).toBeTruthy();
    expect(secondOrgId).toBe(firstOrgId);

    const memberships = await env.AUTH_DB.prepare(
      `SELECT organizationId, role FROM member WHERE userId = ?`,
    )
      .bind(signUpRes.user.id)
      .all<{ organizationId: string; role: string }>();

    expect(memberships.results).toHaveLength(1);
    expect(memberships.results[0].organizationId).toBe(firstOrgId);
    expect(memberships.results[0].role).toBe("owner");
    expect(isAdminRole(memberships.results[0].role)).toBe(true);
    expect(isAdminRole("admin")).toBe(true);
    expect(isAdminRole("member")).toBe(false);

    const verified = await verifyUserOrgMembership(env.AUTH_DB, signUpRes.user.id, firstOrgId!);
    expect(verified).toEqual({ organizationId: firstOrgId, role: "owner" });

    const nonMember = await verifyUserOrgMembership(
      env.AUTH_DB,
      signUpRes.user.id,
      "org-does-not-exist",
    );
    expect(nonMember).toBeNull();
  });

  it("handles CORS preflight on /mcp without auth and rejects missing/malformed/tampered/wrong-claim tokens with 401", async () => {
    // CORS preflight
    const preflight = await exports.default.fetch(
      new Request(`${BASE_URL}/mcp`, { method: "OPTIONS" }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
    await preflight.text();

    // 1. Missing token -> 401 + WWW-Authenticate
    const missingRes = await exports.default.fetch(mcpCallRequest(null));
    expect(missingRes.status).toBe(401);
    const wwwAuth = missingRes.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain("Bearer");
    expect(wwwAuth).toContain("oauth-protected-resource");
    await missingRes.text();

    // 2. Malformed token -> 401
    const malformedRes = await exports.default.fetch(mcpCallRequest("not.a.valid.jwt"));
    expect(malformedRes.status).toBe(401);
    await malformedRes.text();

    // 3. Provision real token and verify its header/claims
    const provisioned = await provisionOAuthAccessToken({ name: "Token Validation User" });
    const header = decodeJwtHeader(provisioned.accessToken);
    const payload = decodeJwtPayload(provisioned.accessToken);
    expect(header.typ).toBe("at+jwt");
    expect(payload.iss).toBe(`${BASE_URL}/api/auth`);
    expect(Array.isArray(payload.aud) ? payload.aud : [payload.aud]).toContain(`${BASE_URL}/mcp`);
    expect(payload.sub).toBe(provisioned.userId);
    expect(payload.org_id).toBe(provisioned.orgId);

    // 4. Tampered signature -> 401
    const parts = provisioned.accessToken.split(".");
    const tamperedSig = parts[2].slice(0, -4) + (parts[2].endsWith("AAAA") ? "BBBB" : "AAAA");
    const tamperedRes = await exports.default.fetch(
      mcpCallRequest(`${parts[0]}.${parts[1]}.${tamperedSig}`),
    );
    expect(tamperedRes.status).toBe(401);
    await tamperedRes.text();

    // 5. Browser session cookie on /mcp without Bearer -> 401
    const cookieOnlyReq = new Request(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: {
        Host: "localhost:8787",
        "Content-Type": "application/json",
        Cookie: provisioned.sessionCookie,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const cookieOnlyRes = await exports.default.fetch(cookieOnlyReq);
    expect(cookieOnlyRes.status).toBe(401);
    await cookieOnlyRes.text();

    // 6. ID token / refresh token used as Bearer -> 401
    if (provisioned.idToken) {
      const idRes = await exports.default.fetch(mcpCallRequest(provisioned.idToken));
      expect(idRes.status).toBe(401);
      await idRes.text();
    }
    if (provisioned.refreshToken) {
      const refreshAsBearerRes = await exports.default.fetch(
        mcpCallRequest(provisioned.refreshToken),
      );
      expect(refreshAsBearerRes.status).toBe(401);
      await refreshAsBearerRes.text();
    }

    // 7. Wrong issuer, wrong audience, expired token signed with another key -> 401
    const { privateKey } = await generateKeyPair("EdDSA");
    const wrongIss = await new SignJWT({ org_id: provisioned.orgId, scope: "sales:read" })
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt" })
      .setIssuer("https://evil.example.com")
      .setAudience(`${BASE_URL}/mcp`)
      .setSubject(provisioned.userId)
      .setExpirationTime("5m")
      .sign(privateKey);
    const wrongIssRes = await exports.default.fetch(mcpCallRequest(wrongIss));
    expect(wrongIssRes.status).toBe(401);
    await wrongIssRes.text();

    const wrongAud = await new SignJWT({ org_id: provisioned.orgId, scope: "sales:read" })
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt" })
      .setIssuer(`${BASE_URL}/api/auth`)
      .setAudience("https://other-mcp.example.com/mcp")
      .setSubject(provisioned.userId)
      .setExpirationTime("5m")
      .sign(privateKey);
    const wrongAudRes = await exports.default.fetch(mcpCallRequest(wrongAud));
    expect(wrongAudRes.status).toBe(401);
    await wrongAudRes.text();

    const expired = await new SignJWT({ org_id: provisioned.orgId, scope: "sales:read" })
      .setProtectedHeader({ alg: "EdDSA", typ: "at+jwt" })
      .setIssuer(`${BASE_URL}/api/auth`)
      .setAudience(`${BASE_URL}/mcp`)
      .setSubject(provisioned.userId)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
      .sign(privateKey);
    const expiredRes = await exports.default.fetch(mcpCallRequest(expired));
    expect(expiredRes.status).toBe(401);
    await expiredRes.text();
  });

  it("enforces insufficient_scope (403), preserves org_id across token refresh, and enforces live D1 membership", async () => {
    // 1. Token with profile scope only (missing sales:read) -> 403 insufficient_scope
    const lowScope = await provisionOAuthAccessToken({
      name: "Low Scope User",
      scope: "openid profile",
    });
    const lowScopeRes = await exports.default.fetch(mcpCallRequest(lowScope.accessToken));
    expect(lowScopeRes.status).toBe(403);
    expect(lowScopeRes.headers.get("www-authenticate")).toContain("insufficient_scope");
    await lowScopeRes.text();

    // 2. Token with sales:read -> /mcp allowed, tools/list succeeds
    const salesRead = await provisionOAuthAccessToken({
      name: "Sales Read User",
      scope: "openid profile sales:read",
    });
    const listOk = await exports.default.fetch(mcpCallRequest(salesRead.accessToken, "tools/list"));
    if (listOk.status !== 200) {
      throw new Error(`listOk failed (${listOk.status}): ${await listOk.text()}`);
    }
    expect(listOk.status).toBe(200);
    await listOk.text();

    // 3. Refresh token preserves org_id binding
    const full = await provisionOAuthAccessToken({
      name: "Refresh & Revoke User",
      scope: "openid profile offline_access sales:read members:read",
    });
    expect(full.refreshToken).toBeTruthy();

    const refreshRes = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: full.refreshToken!,
          client_id: full.clientId,
          resource: `${BASE_URL}/mcp`,
        }).toString(),
      }),
    );
    if (refreshRes.status !== 200) {
      throw new Error(`Refresh failed (${refreshRes.status}): ${await refreshRes.text()}`);
    }
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as { access_token: string };
    const refreshedPayload = decodeJwtPayload(refreshed.access_token);
    expect(refreshedPayload.org_id).toBe(full.orgId);

    // 4. Role downgrade in D1 takes effect immediately on next request
    await env.AUTH_DB.prepare(`UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?`)
      .bind(full.userId, full.orgId)
      .run();
    const downgraded = await verifyUserOrgMembership(env.AUTH_DB, full.userId, full.orgId);
    expect(downgraded?.role).toBe("member");
    expect(isAdminRole(downgraded!.role)).toBe(false);

    // 5. Revoked membership in D1 -> 403 Forbidden even with valid unexpired token
    await env.AUTH_DB.prepare(`DELETE FROM member WHERE userId = ? AND organizationId = ?`)
      .bind(full.userId, full.orgId)
      .run();
    const revokedRes = await exports.default.fetch(mcpCallRequest(refreshed.access_token));
    expect(revokedRes.status).toBe(403);
    await revokedRes.text();
  });

  it("isolates concurrent request identities cleanly", async () => {
    const [userA, userB] = await Promise.all([
      provisionOAuthAccessToken({ name: "Concurrent User A" }),
      provisionOAuthAccessToken({ name: "Concurrent User B" }),
    ]);

    expect(userA.userId).not.toBe(userB.userId);
    expect(userA.orgId).not.toBe(userB.orgId);

    // Verify both concurrent /mcp calls succeed and AsyncLocalStorage does not leak outside requests
    const [resA, resB] = await Promise.all([
      exports.default.fetch(mcpCallRequest(userA.accessToken, "tools/list", {}, 1)),
      exports.default.fetch(mcpCallRequest(userB.accessToken, "tools/list", {}, 2)),
    ]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    await Promise.all([resA.text(), resB.text()]);
    expect(() => getRequestAuth()).toThrow();
  });

  it("enforces CIMD SSRF protections, allowlist, redirect rejection, and 304 cache revalidation", async () => {
    expect(() => validateCimdUrl("http://chatgpt.com/oauth/client.json")).toThrow();
    expect(() => validateCimdUrl("https://user:pass@chatgpt.com/oauth/client.json")).toThrow();
    expect(() => validateCimdUrl("https://chatgpt.com:8443/oauth/client.json")).toThrow();
    expect(() => validateCimdUrl("https://127.0.0.1/oauth/client.json")).toThrow();
    expect(() => validateCimdUrl("https://169.254.169.254/latest/meta-data")).toThrow();
    expect(() => validateCimdUrl("https://localhost/oauth/client.json")).toThrow();
    expect(() => validateCimdUrl("https://evil.example.com/oauth/client.json")).toThrow();
    expect(validateCimdUrl("https://chatgpt.com/oauth/client.json").hostname).toBe("chatgpt.com");

    for (const status of [301, 302, 303, 307, 308]) {
      const fetcher = createWorkersCimdFetcher({
        fetchImpl: async () =>
          new Response(null, { status, headers: { Location: "https://evil.example.com" } }),
      });
      await expect(fetcher("https://chatgpt.com/oauth/client.json")).rejects.toThrow(
        `refused redirect status ${status}`,
      );
    }

    const conditionalFetcher = createWorkersCimdFetcher({
      fetchImpl: async () => new Response(null, { status: 304 }),
    });
    await expect(
      conditionalFetcher("https://chatgpt.com/oauth/client.json"),
    ).rejects.toThrow("without conditional headers");

    const revalidated = await conditionalFetcher("https://chatgpt.com/oauth/client.json", {
      headers: { "If-None-Match": '"etag-123"' },
    });
    expect(revalidated.status).toBe(304);

    // 200 OK with application/json passes through with redirect: "manual" and timeout signal
    let capturedRedirect: RequestRedirect | undefined;
    let capturedSignal: AbortSignal | null | undefined;
    const okFetcher = createWorkersCimdFetcher({
      fetchImpl: async (_input, init) => {
        capturedRedirect = init?.redirect;
        capturedSignal = init?.signal;
        return new Response(JSON.stringify({ client_name: "ChatGPT" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    });
    const okRes = await okFetcher("https://chatgpt.com/oauth/client.json");
    expect(okRes.status).toBe(200);
    expect(capturedRedirect).toBe("manual");
    expect(capturedSignal).toBeDefined();

    // Non-JSON content-type must be refused
    const htmlFetcher = createWorkersCimdFetcher({
      fetchImpl: async () =>
        new Response("<html>bot check</html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        }),
    });
    await expect(htmlFetcher("https://chatgpt.com/oauth/client.json")).rejects.toThrow(
      "unsupported content-type",
    );

    // Oversized metadata (> 64 KiB) must be refused
    const oversizedFetcher = createWorkersCimdFetcher({
      fetchImpl: async () =>
        new Response("x".repeat(65 * 1024), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });
    await expect(oversizedFetcher("https://chatgpt.com/oauth/client.json")).rejects.toThrow(
      "exceeds",
    );
  });

  it("discovers exactly four tools with correct annotations, no notes tools", async () => {
    const provisioned = await provisionOAuthAccessToken({ name: "Tool Discovery User" });
    const res = await exports.default.fetch(mcpCallRequest(provisioned.accessToken, "tools/list"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result?: { tools?: Array<{ name: string; annotations?: Record<string, unknown> }> };
    };
    const names = (body.result?.tools ?? []).map((t) => t.name).sort();

    expect(names).toEqual([
      "answer_business_question",
      "compare_designs",
      "describe_schema",
      "list_company_members",
    ]);
    // Notes tools must not appear
    expect(names).not.toContain("create_note");
    expect(names).not.toContain("get_note");
    expect(names).not.toContain("list_notes");
    expect(names).not.toContain("delete_note");

    const byName = new Map((body.result?.tools ?? []).map((t) => [t.name, t]));
    expect(byName.get("describe_schema")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get("answer_business_question")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get("compare_designs")?.annotations).toMatchObject({ readOnlyHint: true });
    expect(byName.get("list_company_members")?.annotations).toMatchObject({ readOnlyHint: true });
  });
});
