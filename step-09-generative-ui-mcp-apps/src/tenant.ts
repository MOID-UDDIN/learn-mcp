/**
 * src/tenant.ts — Verified tenant context, tier routing, and tenant-scoped helpers.
 *
 * Every authenticated request resolves TenantContext once from the verified
 * OAuth token and live D1 membership check. No tool or resource ever accepts
 * org_id or user_id as input.
 */

export type TenantTier = "shared" | "enterprise";

export interface TenantContext {
  orgId: string;
  userId: string;
  role: string;
  tier: TenantTier;
  databaseBindingName: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";
  scopes: ReadonlySet<string>;
}

/**
 * Carried on every background queue message, Workflow run, task, and event
 * in later steps so consumers can re-verify live membership and role before acting.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

/**
 * Build a tenant-scoped Workers KV key: `org:<orgId>:<part1>:<part2>...`.
 * Throws if orgId or any key part is empty.
 */
export function tenantKey(
  ctx: Pick<TenantContext, "orgId">,
  ...parts: string[]
): string {
  if (!ctx.orgId || !ctx.orgId.trim()) {
    throw new Error("tenantKey: orgId must not be empty.");
  }
  if (parts.length === 0) {
    throw new Error("tenantKey: at least one key part is required.");
  }
  const sanitized = parts.map((p) => {
    const trimmed = p.trim();
    if (!trimmed) {
      throw new Error("tenantKey: key parts must not be empty.");
    }
    return trimmed;
  });
  return `org:${ctx.orgId}:${sanitized.join(":")}`;
}

/**
 * Build a tenant-scoped Durable Object name from verified IDs, never from tool input.
 * - "user" scope (default): `org:<orgId>:user:<userId>`
 * - "org" scope: `org:<orgId>`
 */
export function tenantObjectName(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  scope: "user" | "org" = "user",
): string {
  if (!ctx.orgId || !ctx.orgId.trim()) {
    throw new Error("tenantObjectName: orgId must not be empty.");
  }
  if (scope === "org") {
    return `org:${ctx.orgId}`;
  }
  if (!ctx.userId || !ctx.userId.trim()) {
    throw new Error("tenantObjectName: userId must not be empty for user-scoped objects.");
  }
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}

export function createTenantEnvelope(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  requestId: string = crypto.randomUUID(),
): TenantEnvelope {
  if (!ctx.orgId || !ctx.userId) {
    throw new Error("createTenantEnvelope: orgId and userId are required.");
  }
  return {
    orgId: ctx.orgId,
    userId: ctx.userId,
    requestId,
  };
}
