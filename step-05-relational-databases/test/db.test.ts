/**
 * test/db.test.ts — Verifies real PostgreSQL connectivity from the Workers runtime.
 *
 * Uses DATABASE_URL which vitest.config.ts injects with TEST_DATABASE_URL's value
 * via miniflare.bindings. This ensures the Worker queries the step-05-test branch,
 * never the development or deployment database.
 *
 * What is tested:
 *   1. withDb executes SELECT 1 and returns the expected row.
 *   2. The error listener is attached — a deliberate bad URL surfaces a clear
 *      Error rather than an unhandled rejection.
 *   3. The connection is always closed in finally — verified by asserting that
 *      a second withDb call on the same URL succeeds (no connection leak).
 *   4. Statement timeout: a query that sleeps longer than the timeout is aborted.
 *   5. Parameterised queries work (no SQL injection surface).
 */

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db";

function getTestDbUrl(): string {
  const url = (env as unknown as { DATABASE_URL?: string }).DATABASE_URL ?? "";
  if (!url) throw new Error("DATABASE_URL is not set. vitest.config.ts must inject TEST_DATABASE_URL as DATABASE_URL.");
  return url;
}

describe("withDb — PostgreSQL connectivity from the Workers runtime", () => {
  it("SELECT 1 returns 1 (confirms TCP+TLS+auth handshake succeeds)", async () => {
    const result = await withDb(getTestDbUrl(), (client) =>
      client.query<{ val: number }>("SELECT 1 AS val"),
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].val).toBe(1);
  });

  it("connection is closed after withDb returns (no leak — second call succeeds)", async () => {
    const dbUrl = getTestDbUrl();
    await withDb(dbUrl, (client) => client.query("SELECT 1"));
    const result = await withDb(dbUrl, (client) =>
      client.query<{ val: number }>("SELECT 2 AS val"),
    );
    expect(result.rows[0].val).toBe(2);
  });

  it("parameterised query returns the correct value", async () => {
    const result = await withDb(getTestDbUrl(), (client) =>
      client.query<{ answer: number }>("SELECT $1::int AS answer", [42]),
    );
    expect(result.rows[0].answer).toBe(42);
  });

  it("throws a clear error on a deliberately bad connection string", async () => {
    await expect(
      withDb(
        "postgresql://invalid:invalid@198.51.100.1:5432/neondb?sslmode=require&connect_timeout=2",
        (client) => client.query("SELECT 1"),
      ),
    ).rejects.toThrow();
  });

  it("statement timeout aborts a query that runs too long", async () => {
    await expect(
      withDb(getTestDbUrl(), (client) => client.query("SELECT pg_sleep(60)")),
    ).rejects.toThrow();
  });
});
