import { AsyncLocalStorage } from "node:async_hooks";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";

// Request-scoped transaction binding so /consent-submit binds the exact displayed orgId
// to the OAuth authorization code without relying on mutable session.activeOrganizationId.
export const consentTxStorage = new AsyncLocalStorage<{ userId: string; orgId: string }>();

export const DEFAULT_VERIFIED_CIMD_URLS = new Set<string>([
  "https://chatgpt.com/oauth/client.json",
  "https://claude.ai/oauth/client.json",
  "https://claude.com/oauth/client.json",
  "https://claude.ai/oauth/mcp-oauth-client-metadata",
]);

// URLs that may be fetched by the CIMD fetcher: client metadata documents plus
// the JWKS endpoints that private_key_jwt clients declare in their metadata.
// ChatGPT declares token_endpoint_auth_method: private_key_jwt and jwks_uri:
// https://chatgpt.com/oauth/jwks.json — that endpoint must be reachable so
// Better Auth can verify the client assertion during token exchange.
export const DEFAULT_VERIFIED_CIMD_FETCH_URLS = new Set<string>([
  ...DEFAULT_VERIFIED_CIMD_URLS,
  "https://chatgpt.com/oauth/jwks.json",
]);

export const MCP_SUPPORTED_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "inventory:read",
  "inventory:write",
  "members:read",
] as const;

const REJECTED_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const CIMD_TIMEOUT_MS = 5_000;
const CIMD_MAX_BYTES = 64 * 1024;

const PRIVATE_OR_LOCAL_HOST_PATTERNS = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[0-1])\./,
  /^0\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^\[?::1\]?$/i,
  /^\[?fe80:/i,
  /^\[?fc/i,
  /^\[?fd/i,
];

function isIpLiteral(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bare)) return true;
  if (bare.includes(":")) return true;
  return false;
}

export function validateCimdUrl(
  rawUrl: string,
  allowedUrls: ReadonlySet<string> = DEFAULT_VERIFIED_CIMD_URLS,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid CIMD client_id URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("CIMD URLs must use HTTPS.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("CIMD URLs must not contain credentials.");
  }
  if (parsed.port && parsed.port !== "443") {
    throw new Error("CIMD URLs must not use non-standard ports.");
  }
  if (parsed.hash) {
    throw new Error("CIMD URLs must not contain fragments.");
  }

  const hostname = parsed.hostname.toLowerCase();
  if (isIpLiteral(hostname)) {
    throw new Error("CIMD URLs must not use IP literals.");
  }
  for (const pattern of PRIVATE_OR_LOCAL_HOST_PATTERNS) {
    if (pattern.test(hostname)) {
      throw new Error("CIMD URLs must not target local or private hostnames.");
    }
  }

  const canonical = parsed.toString();
  if (!allowedUrls.has(canonical)) {
    throw new Error(`CIMD client URL is not in the verified-client allowlist: ${canonical}`);
  }

  return parsed;
}

export interface WorkersCimdFetchOptions {
  allowedUrls?: ReadonlySet<string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!response.body) {
    return new Uint8Array(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`CIMD metadata document exceeds ${maxBytes}-byte limit.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const result = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

/**
 * Workers-compatible CIMD metadata fetcher.
 *
 * Cloudflare Workers' fetch() does not expose resolve-once DNS pinning, so
 * arbitrary-domain CIMD fetching cannot be safely guaranteed against DNS
 * rebinding. We enforce HTTPS, block private/IP hosts, enforce a restrictive
 * verified-client allowlist, refuse redirects (301, 302, 303, 307, 308),
 * allow 304 Not Modified only for conditional cache revalidation, enforce JSON
 * content-type, enforce timeout, and stream-cap the response body size.
 */
export function createWorkersCimdFetcher(options: WorkersCimdFetchOptions = {}) {
  const allowedUrls = options.allowedUrls ?? DEFAULT_VERIFIED_CIMD_URLS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? CIMD_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? CIMD_MAX_BYTES;

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const validatedUrl = validateCimdUrl(rawUrl, allowedUrls);
    const headers = new Headers(init?.headers);
    const hasConditionalHeader =
      headers.has("if-none-match") || headers.has("if-modified-since");

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = init?.signal
      ? AbortSignal.any([init.signal, timeoutSignal])
      : timeoutSignal;

    const response = await fetchImpl(validatedUrl.toString(), {
      ...init,
      signal: combinedSignal,
      redirect: "manual",
    });

    if (REJECTED_REDIRECT_STATUSES.has(response.status)) {
      throw new Error(
        `CIMD metadata fetch refused redirect status ${response.status}.`,
      );
    }

    if (response.status === 304) {
      if (!hasConditionalHeader) {
        throw new Error(
          "CIMD metadata fetch received unexpected 304 Not Modified without conditional headers.",
        );
      }
      return response;
    }

    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        `CIMD metadata fetch refused unexpected 3xx status ${response.status}.`,
      );
    }

    if (response.ok) {
      const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
      const mediaType = contentType.split(";")[0]?.trim() ?? "";
      if (
        mediaType !== "application/json" &&
        !mediaType.endsWith("+json")
      ) {
        await response.body?.cancel().catch(() => {});
        throw new Error(
          `CIMD metadata fetch refused unsupported content-type: ${contentType || "(missing)"}`,
        );
      }

      const contentLengthHeader = response.headers.get("content-length");
      if (contentLengthHeader) {
        const declaredLength = Number(contentLengthHeader);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          await response.body?.cancel().catch(() => {});
          throw new Error(
            `CIMD metadata document exceeds ${maxBytes}-byte limit.`,
          );
        }
      }

      const bodyBytes = await readBoundedResponseBytes(response, maxBytes);
      return new Response(bodyBytes as BodyInit, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }

    return response;
  };
}

export function getCanonicalMcpResource(baseURL: string): string {
  const normalized = baseURL.replace(/\/+$/, "");
  return `${normalized}/mcp`;
}

/**
 * First-time-only personal organization provisioning.
 *
 * Uses `personalOrgProvisioned` to distinguish a brand-new user from a user
 * whose membership was deliberately revoked. Never recreates a revoked
 * personal organization or re-grants owner role after revocation.
 *
 * Returns null (fail-closed) when the user was already provisioned once and
 * now has zero active memberships.
 */
export async function ensurePersonalOrganization(
  db: D1Database,
  user: { id: string; name?: string | null; email?: string | null },
): Promise<string | null> {
  const existingMembership = await db
    .prepare(
      `SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1`,
    )
    .bind(user.id)
    .first<{ organizationId: string }>();

  if (existingMembership?.organizationId) {
    // Backfill marker if user was enrolled before marker existed.
    await db
      .prepare(
        `INSERT OR IGNORE INTO personalOrgProvisioned (userId, organizationId, provisionedAt) VALUES (?, ?, ?)`,
      )
      .bind(user.id, existingMembership.organizationId, new Date().toISOString())
      .run();
    return existingMembership.organizationId;
  }

  const previouslyProvisioned = await db
    .prepare(
      `SELECT organizationId FROM personalOrgProvisioned WHERE userId = ? LIMIT 1`,
    )
    .bind(user.id)
    .first<{ organizationId: string }>();

  if (previouslyProvisioned) {
    // Personal org was already provisioned once and all memberships were revoked: fail closed.
    return null;
  }

  const orgId = `personal_${user.id}`;
  const slug = `personal-${user.id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16)}`;
  const displayName = user.name?.trim()
    ? `${user.name.trim()}'s Workspace`
    : "Personal Workspace";
  const now = new Date().toISOString();

  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO organization (id, name, slug, createdAt)
         SELECT ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM personalOrgProvisioned WHERE userId = ?)`,
      )
      .bind(orgId, displayName, slug, now, user.id),
    db
      .prepare(
        `INSERT OR IGNORE INTO member (id, organizationId, userId, role, createdAt)
         SELECT ?, ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM personalOrgProvisioned WHERE userId = ?)
           AND NOT EXISTS (SELECT 1 FROM member WHERE userId = ?)`,
      )
      .bind(`member_${orgId}_${user.id}`, orgId, user.id, "owner", now, user.id, user.id),
    db
      .prepare(
        `INSERT OR IGNORE INTO personalOrgProvisioned (userId, organizationId, provisionedAt) VALUES (?, ?, ?)`,
      )
      .bind(user.id, orgId, now),
  ]);

  const resolved = await db
    .prepare(
      `SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt ASC LIMIT 1`,
    )
    .bind(user.id)
    .first<{ organizationId: string }>();

  return resolved?.organizationId ?? null;
}

export async function verifyUserOrgMembership(
  db: D1Database,
  userId: string,
  organizationId: string,
): Promise<{ organizationId: string; role: string } | null> {
  const row = await db
    .prepare(
      `SELECT organizationId, role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1`,
    )
    .bind(userId, organizationId)
    .first<{ organizationId: string; role: string }>();

  return row ?? null;
}

export async function countUserOrgMemberships(
  db: D1Database,
  userId: string,
): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM member WHERE userId = ?`)
    .bind(userId)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export function isAdminRole(role: string): boolean {
  const roles = role
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  return roles.includes("owner") || roles.includes("admin");
}

export function canImportOrdersRole(role: string): boolean {
  const roles = role
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  return roles.includes("owner") || roles.includes("admin") || roles.includes("member");
}

export interface AuthFactoryOptions {
  cimdAllowedUrls?: ReadonlySet<string>;
  cimdFetchImpl?: typeof fetch;
  cimdTimeoutMs?: number;
  cimdMaxBytes?: number;
}

export function createAuth(
  env: Pick<Env, "AUTH_DB" | "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL"> & {
    PASSWORD_KDF: Pick<Env["PASSWORD_KDF"], "getByName">;
  },
  options: AuthFactoryOptions = {},
) {
  const baseURL = env.BETTER_AUTH_URL.replace(/\/+$/, "");
  const resource = getCanonicalMcpResource(baseURL);
  const cimdAllowedUrls = options.cimdAllowedUrls ?? DEFAULT_VERIFIED_CIMD_URLS;
  // The fetcher needs to reach JWKS endpoints declared in approved client metadata documents
  // (e.g. ChatGPT's jwks_uri) in addition to the metadata documents themselves.
  // isMetadataDocumentUrlAllowed stays restricted to cimdAllowedUrls so only real client
  // metadata URLs are accepted as OAuth client IDs.
  const cimdFetchAllowedUrls: ReadonlySet<string> =
    options.cimdAllowedUrls != null
      ? options.cimdAllowedUrls  // test overrides supply their own fetch set
      : DEFAULT_VERIFIED_CIMD_FETCH_URLS;

  return betterAuth({
    database: env.AUTH_DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL,
    // Prevent browser session JWT /token endpoint from being confused with MCP OAuth access tokens.
    disabledPaths: ["/token"],
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 60,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 5 },
        "/oauth2/register": { window: 60, max: 10 },
        "/oauth2/token": { window: 60, max: 30 },
      },
    },
    emailAndPassword: {
      enabled: true,
      password: {
        hash: (password) => env.PASSWORD_KDF.getByName("better-auth").hash(password),
        verify: (input) => env.PASSWORD_KDF.getByName("better-auth").verify(input),
      },
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            await ensurePersonalOrganization(env.AUTH_DB, user);
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const activeOrgId = (session as Record<string, unknown>)
              .activeOrganizationId as string | null | undefined;
            if (activeOrgId) {
              const membership = await verifyUserOrgMembership(
                env.AUTH_DB,
                session.userId,
                activeOrgId,
              );
              if (membership) {
                return { data: session };
              }
            }

            const orgId = await ensurePersonalOrganization(env.AUTH_DB, {
              id: session.userId,
            });
            if (!orgId) {
              throw new Error(
                "No active organization membership found; account access has been revoked.",
              );
            }
            return {
              data: {
                ...session,
                activeOrganizationId: orgId,
              },
            };
          },
        },
      },
    },
    plugins: [
      jwt({
        disableSettingJwtHeader: true,
      }),
      organization(),
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource,
        scopes: [...MCP_SUPPORTED_SCOPES],
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultScopes: [
          "openid",
          "profile",
          "email",
          "inventory:read",
          "inventory:write",
          "members:read",
        ],
        clientRegistrationAllowedScopes: [...MCP_SUPPORTED_SCOPES],
        postLogin: {
          page: "/select-org",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const activeOrgId = (session as Record<string, unknown>)
              .activeOrganizationId as string | null | undefined;
            const membershipCount = await countUserOrgMemberships(env.AUTH_DB, user.id);

            // Fail closed if user has no active memberships.
            if (membershipCount === 0) {
              return true;
            }

            // Multi-org users must explicitly select their organization on initial entry.
            if (!isContinuation && membershipCount > 1) {
              return true;
            }

            if (!activeOrgId) {
              return true;
            }
            const membership = await verifyUserOrgMembership(
              env.AUTH_DB,
              user.id,
              activeOrgId,
            );
            return !membership;
          },
          consentReferenceId: async ({ user, session }) => {
            // When called from /consent-submit, consentTxStorage holds the HMAC-verified
            // transaction binding that pins the exact displayed orgId. Use it exclusively.
            const txBinding = consentTxStorage.getStore();
            if (txBinding) {
              if (txBinding.userId !== user.id) {
                throw new Error("Consent transaction user mismatch.");
              }
              const membership = await verifyUserOrgMembership(
                env.AUTH_DB,
                user.id,
                txBinding.orgId,
              );
              if (!membership) {
                throw new Error("User is not an active member of the consent organization.");
              }
              return membership.organizationId;
            }

            // Fallback for Better Auth's internal authorize endpoint (e.g. reused-consent check
            // during /api/auth/oauth2/authorize). Direct external POST to /api/auth/oauth2/consent
            // is blocked at the route level in src/index.ts before this callback is ever reached.
            const activeOrgId = (session as Record<string, unknown>)
              .activeOrganizationId as string | null | undefined;
            if (!activeOrgId) {
              throw new Error("No active organization selected for OAuth consent.");
            }
            const membership = await verifyUserOrgMembership(
              env.AUTH_DB,
              user.id,
              activeOrgId,
            );
            if (!membership) {
              throw new Error("User is not an active member of the selected organization.");
            }
            return membership.organizationId;
          },
        },
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user) return {};
          if (!referenceId) {
            throw new Error("OAuth authorization is missing an organization referenceId.");
          }
          const membership = await verifyUserOrgMembership(
            env.AUTH_DB,
            user.id,
            referenceId,
          );
          if (!membership) {
            throw new Error("User is not an active member of the authorized organization.");
          }
          return { org_id: membership.organizationId };
        },
      }),
      cimd({
        metadataProfile: "mcp-2026-07-28",
        fetchClientMetadataResource: createWorkersCimdFetcher({
          allowedUrls: cimdFetchAllowedUrls,
          fetchImpl: options.cimdFetchImpl,
          timeoutMs: options.cimdTimeoutMs,
          maxBytes: options.cimdMaxBytes,
        }),
        isMetadataDocumentUrlAllowed: (clientIdUrl) => {
          try {
            validateCimdUrl(clientIdUrl, cimdAllowedUrls);
            return true;
          } catch {
            return false;
          }
        },
      }),
    ],
  });
}

export type AppAuth = ReturnType<typeof createAuth>;
