import { env, exports } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";

export const BASE_URL = "http://localhost:8787";
/** MCP protocol header the stateless transport requires on every /mcp POST. */
export const PROTOCOL_VERSION = "2026-07-28";

/**
 * Per-request envelope the 2026-07-28 protocol requires in params._meta.
 * Capabilities stay empty so destructive-tool tests exercise the plain
 * two-call confirmation fallback rather than form-mode elicitation.
 */
export function envelopeMeta(clientName = "vitest-step21") {
  return {
    [PROTOCOL_VERSION_META_KEY]: PROTOCOL_VERSION,
    [CLIENT_INFO_META_KEY]: { name: clientName, version: "1.0.0" },
    [CLIENT_CAPABILITIES_META_KEY]: {},
  };
}

/** Headers required by the stateless HTTP transport for /mcp requests. */
export function mcpHeaders(token: string | null, method: string, toolName?: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Host: new URL(BASE_URL).host,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "Mcp-Method": method,
    ...(toolName ? { "Mcp-Name": toolName } : {}),
  };
}

/** Ordinary integration fixtures explicitly complete the two-call protocol. */
export async function fetchWithFixtureConfirmation(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init);
  const response = await exports.default.fetch(request.clone() as Request);
  const method = request.headers.get("mcp-method");
  if (request.method !== "POST" || (method !== "tools/call" && method !== "tasks/cancel")) {
    return response;
  }
  const body = await response.clone().text();
  const challenge = body.match(/Type ([\w-]+) to confirm\.[^\n]*?confirmation_token: (v1\.[\w-]+\.[\w-]+)/);
  if (!challenge) return response;
  const message = await request.json() as { params: Record<string, unknown> & { arguments?: Record<string, unknown> } };
  const confirmation = {
    confirmation: challenge[1],
    confirmation_token: challenge[2],
  };
  if (method === "tasks/cancel") Object.assign(message.params, confirmation);
  else message.params.arguments = { ...message.params.arguments, ...confirmation };
  return exports.default.fetch(new Request(request.url, {
    method: request.method, headers: request.headers, body: JSON.stringify(message),
  }));
}

export async function ensureVitestD1Schema(): Promise<void> {
  const existing = await env.AUTH_DB.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name='user'`,
  ).first<{ name: string }>();
  if (existing) return;

  const statements = [
    `create table "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null)`,
    `create table "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade, "activeOrganizationId" text)`,
    `create table "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null)`,
    `create table "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null)`,
    `create table "jwks" ("id" text not null primary key, "publicKey" text not null, "privateKey" text not null, "createdAt" date not null, "expiresAt" date, "alg" text, "crv" text)`,
    `create table "organization" ("id" text not null primary key, "name" text not null, "slug" text not null unique, "logo" text, "createdAt" date not null, "metadata" text)`,
    `create table "member" ("id" text not null primary key, "organizationId" text not null references "organization" ("id") on delete cascade, "userId" text not null references "user" ("id") on delete cascade, "role" text not null, "createdAt" date not null)`,
    `create table "invitation" ("id" text not null primary key, "organizationId" text not null references "organization" ("id") on delete cascade, "email" text not null, "role" text, "status" text not null, "expiresAt" date not null, "createdAt" date not null, "inviterId" text not null references "user" ("id") on delete cascade)`,
    `create table "oauthClient" ("id" text not null primary key, "clientId" text not null unique, "clientSecret" text, "clientDiscoveryId" text, "disabled" integer, "skipConsent" integer, "enableEndSession" integer, "subjectType" text, "scopes" text, "clientCredentialsScopes" text, "userId" text references "user" ("id") on delete cascade, "createdAt" date, "updatedAt" date, "name" text, "uri" text, "icon" text, "contacts" text, "tos" text, "policy" text, "softwareId" text, "softwareVersion" text, "softwareStatement" text, "redirectUris" text not null, "postLogoutRedirectUris" text, "backchannelLogoutUri" text, "backchannelLogoutSessionRequired" integer, "tokenEndpointAuthMethod" text, "applicationType" text, "jwks" text, "jwksUri" text, "grantTypes" text, "responseTypes" text, "requirePKCE" integer, "dpopBoundAccessTokens" integer, "referenceId" text, "metadata" text)`,
    `create table "oauthResource" ("id" text not null primary key, "identifier" text not null unique, "name" text not null, "accessTokenTtl" integer, "refreshTokenTtl" integer, "signingAlgorithm" text, "signingKeyId" text, "allowedScopes" text, "customClaims" text, "dpopBoundAccessTokensRequired" integer, "disabled" integer, "createdAt" date, "updatedAt" date, "policyVersion" integer, "metadata" text)`,
    `create table "oauthClientResource" ("id" text not null primary key, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "resourceId" text not null references "oauthResource" ("identifier") on delete cascade, "metadata" text, "createdAt" date)`,
    `create table "oauthRefreshToken" ("id" text not null primary key, "token" text not null unique, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "sessionId" text references "session" ("id") on delete set null, "userId" text not null references "user" ("id") on delete cascade, "referenceId" text, "authorizationCodeId" text, "resources" text, "requestedUserInfoClaims" text, "expiresAt" date not null, "createdAt" date not null, "revoked" date, "rotatedAt" date, "rotationReplayResponse" text, "rotationReplayExpiresAt" date, "authTime" date, "confirmation" text, "scopes" text not null)`,
    `create table "oauthAccessToken" ("id" text not null primary key, "token" text not null unique, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "sessionId" text references "session" ("id") on delete set null, "userId" text references "user" ("id") on delete cascade, "referenceId" text, "authorizationCodeId" text, "resources" text, "requestedUserInfoClaims" text, "refreshId" text references "oauthRefreshToken" ("id") on delete cascade, "expiresAt" date not null, "createdAt" date not null, "revoked" date, "confirmation" text, "scopes" text not null)`,
    `create table "oauthConsent" ("id" text not null primary key, "clientId" text not null references "oauthClient" ("clientId") on delete cascade, "userId" text references "user" ("id") on delete cascade, "referenceId" text, "resources" text, "requestedUserInfoClaims" text, "scopes" text not null, "createdAt" date not null, "updatedAt" date not null)`,
    `create table "oauthClientAssertion" ("id" text not null primary key, "expiresAt" date not null)`,
    `create table if not exists "rateLimit" ("id" text not null primary key, "key" text not null, "count" integer not null, "lastRequest" integer not null)`,
    `create unique index if not exists "rateLimit_key_uidx" on "rateLimit" ("key")`,
    `create table if not exists "personalOrgProvisioned" ("userId" text not null primary key references "user" ("id") on delete cascade, "organizationId" text not null, "provisionedAt" date not null)`,
  ];

  await env.AUTH_DB.batch(statements.map((sql) => env.AUTH_DB.prepare(sql)));
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) {
    bin += String.fromCharCode(b);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64UrlEncode(bytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge };
}

function mergeCookies(existing: string, setCookieHeaders: string[]): string {
  const map = new Map<string, string>();
  if (existing) {
    for (const part of existing.split(";")) {
      const idx = part.indexOf("=");
      if (idx > 0) {
        map.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim());
      }
    }
  }
  for (const header of setCookieHeaders) {
    const first = header.split(";")[0];
    const idx = first.indexOf("=");
    if (idx > 0) {
      map.set(first.slice(0, idx).trim(), first.slice(idx + 1).trim());
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function getSetCookies(headers: Headers): string[] {
  const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === "function") {
    return getSetCookie.call(headers);
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

export interface ProvisionedOAuthSession {
  userId: string;
  email: string;
  orgId: string;
  clientId: string;
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  sessionCookie: string;
}

export async function provisionOAuthAccessToken(opts?: {
  name?: string;
  email?: string;
  scope?: string;
}): Promise<ProvisionedOAuthSession> {
  await ensureVitestD1Schema();

  const suffix = crypto.randomUUID().slice(0, 8);
  const testIp = `198.51.100.${(parseInt(suffix.slice(0, 2), 16) % 250) + 1}`;
  const name = opts?.name ?? `Test User ${suffix}`;
  const email = opts?.email ?? `user-${suffix}@stockroom.example`;
  const password = "StrongTestPassword!123";
  // Default scope includes inventory:read, inventory:write, and members:read
  const scope = opts?.scope ?? "openid profile email offline_access inventory:read inventory:write members:read";
  const redirectUri = "https://claude.ai/api/mcp/auth_callback";

  // 1. Sign up user (creates personal org via databaseHook)
  const signUpRes = await exports.default.fetch(
    new Request(`${BASE_URL}/api/auth/sign-up/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: BASE_URL,
        "cf-connecting-ip": testIp,
      },
      body: JSON.stringify({ name, email, password }),
    }),
  );
  if (signUpRes.status !== 200) {
    throw new Error(`Sign-up failed (${signUpRes.status}): ${await signUpRes.text()}`);
  }
  const signUpBody = (await signUpRes.json()) as { user: { id: string } };
  const userId = signUpBody.user.id;
  let cookie = mergeCookies("", getSetCookies(signUpRes.headers));

  const memberRow = await env.AUTH_DB.prepare(
    `SELECT organizationId FROM member WHERE userId = ? LIMIT 1`,
  )
    .bind(userId)
    .first<{ organizationId: string }>();
  if (!memberRow?.organizationId) {
    throw new Error("Personal organization was not created on sign-up.");
  }
  const orgId = memberRow.organizationId;

  // 2. Register DCR client
  const regRes = await exports.default.fetch(
    new Request(`${BASE_URL}/api/auth/oauth2/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": testIp,
      },
      body: JSON.stringify({
        client_name: `vitest-client-${suffix}`,
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope,
      }),
    }),
  );
  if (regRes.status !== 200 && regRes.status !== 201) {
    throw new Error(`DCR register failed (${regRes.status}): ${await regRes.text()}`);
  }
  const regBody = (await regRes.json()) as { client_id: string };
  const clientId = regBody.client_id;

  // 3. Start Authorization Code + PKCE flow
  const { verifier, challenge } = await createPkcePair();
  const state = `state-${suffix}`;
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
      headers: { Cookie: cookie, "cf-connecting-ip": testIp },
      redirect: "manual",
    }),
  );
  cookie = mergeCookies(cookie, getSetCookies(authRes.headers));

  if (authRes.status !== 302) {
    throw new Error(`Expected 302 from /authorize, got ${authRes.status}: ${await authRes.text()}`);
  }

  let nextLocation = authRes.headers.get("location") ?? "";
  let nextUrl = new URL(nextLocation, BASE_URL);

  // Handle postLogin (/select-org) if triggered
  if (nextUrl.pathname === "/select-org") {
    const contRes = await exports.default.fetch(
      new Request(`${BASE_URL}/api/auth/oauth2/continue`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: cookie,
          "cf-connecting-ip": testIp,
        },
        body: JSON.stringify({
          postLogin: true,
          oauth_query: nextUrl.search.slice(1),
        }),
      }),
    );
    cookie = mergeCookies(cookie, getSetCookies(contRes.headers));
    if (contRes.status !== 200) {
      throw new Error(`oauth2/continue failed (${contRes.status}): ${await contRes.text()}`);
    }
    const contBody = (await contRes.json()) as { url?: string };
    nextLocation = contBody.url ?? "";
    nextUrl = new URL(nextLocation, BASE_URL);
  }

  // Handle /consent — must go through /consent-submit with signed consent_tx
  if (nextUrl.pathname === "/consent") {
    // GET /consent to mint a server-signed consent_tx token
    const consentPageRes = await exports.default.fetch(
      new Request(nextUrl.toString(), {
        method: "GET",
        headers: { Cookie: cookie, "cf-connecting-ip": testIp },
      }),
    );
    cookie = mergeCookies(cookie, getSetCookies(consentPageRes.headers));
    if (!consentPageRes.ok) {
      throw new Error(`GET /consent failed (${consentPageRes.status}): ${await consentPageRes.text()}`);
    }
    const consentHtml = await consentPageRes.text();
    // Extract the HMAC-signed consent_tx minted by the server
    const txMatch = consentHtml.match(/var consentTx = "([^"]+)"/);
    if (!txMatch?.[1]) {
      throw new Error("Could not extract consent_tx from /consent page.");
    }
    const consentTx = txMatch[1];

    // Extract orgId displayed on the consent page
    const orgIdMatch = consentHtml.match(/<code>([^<]+)<\/code>/);
    if (!orgIdMatch?.[1]) {
      throw new Error("Could not extract orgId from /consent page.");
    }
    const displayedOrgId = orgIdMatch[1];

    // POST to /consent-submit (the secure path) with the signed consent_tx
    const consentRes = await exports.default.fetch(
      new Request(`${BASE_URL}/consent-submit`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: BASE_URL,
          Cookie: cookie,
          "cf-connecting-ip": testIp,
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
    cookie = mergeCookies(cookie, getSetCookies(consentRes.headers));
    if (consentRes.status !== 200) {
      throw new Error(`/consent-submit failed (${consentRes.status}): ${await consentRes.text()}`);
    }
    const consentBody = (await consentRes.json()) as { url?: string; redirect_uri?: string };
    nextLocation = consentBody.url ?? consentBody.redirect_uri ?? "";
    nextUrl = new URL(nextLocation, BASE_URL);
  }

  const code = nextUrl.searchParams.get("code");
  const returnedState = nextUrl.searchParams.get("state");
  if (!code || returnedState !== state) {
    throw new Error(`Expected authorization code & matching state, got: ${nextUrl.toString()}`);
  }

  // 4. Exchange code for tokens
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
  if (tokenRes.status !== 200) {
    throw new Error(`Token exchange failed (${tokenRes.status}): ${await tokenRes.text()}`);
  }
  const tokenBody = (await tokenRes.json()) as {
    access_token: string;
    refresh_token?: string;
    id_token?: string;
  };

  return {
    userId,
    email,
    orgId,
    clientId,
    accessToken: tokenBody.access_token,
    refreshToken: tokenBody.refresh_token,
    idToken: tokenBody.id_token,
    sessionCookie: cookie,
  };
}
