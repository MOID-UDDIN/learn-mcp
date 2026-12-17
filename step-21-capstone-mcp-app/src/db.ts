/**
 * src/db.ts — PostgreSQL connection helper for Cloudflare Workers (Hyperdrive + RLS).
 *
 * Every business tool calls forTenantContext() / forTenant(), which opens a
 * transaction, sets app.tenant_id = orgId as a TRANSACTION-LOCAL PostgreSQL
 * setting, runs the caller's queries, and commits.
 */

import { Client } from "pg";
import { tracing } from "cloudflare:workers";
import type { TenantContext } from "./tenant";

const CONNECTION_TIMEOUT_MS = 10_000;
const QUERY_TIMEOUT_MS = 25_000;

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

export async function forTenant<T>(
  hyperdrive: Hyperdrive,
  orgId: string,
  fn: (client: Client) => Promise<T>,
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
      await client.query("BEGIN");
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

export interface TenantHyperdriveEnv {
  HYPERDRIVE: Hyperdrive;
}

export async function forTenantContext<T>(
  env: TenantHyperdriveEnv,
  ctx: Pick<TenantContext, "orgId">,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  return forTenant(env.HYPERDRIVE, ctx.orgId, fn);
}
