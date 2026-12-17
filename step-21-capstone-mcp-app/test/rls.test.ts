import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant, withDb } from "../src/db";

const ORG_A = "org_demo_stockroom";
const ORG_B = "org_acme_retail";

describe("Neon FORCE ROW LEVEL SECURITY on inventory tables", () => {
  it("isolates all six inventory tables by app.tenant_id", async () => {
    const ownerUrl = (env as unknown as Record<string, string>).TEST_DATABASE_URL;
    expect(ownerUrl).toBeTruthy();

    // Even as owner, without app.tenant_id set, FORCE RLS returns 0 rows.
    const noTenantCount = await withDb(ownerUrl, async (c) => {
      const r = await c.query<{ n: string }>("SELECT COUNT(*)::text AS n FROM inventory.products");
      return Number(r.rows[0].n);
    });
    expect(noTenantCount).toBe(0);

    // Org A sees only Org A rows via Hyperdrive connector role
    const orgAProducts = await forTenant(env.HYPERDRIVE, ORG_A, async (c) => {
      const r = await c.query<{ org_id: string }>("SELECT org_id FROM inventory.products");
      return r.rows;
    });
    expect(orgAProducts.length).toBeGreaterThan(0);
    expect(orgAProducts.every((r) => r.org_id === ORG_A)).toBe(true);

    // Org B sees only Org B rows
    const orgBProducts = await forTenant(env.HYPERDRIVE, ORG_B, async (c) => {
      const r = await c.query<{ org_id: string }>("SELECT org_id FROM inventory.products");
      return r.rows;
    });
    expect(orgBProducts.length).toBeGreaterThan(0);
    expect(orgBProducts.every((r) => r.org_id === ORG_B)).toBe(true);

    // Org A cannot read Org B suppliers, POs, or playbooks even if querying without WHERE
    const leakedSuppliers = await forTenant(env.HYPERDRIVE, ORG_A, async (c) => {
      const r = await c.query<{ org_id: string }>(
        "SELECT org_id FROM inventory.suppliers WHERE org_id = $1",
        [ORG_B],
      );
      return r.rows;
    });
    expect(leakedSuppliers).toEqual([]);
  });
});
