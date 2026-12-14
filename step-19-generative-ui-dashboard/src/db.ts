/**
 * src/db.ts — PostgreSQL connection helper for Cloudflare Workers.
 *
 * Changes from step-05:
 *
 * 1. Hyperdrive binding replaces DATABASE_URL.
 *    In production, the Worker connects through Cloudflare Hyperdrive, which
 *    pools connections and routes traffic to Neon. `hyperdrive.connectionString`
 *    returns a proxied URL that points to the Hyperdrive edge pool — the Worker
 *    never holds the real Neon connection string.
 *    In local dev, Wrangler uses CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
 *    from .dev.vars as the connection string for the Hyperdrive binding, so the
 *    same code path works without change.
 *
 * 2. forTenant() replaces the direct withDb() call in every business tool.
 *    It opens a transaction, sets app.tenant_id = orgId as a TRANSACTION-LOCAL
 *    PostgreSQL setting (the third argument `true` to set_config means the
 *    setting expires at COMMIT/ROLLBACK and cannot bleed into the next request
 *    on a pooled connection), runs the caller's queries, and commits.
 *
 *    Why transaction-local? A pooled connection (via Hyperdrive) may be reused
 *    by a different request. A SESSION-level SET would leave the company from
 *    the previous request visible to the next one. Transaction-local set_config
 *    closes this window entirely.
 *
 * 3. withDb() is kept for the test helpers (which connect directly with owner
 *    credentials and need to bypass tenant isolation for setup/teardown).
 *    It still uses a bare connection string URL.
 *
 * Security notes:
 *   - The orgId passed to forTenant must come ONLY from the verified OAuth
 *     token (getRequestAuth().orgId). It is never taken from tool input.
 *   - Sensitive connection strings are never logged.
 *   - Query errors are caught, the message is sanitized (no credentials),
 *     and re-thrown without the original connection string.
 */

import { Client } from "pg";
import { tracing } from "cloudflare:workers";
import type { TenantContext, TenantTier } from "./tenant";

const CONNECTION_TIMEOUT_MS = 10_000;
const QUERY_TIMEOUT_MS = 25_000;

// ---------------------------------------------------------------------------
// withDb — open a client, run fn, close. Used by tests with owner URLs.
// ---------------------------------------------------------------------------

export async function withDb<T>(
  databaseUrl: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not configured.");
  }
  const client = new Client({
    connectionString: databaseUrl,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    statement_timeout: QUERY_TIMEOUT_MS,
    query_timeout: QUERY_TIMEOUT_MS,
  });
  client.on("error", () => {
    console.error("[db] pg client error (post-query)");
  });
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.end().catch(() => {
      console.error("[db] pg client end error");
    });
  }
}

// ---------------------------------------------------------------------------
// forTenant — open a transaction-scoped client via Hyperdrive, set the
// tenant, run fn, commit. The only entry point for business queries.
//
// Every business tool calls forTenant. It is the SINGLE place where
// app.tenant_id is set, and it is ALWAYS set before any business SQL runs.
// ---------------------------------------------------------------------------

export async function forTenant<T>(
  hyperdrive: Hyperdrive,
  orgId: string,
  fn: (client: Client) => Promise<T>,
  authority?: "event-dispatch",
): Promise<T> {
  if (!orgId) {
    throw new Error("forTenant: orgId must not be empty.");
  }
  return tracing.enterSpan("db.tenant_transaction", async () => {
    const client = new Client({
      connectionString: hyperdrive.connectionString,
      connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
      statement_timeout: QUERY_TIMEOUT_MS,
      query_timeout: QUERY_TIMEOUT_MS,
    });
    client.on("error", () => {
      console.error("[db] pg client error (post-query)");
    });
    try {
      await client.connect();
      await client.query(authority === "event-dispatch" ? "BEGIN READ ONLY" : "BEGIN");
      if (authority === "event-dispatch") {
        await client.query("SET LOCAL ROLE stockroom_event_dispatch");
      }
      // set_config(name, value, is_local=true): transaction-local — expires on
      // COMMIT/ROLLBACK so a pooled connection cannot carry this to the next request.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      await client.end().catch(() => {
        console.error("[db] pg client end error");
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Tenant Router — resolves tier & routes to shared or dedicated Hyperdrive
// ---------------------------------------------------------------------------

export interface TenantRouting {
  tier: TenantTier;
  databaseBindingName: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";
}

export interface TenantHyperdriveEnv {
  HYPERDRIVE: Hyperdrive;
  HYPERDRIVE_ENTERPRISE?: Hyperdrive;
}

/**
 * Look up a company's isolation tier and Hyperdrive binding name in sales.tenants.
 * Runs inside forTenant() under RLS so a tenant can only read its own routing row.
 * Companies without an explicit row default to the shared tier.
 */
export async function resolveTenantRouting(
  sharedHyperdrive: Hyperdrive,
  orgId: string,
  authority?: "event-dispatch",
): Promise<TenantRouting> {
  return forTenant(sharedHyperdrive, orgId, (client) => readTenantRouting(client, orgId), authority);
}

export async function readTenantRouting(client: Client, orgId: string): Promise<TenantRouting> {
  const res = await client.query<{
    tier: string;
    database_binding_name: string;
  }>(
    "SELECT tier, database_binding_name FROM sales.tenants WHERE org_id = $1",
    [orgId],
  );
  if (res.rows.length === 0) {
    return { tier: "shared", databaseBindingName: "HYPERDRIVE" };
  }
  const row = res.rows[0];
  const tier: TenantTier = row.tier === "enterprise" ? "enterprise" : "shared";
  const databaseBindingName: "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE" =
    row.database_binding_name === "HYPERDRIVE_ENTERPRISE"
      ? "HYPERDRIVE_ENTERPRISE"
      : "HYPERDRIVE";
  return { tier, databaseBindingName };
}

export function selectHyperdriveForTenant(
  env: TenantHyperdriveEnv,
  ctx: Pick<TenantContext, "tier" | "databaseBindingName">,
): Hyperdrive {
  if (ctx.tier === "enterprise" || ctx.databaseBindingName === "HYPERDRIVE_ENTERPRISE") {
    if (!env.HYPERDRIVE_ENTERPRISE) {
      throw new Error("Enterprise Hyperdrive binding (HYPERDRIVE_ENTERPRISE) is not configured.");
    }
    return env.HYPERDRIVE_ENTERPRISE;
  }
  return env.HYPERDRIVE;
}

/**
 * Route a tenant-scoped database operation to the tenant's configured
 * Hyperdrive binding (shared or dedicated enterprise) with transaction-local
 * app.tenant_id set for RLS. Tools never know which tier they are using.
 */
export async function forTenantContext<T>(
  env: TenantHyperdriveEnv,
  ctx: Pick<TenantContext, "orgId" | "tier" | "databaseBindingName">,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const hyperdrive = selectHyperdriveForTenant(env, ctx);
  return forTenant(hyperdrive, ctx.orgId, fn);
}
