import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  getUserStateStub,
  STALE_DRAFT_TTL_MS,
  WRITE_LIMIT_MAX,
} from "../src/user-state";
import { tenantObjectName } from "../src/tenant";

describe("UserState Durable Object", () => {
  it("builds tenant-scoped object names from verified IDs", () => {
    expect(tenantObjectName({ orgId: "org_1", userId: "usr_1" }, "user")).toBe(
      "org:org_1:user:usr_1",
    );
    expect(() => tenantObjectName({ orgId: "", userId: "usr_1" }, "user")).toThrow();
  });

  it("accumulates multi-turn PO draft items, expires stale drafts after 24h, and consumes cleanly", async () => {
    const ctx = { orgId: "org_do_test", userId: `usr_draft_${crypto.randomUUID()}` };
    const stub = getUserStateStub(env, ctx);
    const t0 = 1_700_000_000_000;

    const first = await stub.addToPoDraft(
      {
        supplier_id: "sup_pacific_fasteners",
        notes: "Urgent restock",
        items: [{ product_id: "prod_steel_bolt_m8", quantity: 5 }],
      },
      t0,
    );
    expect(first.draft.supplierId).toBe("sup_pacific_fasteners");
    expect(first.draft.items).toEqual([{ product_id: "prod_steel_bolt_m8", quantity: 5 }]);

    const second = await stub.addToPoDraft(
      {
        items: [
          { product_id: "prod_steel_bolt_m8", quantity: 3 },
          { product_id: "prod_shelf_bracket_12", quantity: 4 },
        ],
      },
      t0 + 10_000,
    );
    expect(second.draft.items).toEqual([
      { product_id: "prod_steel_bolt_m8", quantity: 8 },
      { product_id: "prod_shelf_bracket_12", quantity: 4 },
    ]);

    const current = await stub.getPoDraft(t0 + 20_000);
    expect(current.draft?.items.length).toBe(2);
    expect(current.expired).toBe(false);

    // Expire after 24h + 1ms
    const expiredCheck = await stub.getPoDraft(t0 + 10_000 + STALE_DRAFT_TTL_MS + 1);
    expect(expiredCheck.draft).toBeNull();
    expect(expiredCheck.expired).toBe(true);
  });

  it("enforces per-user write rate limit of 20 calls per minute and isolates across users", async () => {
    const user1 = { orgId: "org_do_rate", userId: `usr_rate1_${crypto.randomUUID()}` };
    const user2 = { orgId: "org_do_rate", userId: `usr_rate2_${crypto.randomUUID()}` };
    const stub1 = getUserStateStub(env, user1);
    const stub2 = getUserStateStub(env, user2);
    const now = 1_700_000_100_000;

    for (let i = 0; i < WRITE_LIMIT_MAX; i++) {
      const res = await stub1.checkAndConsumeWriteLimit(now + i);
      expect(res.allowed).toBe(true);
    }

    const blocked = await stub1.checkAndConsumeWriteLimit(now + 1000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // User 2 in the same org still has full quota
    const user2Res = await stub2.checkAndConsumeWriteLimit(now + 1000);
    expect(user2Res.allowed).toBe(true);
  });
});
