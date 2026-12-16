import { describe, expect, it } from "vitest";
import {
  assertTestModeStripeKey,
  BILLING_EXEMPT_TOOLS,
  DEFAULT_PLANS,
  formatQuotaExceededResult,
  isChatGptListingMode,
  resolvePlanFromStripePrice,
  verifyStripeSignature,
} from "../../src/billing";

async function signStripePayload(rawBody: string, secret: string, timestamp: number): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${rawBody}`));
  const hex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${timestamp},v1=${hex}`;
}

describe("Step 20 billing unit checks", () => {
  it("verifies valid Stripe webhook signatures and rejects tampered or stale payloads", async () => {
    const secret = "whsec_test_unit_secret_1234567890";
    const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
    const now = 1_765_800_000;
    const sig = await signStripePayload(body, secret, now);

    expect(await verifyStripeSignature(body, sig, secret, now)).toBe(true);
    expect(await verifyStripeSignature(body + " ", sig, secret, now)).toBe(false);
    expect(await verifyStripeSignature(body, sig, secret, now + 600)).toBe(false);
    expect(await verifyStripeSignature(body, null, secret, now)).toBe(false);
  });

  it("keeps plan-status and recovery tools exempt from quota blocking", () => {
    expect(BILLING_EXEMPT_TOOLS.has("get_my_plan")).toBe(true);
    expect(BILLING_EXEMPT_TOOLS.has("upgrade_plan")).toBe(true);
    expect(BILLING_EXEMPT_TOOLS.has("list_my_companies")).toBe(true);
    expect(BILLING_EXEMPT_TOOLS.has("list_orders")).toBe(false);
  });

  it("omits upgrade links when CHATGPT_LISTING_MODE is enabled (OpenAI 5.1)", () => {
    const sub = {
      orgId: "org_1",
      planId: "free" as const,
      status: "active" as const,
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      currentPeriodEnd: null,
      lastEventCreatedAt: 0,
      plan: DEFAULT_PLANS.free,
    };
    const quota = {
      allowed: false,
      reason: "tool_call_limit" as const,
      usage: {
        month: "2026-12",
        toolCalls: 100,
        reports: 0,
        imports: 0,
        resetAt: "2027-01-01T00:00:00.000Z",
        updatedAt: "2026-12-15T00:00:00.000Z",
      },
    };

    const standardMsg = formatQuotaExceededResult(
      { BETTER_AUTH_URL: "http://localhost:8787" as const, CHATGPT_LISTING_MODE: "false" },
      sub,
      quota,
    );
    expect(standardMsg.isError).toBe(true);
    expect(standardMsg.content[0].text).toContain("/billing/upgrade");

    const chatGptEnv = {
      BETTER_AUTH_URL: "http://localhost:8787" as const,
      CHATGPT_LISTING_MODE: "true",
    };
    expect(isChatGptListingMode(chatGptEnv)).toBe(true);
    const chatGptMsg = formatQuotaExceededResult(chatGptEnv, sub, quota);
    expect(chatGptMsg.isError).toBe(true);
    expect(chatGptMsg.content[0].text).not.toContain("/billing/upgrade");
    expect(chatGptMsg.content[0].text).not.toContain("upgrade_plan");
  });

  it("maps configured Stripe price IDs to Pro and Team plans only", () => {
    const env = { STRIPE_PRICE_PRO: "price_pro_123", STRIPE_PRICE_TEAM: "price_team_456" };
    expect(resolvePlanFromStripePrice(env, "price_pro_123")).toBe("pro");
    expect(resolvePlanFromStripePrice(env, "price_team_456")).toBe("team");
    expect(resolvePlanFromStripePrice(env, "price_unknown")).toBeNull();
  });

  it("allows test-mode secret and restricted sandbox keys while rejecting live keys", () => {
    expect(assertTestModeStripeKey("sk_test_abc")).toBe("sk_test_abc");
    expect(assertTestModeStripeKey("rk_test_abc")).toBe("rk_test_abc");
    expect(assertTestModeStripeKey("rkcs_test_abc")).toBe("rkcs_test_abc");
    expect(() => assertTestModeStripeKey("sk_live_abc")).toThrow();
    expect(() => assertTestModeStripeKey("rk_live_abc")).toThrow();
    expect(() => assertTestModeStripeKey(undefined)).toThrow();
  });
});
