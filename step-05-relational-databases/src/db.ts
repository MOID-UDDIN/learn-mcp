/**
 * src/db.ts — PostgreSQL connection helper for Cloudflare Workers (node-postgres / pg).
 *
 * Why one Client per request?
 * Workers are stateless: each invocation is isolated and short-lived. pg's Pool
 * relies on long-lived idle connections that survive between Node.js requests,
 * which doesn't map to the Workers model. A fresh Client per request gives us:
 *   - No connection leaks across unrelated tenants or requests.
 *   - Predictable lifetime: connect → query → end, all inside one request.
 *   - No pool misconfiguration risk (max connections, timeouts, auth).
 *
 * Cloudflare Workers compatibility notes:
 *   - Node.js compatibility is on by default from compatibility_date 2026-08-04.
 *   - pg uses Node's net/tls modules, which Workers exposes via nodejs_compat.
 *   - TLS certificate verification is preserved (rejectUnauthorized defaults to true).
 *   - channel_binding=require in the connection string is a Neon URL convention;
 *     pg ignores that parameter and negotiates SCRAM-SHA-256 normally.
 *
 * Usage:
 *   const result = await withDb(env.DATABASE_URL, async (client) => {
 *     return client.query<{ now: string }>('SELECT now()');
 *   });
 */

import { Client } from "pg";

/** How long (ms) to wait for the TCP+TLS+Postgres handshake to complete. */
const CONNECTION_TIMEOUT_MS = 10_000;

/** Hard ceiling on how long any single query may run before being aborted. */
const QUERY_TIMEOUT_MS = 25_000;

/**
 * Open a pg Client, run `fn`, then close the client.
 *
 * The client is always closed in the `finally` block so the TCP socket is
 * released even if `fn` throws. An `error` listener is attached before
 * `connect()` is called so a socket-level error after the query completes
 * (e.g. the server closing the connection) is logged instead of becoming
 * an unhandled rejection that crashes the Worker.
 */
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
    // statement_timeout is a PostgreSQL GUC sent in the startup message.
    // It limits how long the server will run any single statement before
    // raising an error — works even if the client crashes mid-query.
    // Value is in milliseconds as a string per pg's connection-parameters logic.
    statement_timeout: QUERY_TIMEOUT_MS,
    // query_timeout is a client-side timer in pg itself (independent of the
    // server). It fires if the client does not receive a response within the
    // given number of milliseconds. Belt-and-suspenders alongside statement_timeout.
    query_timeout: QUERY_TIMEOUT_MS,
  });

  // Attach the error listener BEFORE connect() so any socket-level error
  // emitted asynchronously after the query resolves is caught here and logged
  // rather than becoming an unhandled EventEmitter error that terminates the
  // Worker process (or in Workers, surfaces as an unhandled rejection).
  client.on("error", (err: Error) => {
    console.error("[db] pg client error (post-query socket event):", err.message);
  });

  try {
    await client.connect();
    return await fn(client);
  } finally {
    // end() sends the Postgres Terminate message and closes the TCP socket.
    // We call it in finally so the connection is always returned even on error.
    await client.end().catch((err: Error) => {
      console.error("[db] pg client end error:", err.message);
    });
  }
}
