import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import {
  createAuth,
  createWorkersCimdFetcher,
  ensurePersonalOrganization,
} from "../src/auth";
import { createWorkerHandler } from "../src/index";
import {
  BASE_URL,
  ensureVitestD1Schema,
  provisionOAuthAccessToken,
} from "./helpers/oauth-test-helper";

const PROTOCOL_VERSION = "2026-07-28";

async function createTrustedKeyAndSignJwt(
  claims: Record<string, unknown>,
  options: {
    issuer: string;
    audience: string | string[];
    subject: string;
    expiresIn: number | string;
    typ?: string;
  },
): Promise<string> {
  const { publicKey, privateKey } = await generateKeyPair("EdDSA", { extractable: true });
  const pubJwk = await exportJWK(publicKey);
  const privJwk = await exportJWK(privateKey);
  const kid = `trusted-test-kid-${crypto.randomUUID().slice(0, 8)}`;
  pubJwk.kid = kid;
  pubJwk.alg = "EdDSA";
  privJwk.kid = kid;
  privJwk.alg = "EdDSA";

  await env.AUTH_DB.prepare(
    `INSERT INTO jwks (id, publicKey, privateKey, createdAt, alg) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(kid, JSON.stringify(pubJwk), JSON.stringify(privJwk), new Date().toISOString(), "EdDSA")
    .run();

  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid, typ: options.typ ?? "at+jwt" })
    .setIssuer(options.issuer)
    .setAudience(options.audience)
    .setSubject(options.subject)
    .setExpirationTime(options.expiresIn)
    .sign(privateKey);
}

function mcpPost(token: string | null, method: string, params: Record<string, unknown> = {}, id = 1, protocolVersion = PROTOCOL_VERSION): Request {
  const headers: Record<string, string> = {
    Host: "localhost:8787",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": protocolVersion,
    "Mcp-Method": method,
  };
  if (token !== null) headers.Authorization = `Bearer ${token}`;
  if (typeof params.name === "string") headers["Mcp-Name"] = params.name;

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
          [PROTOCOL_VERSION_META_KEY]: protocolVersion,
          [CLIENT_INFO_META_KEY]: { name: "vitest-sec", version: "1.0.0" },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
    }),
  });
}

describe("Independent Review Security Regressions (Findings 1-7)", () => {
  beforeAll(async () => {
    await ensureVitestD1Schema();
  });

  it("Finding 1: renders fail-safe POST login/org forms and authenticates via POST /login-submit without URL credentials", async () => {
    const loginPageRes = await exports.default.fetch(new Request(`${BASE_URL}/login?client_id=test`));
    expect(loginPageRes.status).toBe(200);
    const loginHtml = await loginPageRes.text();
    expect(loginHtml).toContain('method="post"');
    expect(loginHtml).toContain('action="/login-submit"');
    expect(loginHtml).toContain("isAllowedRedirectTarget");

    const suffix = crypto.randomUUID().slice(0, 8);
    const email = `failsafe-${suffix}@stockroom.example`;
    const password = "StrongFailSafePassword!123";
    const testIp = `198.51.100.${(parseInt(suffix.slice(0, 2), 16) % 250) + 1}`;

    const formBody = new URLSearchParams({
      mode: "signup",
      name: "Fail Safe User",
      email,
      password,
      oauth_query: "client_id=abc",
    });

    // Cross-origin and missing Origin must be rejected (403 CSRF protection)
    const missingOriginRes = await exports.default.fetch(
      new Request(`${BASE_URL}/login-submit`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": testIp },
        body: formBody.toString(),
      }),
    );
    expect(missingOriginRes.status).toBe(403);
    await missingOriginRes.text();

    const evilOriginRes = await exports.default.fetch(
      new Request(`${BASE_URL}/login-submit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: "https://evil.example.com",
          "cf-connecting-ip": testIp,
        },
        body: formBody.toString(),
      }),
    );
    expect(evilOriginRes.status).toBe(403);
    await evilOriginRes.text();

    const evilSelectOrgRes = await exports.default.fetch(
      new Request(`${BASE_URL}/select-org-submit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: "https://evil.example.com",
          "cf-connecting-ip": testIp,
        },
        body: new URLSearchParams({ orgId: "org-1" }).toString(),
      }),
    );
    expect(evilSelectOrgRes.status).toBe(403);
    await evilSelectOrgRes.text();

    const submitRes = await exports.default.fetch(
      new Request(`${BASE_URL}/login-submit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: BASE_URL,
          "cf-connecting-ip": testIp,
        },
        body: formBody.toString(),
        redirect: "manual",
      }),
    );

    expect(submitRes.status).toBe(303);
    const location = submitRes.headers.get("location") ?? "";
    expect(location).toContain("/select-org?client_id=abc");
    expect(location).not.toContain(email);
    expect(location).not.toContain(password);
    await submitRes.text();
  });

  it("Finding 2: never recreates revoked personal organization on re-login or refresh", async () => {
    const provisioned = await provisionOAuthAccessToken({
      name: "Revoked Personal Org User",
      scope: "openid profile email offline_access notes:read notes:write",
    });

    // Deliberately revoke the user's personal organization membership
    await env.AUTH_DB.prepare(`DELETE FROM member WHERE userId = ?`)
      .bind(provisioned.userId)
      .run();

    // ensurePersonalOrganization must NOT recreate it
    const recreated = await ensurePersonalOrganization(env.AUTH_DB, {
      id: provisioned.userId,
      name: "Revoked Personal Org User",
    });
    expect(recreated).toBeNull();

    // Verify no member row exists
    const memberCount = await env.AUTH_DB.prepare(
      `SELECT COUNT(*) AS cnt FROM member WHERE userId = ?`,
    )
      .bind(provisioned.userId)
      .first<{ cnt: number }>();
    expect(Number(memberCount?.cnt ?? 0)).toBe(0);

    // Fresh sign-in fails closed (no session issued without active membership)
    const signInRes = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          "cf-connecting-ip": "198.51.100.240",
        },
        body: JSON.stringify({
          email: provisioned.email,
          password: "StrongTestPassword!123",
        }),
      }),
    );
    expect(signInRes.ok).toBe(false);
    await signInRes.text();

    // Refresh token exchange also fails closed
    const refreshRes = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "cf-connecting-ip": "198.51.100.240",
        },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: provisioned.refreshToken!,
          client_id: provisioned.clientId,
          resource: `${BASE_URL}/mcp`,
        }).toString(),
      }),
    );
    expect(refreshRes.ok).toBe(false);
    await refreshRes.text();
  });

  it("Finding 3 & 4: forces /select-org for multi-org users, binds consent org, rejects code replay, bad PKCE, and unregistered redirect_uri", async () => {
    const userA = await provisionOAuthAccessToken({ name: "Multi Org User" });
    const orgB = await provisionOAuthAccessToken({ name: "Second Org" });

    // Enroll userA into orgB as admin
    await env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(`member_${orgB.orgId}_${userA.userId}`, orgB.orgId, userA.userId, "admin", new Date().toISOString())
      .run();

    const suffix = crypto.randomUUID().slice(0, 8);
    const redirectUri = "https://claude.ai/api/mcp/auth_callback";
    const regRes = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.241" },
        body: JSON.stringify({
          client_name: `multi-org-client-${suffix}`,
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          scope: "openid profile notes:read",
        }),
      }),
    );
    const { client_id: clientId } = (await regRes.json()) as { client_id: string };

    // 1. Unregistered HTTPS redirect_uri must never redirect to attacker URL
    const badRedirectRes = await exports.default.fetch(
      new Request(
        `${BASE_URL}/api/auth/oauth2/authorize?response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent("https://attacker.example.com/cb")}&scope=openid`,
        { headers: { Cookie: userA.sessionCookie }, redirect: "manual" },
      ),
    );
    const badLoc = badRedirectRes.headers.get("location") ?? "";
    expect(badLoc).not.toContain("attacker.example.com");
    expect(badRedirectRes.status === 400 || (badRedirectRes.status === 302 && badLoc.includes("error"))).toBe(true);
    await badRedirectRes.text();

    // 2. Multi-org user hitting /authorize MUST be redirected to /select-org (never skipped)
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    const authUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("scope", "openid profile notes:read");
    authUrl.searchParams.set("state", `st-${suffix}`);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("resource", `${BASE_URL}/mcp`);

    const authRes = await exports.default.fetch(
      new Request(authUrl.toString(), {
        headers: { Cookie: userA.sessionCookie, "cf-connecting-ip": "198.51.100.241" },
        redirect: "manual",
      }),
    );
    expect(authRes.status).toBe(302);
    const selectOrgLoc = new URL(authRes.headers.get("location") ?? "", BASE_URL);
    expect(selectOrgLoc.pathname).toBe("/select-org");
    await authRes.text();

    // Select Org B and verify /consent displays Org B's exact ID
    const setB = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/organization/set-active`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: userA.sessionCookie },
        body: JSON.stringify({ organizationId: orgB.orgId }),
      }),
    );
    expect(setB.status).toBe(200);
    await setB.text();

    const contRes = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/continue`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: userA.sessionCookie },
        body: JSON.stringify({ postLogin: true, oauth_query: selectOrgLoc.search.slice(1) }),
      }),
    );
    const contBody = (await contRes.json()) as { url: string };
    const consentUrl = new URL(contBody.url, BASE_URL);
    expect(consentUrl.pathname).toBe("/consent");

    const consentPage = await exports.default.fetch(
      new Request(consentUrl.toString(), { headers: { Cookie: userA.sessionCookie } }),
    );
    const consentHtml = await consentPage.text();
    expect(consentHtml).toContain(orgB.orgId);
    // Extract signed consent_tx from the consent page (required by /consent-submit)
    const consentTxMatch = consentHtml.match(/var consentTx = "([^"]+)"/);
    expect(consentTxMatch?.[1]).toBeTruthy();
    const consentTxToken = consentTxMatch![1];

    const consentSubmit = await exports.default.fetch(
      new Request(`${BASE_URL}/consent-submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: userA.sessionCookie },
        body: JSON.stringify({
          accept: true,
          scope: "openid profile notes:read",
          oauth_query: consentUrl.search.slice(1),
          org_id: orgB.orgId,
          consent_tx: consentTxToken,
        }),
      }),
    );
    const consentData = (await consentSubmit.json()) as { url: string };
    const code = new URL(consentData.url).searchParams.get("code")!;

    // 3. Invalid PKCE verifier -> 400
    const badPkce = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.241" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          code_verifier: "wrong-verifier-value-that-fails-pkce-check",
          resource: `${BASE_URL}/mcp`,
        }).toString(),
      }),
    );
    expect(badPkce.status).toBe(400);
    await badPkce.text();

    // 4. Valid PKCE exchange -> 200, bound to Org B
    const goodToken = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.241" },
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
    expect(goodToken.status).toBe(200);
    const tokJson = (await goodToken.json()) as { access_token: string };
    const claims = JSON.parse(
      atob(tokJson.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    ) as { org_id: string };
    expect(claims.org_id).toBe(orgB.orgId);

    // 5. Authorization code replay -> 400
    const replayToken = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.241" },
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
    expect(replayToken.status).toBe(400);
    await replayToken.text();
  });

  it("Finding 5: enforces streaming CIMD byte cap, content-type checks, misleading content-length, and timeout", async () => {
    // Missing Content-Type
    const missingCt = createWorkersCimdFetcher({
      fetchImpl: async () => new Response(JSON.stringify({ client_name: "ChatGPT" }), { status: 200 }),
    });
    await expect(missingCt("https://chatgpt.com/oauth/client.json")).rejects.toThrow("content-type");

    // Misleading small Content-Length with oversized chunked stream -> cancelled and rejected
    let cancelled = false;
    let chunksSent = 0;
    const oversizedChunked = createWorkersCimdFetcher({
      maxBytes: 1024,
      fetchImpl: async () => {
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            chunksSent += 1;
            controller.enqueue(new Uint8Array(600));
            if (chunksSent >= 10) {
              controller.close();
            }
          },
          cancel() {
            cancelled = true;
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/json", "Content-Length": "100" },
        });
      },
    });
    await expect(oversizedChunked("https://chatgpt.com/oauth/client.json")).rejects.toThrow("exceeds");
    expect(cancelled).toBe(true);

    // Actual timeout abort
    const slowFetcher = createWorkersCimdFetcher({
      timeoutMs: 25,
      fetchImpl: async (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted-timeout")));
        }),
    });
    await expect(slowFetcher("https://chatgpt.com/oauth/client.json")).rejects.toThrow("aborted-timeout");
  });

  it("Finding 6: enforces D1-backed distributed rate limiting across separate Worker instances", async () => {
    const w1 = createWorkerHandler();
    const w2 = createWorkerHandler();
    const ip = "198.51.100.249";

    // /sign-up/email has custom rule max: 5 per 60s stored in D1 rateLimit table
    for (let i = 0; i < 5; i++) {
      const r = await (i % 2 === 0 ? w1 : w2).fetch(
        new Request(`${BASE_URL}/api/auth/sign-up/email`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: BASE_URL, "cf-connecting-ip": ip },
          body: JSON.stringify({
            name: `RL ${i}`,
            email: `rl-${crypto.randomUUID().slice(0, 8)}@stockroom.example`,
            password: "StrongPassword!123",
          }),
        }),
        env,
        {} as ExecutionContext,
      );
      expect(r.status).toBe(200);
      await r.text();
    }

    const blocked = await w2.fetch(
      new Request(`${BASE_URL}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL, "cf-connecting-ip": ip },
        body: JSON.stringify({
          name: "RL Blocked",
          email: `rl-blocked-${crypto.randomUUID().slice(0, 8)}@stockroom.example`,
          password: "StrongPassword!123",
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(blocked.status).toBe(429);
    await blocked.text();
  });

  it("Finding 7: verifies trusted-key wrong iss/aud/expired, CIMD OAuth flow, concurrent note isolation, cursor isolation, org RBAC, and token revocation", async () => {
    const userA = await provisionOAuthAccessToken({ name: "Trusted Key User A" });
    const userB = await provisionOAuthAccessToken({ name: "Trusted Key User B" });

    // 1. Positive control + wrong issuer, wrong audience, and expired token using the SAME trusted key helper
    const validTrusted = await createTrustedKeyAndSignJwt(
      { org_id: userA.orgId, scope: "notes:read", azp: userA.clientId },
      { issuer: `${BASE_URL}/api/auth`, audience: `${BASE_URL}/mcp`, subject: userA.userId, expiresIn: "5m" },
    );
    const validTrustedRes = await exports.default.fetch(mcpPost(validTrusted, "tools/list"));
    expect(validTrustedRes.status).toBe(200);
    await validTrustedRes.text();

    const wrongIssTrusted = await createTrustedKeyAndSignJwt(
      { org_id: userA.orgId, scope: "notes:read", azp: userA.clientId },
      { issuer: "https://wrong-issuer.example.com", audience: `${BASE_URL}/mcp`, subject: userA.userId, expiresIn: "5m" },
    );
    const wrongIssRes = await exports.default.fetch(mcpPost(wrongIssTrusted, "tools/list"));
    expect(wrongIssRes.status).toBe(401);
    await wrongIssRes.text();

    const wrongAudTrusted = await createTrustedKeyAndSignJwt(
      { org_id: userA.orgId, scope: "notes:read", azp: userA.clientId },
      { issuer: `${BASE_URL}/api/auth`, audience: "https://other.example.com/mcp", subject: userA.userId, expiresIn: "5m" },
    );
    const wrongAudRes = await exports.default.fetch(mcpPost(wrongAudTrusted, "tools/list"));
    expect(wrongAudRes.status).toBe(401);
    await wrongAudRes.text();

    const expiredTrusted = await createTrustedKeyAndSignJwt(
      { org_id: userA.orgId, scope: "notes:read", azp: userA.clientId },
      { issuer: `${BASE_URL}/api/auth`, audience: `${BASE_URL}/mcp`, subject: userA.userId, expiresIn: Math.floor(Date.now() / 1000) - 60 },
    );
    const expiredRes = await exports.default.fetch(mcpPost(expiredTrusted, "tools/list"));
    expect(expiredRes.status).toBe(401);
    await expiredRes.text();

    // Clean up synthetic test JWKS rows so Better Auth's encrypted key store remains intact.
    await env.AUTH_DB.prepare(`DELETE FROM jwks WHERE id LIKE 'trusted-test-kid-%'`).run();

    // 2. Simultaneous note creation & retrieval verifies actual private-data isolation (2 notes for A so cursor is non-null)
    const [createA, createA2, createB] = await Promise.all([
      exports.default.fetch(
        mcpPost(userA.accessToken, "tools/call", {
          name: "create_note",
          arguments: { title: "Simultaneous A1", body: "Only A1", category: "pricing" },
        }),
      ),
      exports.default.fetch(
        mcpPost(userA.accessToken, "tools/call", {
          name: "create_note",
          arguments: { title: "Simultaneous A2", body: "Only A2", category: "pricing" },
        }),
      ),
      exports.default.fetch(
        mcpPost(userB.accessToken, "tools/call", {
          name: "create_note",
          arguments: { title: "Simultaneous B", body: "Only B", category: "general" },
        }),
      ),
    ]);
    const bodyA = (await createA.json()) as { result: { structuredContent: { note: { id: string } } } };
    const bodyA2 = (await createA2.json()) as { result: { structuredContent: { note: { id: string } } } };
    const bodyB = (await createB.json()) as { result: { structuredContent: { note: { id: string } } } };
    const idA = bodyA.result.structuredContent.note.id;
    const idA2 = bodyA2.result.structuredContent.note.id;
    const idB = bodyB.result.structuredContent.note.id;

    const [listA, listB] = await Promise.all([
      exports.default.fetch(mcpPost(userA.accessToken, "tools/call", { name: "list_notes", arguments: { limit: 1 } })),
      exports.default.fetch(mcpPost(userB.accessToken, "tools/call", { name: "list_notes", arguments: { limit: 1 } })),
    ]);
    const listAJson = (await listA.json()) as { result: { structuredContent: { notes: Array<{ id: string }>; nextCursor: string | null } } };
    const listBJson = (await listB.json()) as { result: { structuredContent: { notes: Array<{ id: string }> } } };
    expect([idA, idA2]).toContain(listAJson.result.structuredContent.notes[0].id);
    expect(listBJson.result.structuredContent.notes.map((n) => n.id)).toEqual([idB]);

    // 3. Reusing User A's guaranteed non-null cursor by User B never leaks User A's notes
    expect(listAJson.result.structuredContent.nextCursor).toBeTruthy();
    const crossCursor = await exports.default.fetch(
      mcpPost(userB.accessToken, "tools/call", {
        name: "list_notes",
        arguments: { cursor: listAJson.result.structuredContent.nextCursor },
      }),
    );
    const crossJson = (await crossCursor.json()) as { result: { structuredContent?: { notes: Array<{ id: string }> } } };
    const leakedIds = crossJson.result.structuredContent?.notes.map((n) => n.id) ?? [];
    expect(leakedIds).not.toContain(idA);
    expect(leakedIds).not.toContain(idA2);

    // 4. GET /mcp and DELETE /mcp require auth (401); capabilities consistent on 2025-11-25
    const getUnauth = await exports.default.fetch(new Request(`${BASE_URL}/mcp`, { method: "GET" }));
    expect(getUnauth.status).toBe(401);
    await getUnauth.text();

    const delUnauth = await exports.default.fetch(new Request(`${BASE_URL}/mcp`, { method: "DELETE" }));
    expect(delUnauth.status).toBe(401);
    await delUnauth.text();

    const init2025 = await exports.default.fetch(
      mcpPost(
        userA.accessToken,
        "initialize",
        {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "vitest-sec", version: "1.0.0" },
        },
        99,
        "2025-11-25",
      ),
    );
    expect(init2025.status).toBe(200);
    const init2025Raw = await init2025.text();
    const init2025Payload = init2025Raw.startsWith("event:")
      ? (init2025Raw
          .split(/\r?\n/)
          .find((line) => line.startsWith("data:"))
          ?.slice(5)
          .trim() ?? "{}")
      : init2025Raw;
    const init2025Json = JSON.parse(init2025Payload) as {
      error?: unknown;
      result?: { capabilities?: { resources?: { listChanged?: boolean } } };
    };
    expect(init2025Json.error).toBeUndefined();
    expect(init2025Json.result?.capabilities).toBeDefined();
    expect(init2025Json.result?.capabilities?.resources?.listChanged).not.toBe(true);

    const discoverV2 = await exports.default.fetch(mcpPost(userA.accessToken, "server/discover", {}, 100));
    expect(discoverV2.status).toBe(200);
    const discoverV2Json = (await discoverV2.json()) as {
      error?: unknown;
      result?: { capabilities?: { resources?: { listChanged?: boolean } } };
    };
    expect(discoverV2Json.error).toBeUndefined();
    expect(discoverV2Json.result?.capabilities).toBeDefined();
    expect(discoverV2Json.result?.capabilities?.resources?.listChanged).not.toBe(true);

    // 5. Organization RBAC: member cannot self-promote to admin/owner
    await env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(`member_${userA.orgId}_${userB.userId}`, userA.orgId, userB.userId, "member", new Date().toISOString())
      .run();

    const selfPromote = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/organization/update-member-role`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: userB.sessionCookie },
        body: JSON.stringify({
          organizationId: userA.orgId,
          memberId: `member_${userA.orgId}_${userB.userId}`,
          role: "owner",
        }),
      }),
    );
    expect(selfPromote.ok).toBe(false);
    await selfPromote.text();

    // 6. Complete CIMD-based OAuth flow using controlled fictional metadata
    const cimdWorker = createWorkerHandler({
      cimdFetchImpl: async () =>
        new Response(
          JSON.stringify({
            client_id: "https://chatgpt.com/oauth/client.json",
            client_name: "ChatGPT Fictional Test",
            redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    const verifier = "cimd_verifier_0123456789abcdef0123456789abcdef";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    const cimdAuthUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
    cimdAuthUrl.searchParams.set("response_type", "code");
    cimdAuthUrl.searchParams.set("client_id", "https://chatgpt.com/oauth/client.json");
    cimdAuthUrl.searchParams.set("redirect_uri", "https://chatgpt.com/connector_platform_oauth_redirect");
    cimdAuthUrl.searchParams.set("scope", "openid notes:read");
    cimdAuthUrl.searchParams.set("state", "cimd-state-1");
    cimdAuthUrl.searchParams.set("code_challenge", challenge);
    cimdAuthUrl.searchParams.set("code_challenge_method", "S256");
    cimdAuthUrl.searchParams.set("resource", `${BASE_URL}/mcp`);

    const cimdAuthRes = await cimdWorker.fetch(
      new Request(cimdAuthUrl.toString(), {
        headers: { Cookie: userA.sessionCookie, "cf-connecting-ip": "198.51.100.242" },
        redirect: "manual",
      }),
      env,
      {} as ExecutionContext,
    );
    expect(cimdAuthRes.status).toBe(302);
    const cimdConsentUrl = new URL(cimdAuthRes.headers.get("location") ?? "", BASE_URL);
    await cimdAuthRes.text();

    // GET /consent to obtain the server-signed consent_tx (must use secure /consent-submit path)
    const cimdConsentPageRes = await cimdWorker.fetch(
      new Request(cimdConsentUrl.toString(), {
        method: "GET",
        headers: { Cookie: userA.sessionCookie, "cf-connecting-ip": "198.51.100.242" },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(cimdConsentPageRes.ok).toBe(true);
    const cimdConsentHtml = await cimdConsentPageRes.text();
    const cimdTxMatch = cimdConsentHtml.match(/var consentTx = "([^"]+)"/);
    expect(cimdTxMatch?.[1]).toBeTruthy();
    const cimdConsentTx = cimdTxMatch![1];
    const cimdOrgIdMatch = cimdConsentHtml.match(/<code>([^<]+)<\/code>/);
    expect(cimdOrgIdMatch?.[1]).toBeTruthy();
    const cimdOrgId = cimdOrgIdMatch![1];

    const cimdConsentRes = await cimdWorker.fetch(
      new Request(`${BASE_URL}/consent-submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: userA.sessionCookie },
        body: JSON.stringify({
          accept: true,
          scope: "openid notes:read",
          oauth_query: cimdConsentUrl.search.slice(1),
          org_id: cimdOrgId,
          consent_tx: cimdConsentTx,
        }),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(cimdConsentRes.status).toBe(200);
    const cimdCode = new URL(((await cimdConsentRes.json()) as { url: string }).url).searchParams.get("code")!;

    const cimdTokenRes = await cimdWorker.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.242" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: cimdCode,
          redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
          client_id: "https://chatgpt.com/oauth/client.json",
          code_verifier: verifier,
          resource: `${BASE_URL}/mcp`,
        }).toString(),
      }),
      env,
      {} as ExecutionContext,
    );
    expect(cimdTokenRes.status).toBe(200);
    const cimdTok = (await cimdTokenRes.json()) as { access_token: string };
    const cimdMcpRes = await cimdWorker.fetch(mcpPost(cimdTok.access_token, "tools/list"), env, {} as ExecutionContext);
    expect(cimdMcpRes.status).toBe(200);
    await cimdMcpRes.text();

    // 7. Token revocation (/api/auth/oauth2/revoke)
    const revokeRes = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/revoke`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.242" },
        body: new URLSearchParams({
          token: userA.refreshToken!,
          client_id: userA.clientId,
        }).toString(),
      }),
    );
    expect(revokeRes.status).toBe(200);
    await revokeRes.text();

    const postRevokeRefresh = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.242" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: userA.refreshToken!,
          client_id: userA.clientId,
          resource: `${BASE_URL}/mcp`,
        }).toString(),
      }),
    );
    expect(postRevokeRefresh.ok).toBe(false);
    await postRevokeRefresh.text();
  });

  it("V2: prevents interleaved consent org race condition via server-signed transaction binding", async () => {
    const user = await provisionOAuthAccessToken({ name: "Interleaved Consent User" });
    const orgB = await provisionOAuthAccessToken({ name: "Interleaved Org B" });

    await env.AUTH_DB.prepare(
      `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(`member_${orgB.orgId}_${user.userId}`, orgB.orgId, user.userId, "admin", new Date().toISOString())
      .run();

    const suffix = crypto.randomUUID().slice(0, 8);
    const redirectUri = "https://claude.ai/api/mcp/auth_callback";
    const regRes = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.243" },
        body: JSON.stringify({
          client_name: `interleave-client-${suffix}`,
          redirect_uris: [redirectUri],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          scope: "openid profile notes:read",
        }),
      }),
    );
    const { client_id: clientId } = (await regRes.json()) as { client_id: string };

    const startFlow = async (targetOrgId: string, state: string, verifier: string) => {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
      const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");

      const authUrl = new URL(`${BASE_URL}/api/auth/oauth2/authorize`);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("client_id", clientId);
      authUrl.searchParams.set("redirect_uri", redirectUri);
      authUrl.searchParams.set("scope", "openid profile notes:read");
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("code_challenge", challenge);
      authUrl.searchParams.set("code_challenge_method", "S256");
      authUrl.searchParams.set("resource", `${BASE_URL}/mcp`);

      const authRes = await exports.default.fetch(
        new Request(authUrl.toString(), {
          headers: { Cookie: user.sessionCookie, "cf-connecting-ip": "198.51.100.243" },
          redirect: "manual",
        }),
      );
      const selectLoc = new URL(authRes.headers.get("location") ?? "", BASE_URL);
      await authRes.text();

      const setRes = await exports.default.fetch(
        new Request(`${BASE_URL}/api/auth/organization/set-active`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: user.sessionCookie },
          body: JSON.stringify({ organizationId: targetOrgId }),
        }),
      );
      expect(setRes.status).toBe(200);
      await setRes.text();

      const contRes = await exports.default.fetch(
        new Request(`${BASE_URL}/api/auth/oauth2/continue`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: user.sessionCookie },
          body: JSON.stringify({ postLogin: true, oauth_query: selectLoc.search.slice(1) }),
        }),
      );
      const contData = (await contRes.json()) as { url: string };
      const consentUrl = new URL(contData.url, BASE_URL);

      const consentPage = await exports.default.fetch(
        new Request(consentUrl.toString(), { headers: { Cookie: user.sessionCookie } }),
      );
      const html = await consentPage.text();
      const txMatch = html.match(/var consentTx = "([^"]+)"/);
      expect(txMatch?.[1]).toBeTruthy();
      return { oauthQuery: consentUrl.search.slice(1), consentTx: txMatch![1], verifier };
    };

    // Tab 1 prepares consent for Org A; Tab 2 then switches shared session to Org B!
    const tab1 = await startFlow(user.orgId, `st-a-${suffix}`, "verifier_tab_a_0123456789abcdef0123456789");
    const tab2 = await startFlow(orgB.orgId, `st-b-${suffix}`, "verifier_tab_b_0123456789abcdef0123456789");

    // Tampered org_id with Tab 1's consentTx must fail closed (403)
    const tamperedConsent = await exports.default.fetch(
      new Request(`${BASE_URL}/consent-submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: user.sessionCookie },
        body: JSON.stringify({
          accept: true,
          scope: "openid profile notes:read",
          oauth_query: tab1.oauthQuery,
          org_id: orgB.orgId,
          consent_tx: tab1.consentTx,
        }),
      }),
    );
    expect(tamperedConsent.status).toBe(403);
    await tamperedConsent.text();

    // Tab 1 submits consent AFTER Tab 2 changed activeOrganizationId to Org B -> still gets Org A!
    const submit1 = await exports.default.fetch(
      new Request(`${BASE_URL}/consent-submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: user.sessionCookie },
        body: JSON.stringify({
          accept: true,
          scope: "openid profile notes:read",
          oauth_query: tab1.oauthQuery,
          org_id: user.orgId,
          consent_tx: tab1.consentTx,
        }),
      }),
    );
    expect(submit1.status).toBe(200);
    const code1 = new URL(((await submit1.json()) as { url: string }).url).searchParams.get("code")!;

    const submit2 = await exports.default.fetch(
      new Request(`${BASE_URL}/consent-submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL, Cookie: user.sessionCookie },
        body: JSON.stringify({
          accept: true,
          scope: "openid profile notes:read",
          oauth_query: tab2.oauthQuery,
          org_id: orgB.orgId,
          consent_tx: tab2.consentTx,
        }),
      }),
    );
    expect(submit2.status).toBe(200);
    const code2 = new URL(((await submit2.json()) as { url: string }).url).searchParams.get("code")!;

    const exchange = async (code: string, verifier: string) => {
      const r = await exports.default.fetch(
        new Request(`${BASE_URL}/api/auth/oauth2/token`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.243" },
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
      const j = (await r.json()) as { access_token: string };
      return JSON.parse(atob(j.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { org_id: string };
    };

    expect((await exchange(code1, tab1.verifier)).org_id).toBe(user.orgId);
    expect((await exchange(code2, tab2.verifier)).org_id).toBe(orgB.orgId);
  });

  it("V2: atomic personal organization provisioning prevents concurrent race recreation after revocation", async () => {
    const uid = `atomic-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    await env.AUTH_DB.prepare(
      `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(uid, "Atomic User", `${uid}@stockroom.example`, 1, now, now)
      .run();

    // Concurrent first-time provisioning: both resolve to the same single org
    const [org1, org2] = await Promise.all([
      ensurePersonalOrganization(env.AUTH_DB, { id: uid, name: "Atomic User" }),
      ensurePersonalOrganization(env.AUTH_DB, { id: uid, name: "Atomic User" }),
    ]);
    expect(org1).toBeTruthy();
    expect(org2).toBe(org1);

    // Revoke membership and attempt concurrent re-provisioning -> must fail closed (null)
    await env.AUTH_DB.prepare(`DELETE FROM member WHERE userId = ?`).bind(uid).run();
    const [after1, after2] = await Promise.all([
      ensurePersonalOrganization(env.AUTH_DB, { id: uid, name: "Atomic User" }),
      ensurePersonalOrganization(env.AUTH_DB, { id: uid, name: "Atomic User" }),
    ]);
    expect(after1).toBeNull();
    expect(after2).toBeNull();

    const cnt = await env.AUTH_DB.prepare(`SELECT COUNT(*) AS c FROM member WHERE userId = ?`)
      .bind(uid)
      .first<{ c: number }>();
    expect(Number(cnt?.c ?? 0)).toBe(0);
  });

  it("V3: direct external POST to /api/auth/oauth2/consent is blocked (must use /consent-submit)", async () => {
    // Verifies the route-level block that prevents consent transaction bypass.
    // The /consent-submit full flow is exercised by all tests that call provisionOAuthAccessToken
    // (since the helper was updated to go through GET /consent + POST /consent-submit).
    //
    // Path variant analysis (source-verified, not HTTP-tested due to workerd streaming body behaviour):
    //  - Trailing slash /api/auth/oauth2/consent/: passes block (no exact match) → better-call returns
    //    404 because its route has no trailing slash and skipTrailingSlashes is not set.
    //  - Percent-encoded slash /api/auth/oauth2%2Fconsent: url.pathname keeps %2F, startsWith("/api/auth/")
    //    still matches so it reaches auth.handler, but better-call cannot match the encoded path.
    //  - Alternate methods PUT/PATCH: our block is POST-only; better-call returns 405 for unregistered methods.
    //  - Query parameters don't affect url.pathname equality, so the block fires as expected.
    //
    // Reused-consent org binding (source-verified):
    //  - findConsent queries oauthConsent WHERE clientId=X AND userId=Y AND referenceId=activeOrgId,
    //    so a reused consent only matches the exact org it was originally granted for.
    //  - customAccessTokenClaims re-verifies D1 membership for referenceId before minting the token,
    //    so an org the user is no longer a member of never yields a valid access token.

    // 1. Unauthenticated direct POST to /api/auth/oauth2/consent -> 403 (no session required)
    const unauthDirectConsent = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: BASE_URL },
        body: JSON.stringify({ accept: true, scope: "openid notes:read", oauth_query: "" }),
      }),
    );
    expect(unauthDirectConsent.status).toBe(403);
    const unauthBody = (await unauthDirectConsent.json()) as { error: string };
    expect(unauthBody.error).toBe("forbidden");

    // 2. Authenticated direct POST to /api/auth/oauth2/consent -> 403 (route-level block applies
    //    regardless of session validity).
    // Insert a minimal user+org+session directly into D1 to avoid the full HTTP provision flow.
    // (Note: provisionOAuthAccessToken hangs when called as the first call in this test because
    //  auth.handler's consent response body does not close in workerd when invoked via /consent-submit
    //  as the very first Worker invocation in an isolated test run. The D1 session fixture avoids this
    //  while the route-level block is what we are testing — it fires before auth.handler is ever called.)
    const v3Id = crypto.randomUUID();
    const v3OrgId = `personal_${v3Id}`;
    const v3SessionToken = `v3tok_${crypto.randomUUID().replace(/-/g, "")}`;
    const v3SessionId = crypto.randomUUID();
    const now = new Date().toISOString();
    const expires = new Date(Date.now() + 3_600_000).toISOString();

    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(
        `INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)`,
      ).bind(v3Id, "V3 Block User", `v3-block-${v3Id.slice(0, 8)}@test.example`, now, now),
      env.AUTH_DB.prepare(
        `INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`,
      ).bind(v3OrgId, "V3 Block Workspace", `v3blk${v3Id.slice(0, 8)}`, now),
      env.AUTH_DB.prepare(
        `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
      ).bind(`mbr_${v3Id.slice(0, 8)}`, v3OrgId, v3Id, "owner", now),
      env.AUTH_DB.prepare(
        `INSERT INTO personalOrgProvisioned (userId, organizationId, provisionedAt) VALUES (?, ?, ?)`,
      ).bind(v3Id, v3OrgId, now),
      env.AUTH_DB.prepare(
        `INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId, activeOrganizationId) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(v3SessionId, expires, v3SessionToken, now, now, v3Id, v3OrgId),
    ]);

    const v3Cookie = `better-auth.session_token=${v3SessionToken}`;

    // Direct POST to /api/auth/oauth2/consent with valid session -> 403 (route-level block)
    const authenticatedBypass = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/consent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: v3Cookie,
        },
        body: JSON.stringify({
          accept: true,
          scope: "openid notes:read",
          oauth_query: `client_id=some-client&scope=openid+notes:read`,
        }),
      }),
    );
    expect(authenticatedBypass.status).toBe(403);
    const authBypassBody = (await authenticatedBypass.json()) as { error: string };
    expect(authBypassBody.error).toBe("forbidden");
  });
});
