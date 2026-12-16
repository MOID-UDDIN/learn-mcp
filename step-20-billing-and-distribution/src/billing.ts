/**
 * src/billing.ts — Subscription plans, Stripe test-mode Checkout,
 * signature-verified idempotent webhooks, and central quota enforcement.
 */

import type { Client } from "pg";
import { isAdminRole, verifyUserOrgMembership } from "./auth";
import {
  type ConsumeQuotaResult,
  currentBillingMonth,
  getCompanyBillingStub,
  type MonthlyUsage,
  type QuotaKind,
} from "./company-billing";
import { forTenant, forTenantContext, type TenantHyperdriveEnv, withDb } from "./db";
import type { TenantContext } from "./tenant";

export type PlanId = "free" | "pro" | "team";
export type PaidPlanId = "pro" | "team";
export type SubscriptionStatus = "active" | "trialing" | "past_due" | "canceled";

export interface BillingPlan {
  planId: PlanId;
  displayName: string;
  priceCents: number;
  monthlyToolCalls: number;
  monthlyReports: number;
  monthlyImports: number;
  maxImportRows: number;
}

export interface CompanySubscription {
  orgId: string;
  planId: PlanId;
  status: SubscriptionStatus;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodEnd: string | null;
  lastEventCreatedAt: number;
  plan: BillingPlan;
}

export const DEFAULT_PLANS: Record<PlanId, BillingPlan> = {
  free: {
    planId: "free",
    displayName: "Free",
    priceCents: 0,
    monthlyToolCalls: 100,
    monthlyReports: 2,
    monthlyImports: 2,
    maxImportRows: 50,
  },
  pro: {
    planId: "pro",
    displayName: "Pro",
    priceCents: 2900,
    monthlyToolCalls: 2500,
    monthlyReports: 50,
    monthlyImports: 25,
    maxImportRows: 1000,
  },
  team: {
    planId: "team",
    displayName: "Team",
    priceCents: 9900,
    monthlyToolCalls: 15000,
    monthlyReports: 300,
    monthlyImports: 150,
    maxImportRows: 5000,
  },
};

/**
 * Tools that remain accessible even after a company exhausts its monthly quota
 * so users can always inspect usage and upgrade.
 */
export const BILLING_EXEMPT_TOOLS = new Set([
  "get_my_plan",
  "upgrade_plan",
  "list_my_companies",
]);

export const REPORT_QUOTA_TOOLS = new Set([
  "generate_sales_report",
  "start_sales_report",
]);

export const IMPORT_QUOTA_TOOLS = new Set([
  "bulk_import_orders",
]);

export const CONFIRMATION_GATED_QUOTA_TOOLS = new Set([
  "bulk_import_orders",
  "start_sales_report",
  "generate_sales_report",
]);

export function isChatGptListingMode(env: Pick<Env, "CHATGPT_LISTING_MODE">): boolean {
  return String(env.CHATGPT_LISTING_MODE ?? "").toLowerCase() === "true";
}

export function getStripePriceId(env: Pick<Env, "STRIPE_PRICE_PRO" | "STRIPE_PRICE_TEAM">, planId: PaidPlanId): string {
  return planId === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;
}

export function resolvePlanFromStripePrice(
  env: Pick<Env, "STRIPE_PRICE_PRO" | "STRIPE_PRICE_TEAM">,
  priceId: string | undefined,
): PlanId | null {
  if (!priceId) return null;
  if (priceId === env.STRIPE_PRICE_PRO) return "pro";
  if (priceId === env.STRIPE_PRICE_TEAM) return "team";
  return null;
}

const TEST_STRIPE_KEY_PREFIXES = ["sk_test_", "rk_test_", "rkcs_test_"] as const;

export function assertTestModeStripeKey(secretKey: string | undefined): string {
  if (!secretKey || !TEST_STRIPE_KEY_PREFIXES.some((prefix) => secretKey.startsWith(prefix))) {
    throw new Error("Stripe must be configured with a test-mode secret or restricted key (sk_test_..., rk_test_..., or rkcs_test_...).");
  }
  return secretKey;
}

export async function getCompanySubscription(
  env: TenantHyperdriveEnv,
  ctx: Pick<TenantContext, "orgId" | "userId" | "tier" | "databaseBindingName">,
): Promise<CompanySubscription> {
  return forTenantContext(env, ctx, async (client) => {
    const res = await client.query<{
      plan_id: PlanId;
      status: SubscriptionStatus;
      stripe_customer_id: string | null;
      stripe_subscription_id: string | null;
      current_period_end: Date | string | null;
      last_event_created_at: string | number;
      display_name: string;
      price_cents: number;
      monthly_tool_calls: number;
      monthly_reports: number;
      monthly_imports: number;
      max_import_rows: number;
    }>(
      `SELECT s.plan_id, s.status, s.stripe_customer_id, s.stripe_subscription_id,
              s.current_period_end, s.last_event_created_at,
              p.display_name, p.price_cents, p.monthly_tool_calls,
              p.monthly_reports, p.monthly_imports, p.max_import_rows
       FROM sales.company_subscriptions s
       JOIN sales.billing_plans p ON p.plan_id = s.plan_id
       WHERE s.org_id = $1
       LIMIT 1`,
      [ctx.orgId],
    );

    const row = res.rows[0];
    if (!row) {
      return {
        orgId: ctx.orgId,
        planId: "free",
        status: "active",
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        currentPeriodEnd: null,
        lastEventCreatedAt: 0,
        plan: DEFAULT_PLANS.free,
      };
    }

    const effectivePlanId: PlanId =
      row.status === "active" || row.status === "trialing" ? row.plan_id : "free";
    const plan: BillingPlan =
      effectivePlanId === row.plan_id
        ? {
            planId: row.plan_id,
            displayName: row.display_name,
            priceCents: Number(row.price_cents),
            monthlyToolCalls: Number(row.monthly_tool_calls),
            monthlyReports: Number(row.monthly_reports),
            monthlyImports: Number(row.monthly_imports),
            maxImportRows: Number(row.max_import_rows),
          }
        : DEFAULT_PLANS.free;

    return {
      orgId: ctx.orgId,
      planId: effectivePlanId,
      status: row.status,
      stripeCustomerId: row.stripe_customer_id,
      stripeSubscriptionId: row.stripe_subscription_id,
      currentPeriodEnd: row.current_period_end
        ? new Date(row.current_period_end).toISOString()
        : null,
      lastEventCreatedAt: Number(row.last_event_created_at),
      plan,
    };
  });
}

export async function getPlanAndUsage(
  env: TenantHyperdriveEnv & Pick<Env, "COMPANY_BILLING">,
  ctx: Pick<TenantContext, "orgId" | "userId" | "tier" | "databaseBindingName">,
): Promise<{ subscription: CompanySubscription; usage: MonthlyUsage }> {
  const [subscription, usage] = await Promise.all([
    getCompanySubscription(env, ctx),
    getCompanyBillingStub(env, ctx).getUsage(currentBillingMonth()),
  ]);
  return { subscription, usage };
}

export function formatQuotaExceededResult(
  env: Pick<Env, "BETTER_AUTH_URL" | "CHATGPT_LISTING_MODE">,
  subscription: CompanySubscription,
  quotaResult: ConsumeQuotaResult,
) {
  const { usage, reason } = quotaResult;
  const plan = subscription.plan;
  const limitDetail =
    reason === "report_limit"
      ? `monthly report limit (${usage.reports}/${plan.monthlyReports})`
      : reason === "import_limit"
        ? `monthly bulk-import limit (${usage.imports}/${plan.monthlyImports})`
        : `monthly tool-call limit (${usage.toolCalls}/${plan.monthlyToolCalls})`;

  const chatGptMode = isChatGptListingMode(env);
  const upgradeUrl = `${env.BETTER_AUTH_URL.replace(/\/$/, "")}/billing/upgrade?plan=pro`;
  const guidance = chatGptMode
    ? `Your ${plan.displayName} plan limits reset on ${usage.resetAt}. Manage your plan outside ChatGPT or check \`get_my_plan\`.`
    : `Your ${plan.displayName} plan limits reset on ${usage.resetAt}. Ask an owner or admin to upgrade at ${upgradeUrl} (or run \`upgrade_plan\` / \`get_my_plan\`).`;

  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `Plan limit reached: your company has reached its ${limitDetail} for ${usage.month} on the ${plan.displayName} plan. ${guidance}`,
      },
    ],
  };
}

export async function checkBillingQuota(
  env: Env,
  ctx: TenantContext,
  toolName: string,
  units: number = 1,
): Promise<ReturnType<typeof formatQuotaExceededResult> | null> {
  if (BILLING_EXEMPT_TOOLS.has(toolName)) {
    return null;
  }

  const subscription = await getCompanySubscription(env, ctx);
  const kind: QuotaKind = REPORT_QUOTA_TOOLS.has(toolName)
    ? "report"
    : IMPORT_QUOTA_TOOLS.has(toolName)
      ? "import"
      : "tool_call";

  const kindLimit =
    kind === "report"
      ? subscription.plan.monthlyReports
      : kind === "import"
        ? subscription.plan.monthlyImports
        : undefined;

  const result = await getCompanyBillingStub(env, ctx).checkQuota({
    month: currentBillingMonth(),
    kind,
    toolCallLimit: subscription.plan.monthlyToolCalls,
    kindLimit,
    units,
  });

  if (!result.allowed) {
    return formatQuotaExceededResult(env, subscription, result);
  }
  return null;
}

export async function enforceBillingQuota(
  env: Env,
  ctx: TenantContext,
  toolName: string,
  units: number = 1,
): Promise<ReturnType<typeof formatQuotaExceededResult> | null> {
  if (BILLING_EXEMPT_TOOLS.has(toolName)) {
    return null;
  }

  const subscription = await getCompanySubscription(env, ctx);
  const kind: QuotaKind = REPORT_QUOTA_TOOLS.has(toolName)
    ? "report"
    : IMPORT_QUOTA_TOOLS.has(toolName)
      ? "import"
      : "tool_call";

  const kindLimit =
    kind === "report"
      ? subscription.plan.monthlyReports
      : kind === "import"
        ? subscription.plan.monthlyImports
        : undefined;

  const result = await getCompanyBillingStub(env, ctx).consumeQuota({
    month: currentBillingMonth(),
    kind,
    toolCallLimit: subscription.plan.monthlyToolCalls,
    kindLimit,
    units,
  });

  if (!result.allowed) {
    return formatQuotaExceededResult(env, subscription, result);
  }
  return null;
}

export interface CheckoutSessionResult {
  sessionId: string;
  url: string;
  planId: PaidPlanId;
}

export async function createStripeCheckoutSession(
  env: Env,
  ctx: TenantContext,
  planId: PaidPlanId,
  fetchFn: typeof fetch = fetch,
): Promise<CheckoutSessionResult> {
  // Re-verify live D1 membership and owner/admin role before initiating billing.
  const membership = await verifyUserOrgMembership(env.AUTH_DB, ctx.userId, ctx.orgId);
  if (!membership || !isAdminRole(membership.role) || !isAdminRole(ctx.role)) {
    throw new Error("Only a company owner or admin can upgrade the company plan.");
  }

  const stripeKey = assertTestModeStripeKey(env.STRIPE_SECRET_KEY);
  const priceId = getStripePriceId(env, planId);
  const baseUrl = env.BETTER_AUTH_URL.replace(/\/$/, "");

  const body = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": priceId,
    "line_items[0][quantity]": "1",
    success_url: `${baseUrl}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl}/billing/cancel`,
    client_reference_id: ctx.orgId,
    "metadata[org_id]": ctx.orgId,
    "metadata[plan_id]": planId,
    "subscription_data[metadata][org_id]": ctx.orgId,
    "subscription_data[metadata][plan_id]": planId,
  });

  const response = await fetchFn("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${stripeKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Stripe Checkout session creation failed (${response.status}): ${errText.slice(0, 200)}`);
  }

  const session = (await response.json()) as { id?: string; url?: string };
  if (!session.id || !session.url) {
    throw new Error("Stripe Checkout returned an incomplete session response.");
  }

  // Record the session ID against the verified company in Neon.
  // Webhooks look up the company from this server-recorded table, never from metadata.
  await forTenantContext(env, ctx, async (client) => {
    await client.query(
      `INSERT INTO sales.checkout_sessions (session_id, org_id, plan_id, created_by_user_id, status)
       VALUES ($1, $2, $3, $4, 'pending')
       ON CONFLICT (session_id) DO NOTHING`,
      [session.id, ctx.orgId, planId, ctx.userId],
    );
  });

  return {
    sessionId: session.id,
    url: session.url,
    planId,
  };
}

// ---------------------------------------------------------------------------
// Stripe webhook signature verification & idempotent event handling
// ---------------------------------------------------------------------------

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyStripeSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  toleranceSeconds: number = 300,
): Promise<boolean> {
  if (!signatureHeader || !webhookSecret) return false;

  const parts = signatureHeader.split(",").map((p) => p.trim());
  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq);
    const val = part.slice(eq + 1);
    if (key === "t") timestamp = Number(val);
    if (key === "v1") signatures.push(val);
  }

  if (!timestamp || !Number.isFinite(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) return false;

  const signedPayload = `${timestamp}.${rawBody}`;
  const encoder = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(signedPayload));
  const expectedHex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");

  return signatures.some((sig) => timingSafeHexEqual(sig, expectedHex));
}

export interface StripeWebhookEvent {
  id: string;
  type: string;
  created: number;
  data: {
    object: {
      id?: string;
      customer?: string;
      subscription?: string;
      status?: string;
      current_period_start?: number;
      current_period_end?: number;
      items?: { data?: Array<{ price?: { id?: string } }> };
      metadata?: Record<string, string>;
      client_reference_id?: string;
    };
  };
}

export interface WebhookProcessResult {
  handled: boolean;
  status: "applied" | "duplicate" | "stale_ignored" | "unknown_target" | "unhandled_type";
  orgId?: string;
  planId?: PlanId;
}

async function lookupOrgForWebhook(
  hyperdrive: Hyperdrive,
  event: StripeWebhookEvent,
): Promise<{ orgId: string; sessionPlanId?: PlanId; sessionId?: string } | null> {
  const obj = event.data.object;
  if (event.type === "checkout.session.completed" && obj.id) {
    const row = await withDb(hyperdrive.connectionString, async (client) => {
      const res = await client.query<{ org_id: string; plan_id: PlanId }>(
        "SELECT org_id, plan_id FROM sales.lookup_org_by_checkout_session($1)",
        [obj.id],
      );
      return res.rows[0] ?? null;
    });
    if (!row) return null;
    return { orgId: row.org_id, sessionPlanId: row.plan_id, sessionId: obj.id };
  }

  const subId =
    event.type.startsWith("customer.subscription.") ? obj.id : obj.subscription;
  if (!subId) return null;

  const row = await withDb(hyperdrive.connectionString, async (client) => {
    const res = await client.query<{ org_id: string }>(
      "SELECT org_id FROM sales.lookup_org_by_stripe_subscription($1)",
      [subId],
    );
    return res.rows[0] ?? null;
  });
  return row ? { orgId: row.org_id } : null;
}

export async function processStripeWebhookEvent(
  env: Pick<Env, "HYPERDRIVE" | "STRIPE_PRICE_PRO" | "STRIPE_PRICE_TEAM">,
  event: StripeWebhookEvent,
): Promise<WebhookProcessResult> {
  const supported = new Set([
    "checkout.session.completed",
    "customer.subscription.updated",
    "customer.subscription.deleted",
    "invoice.payment_failed",
  ]);
  if (!supported.has(event.type)) {
    return { handled: false, status: "unhandled_type" };
  }

  // Resolve orgId strictly from server-recorded Neon rows, never from metadata.
  const target = await lookupOrgForWebhook(env.HYPERDRIVE, event);
  if (!target) {
    return { handled: false, status: "unknown_target" };
  }

  const { orgId, sessionPlanId, sessionId } = target;
  const obj = event.data.object;

  return forTenant(env.HYPERDRIVE, orgId, async (client: Client) => {
    // 1. Idempotency check: record event_id once inside the tenant transaction.
    const inserted = await client.query<{ event_id: string }>(
      `INSERT INTO sales.stripe_events (event_id, event_type, stripe_created, org_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [event.id, event.type, event.created, orgId],
    );
    if (inserted.rows.length === 0) {
      return { handled: true, status: "duplicate", orgId };
    }

    // 2. Out-of-order protection: ignore events strictly older than last applied change,
    //    and reconcile same-timestamp events deterministically by lifecycle precedence.
    const existingRes = await client.query<{
      plan_id: PlanId;
      status: SubscriptionStatus;
      stripe_customer_id: string | null;
      stripe_subscription_id: string | null;
      last_event_created_at: string | number;
    }>(
      `SELECT plan_id, status, stripe_customer_id, stripe_subscription_id, last_event_created_at
       FROM sales.company_subscriptions
       WHERE org_id = $1
       LIMIT 1`,
      [orgId],
    );
    const existing = existingRes.rows[0];
    if (existing) {
      const lastCreated = Number(existing.last_event_created_at);
      if (event.created < lastCreated) {
        return { handled: true, status: "stale_ignored", orgId, planId: existing.plan_id };
      }
      if (event.created === lastCreated) {
        const isIncomingCanceled =
          event.type === "customer.subscription.deleted" ||
          (event.type === "customer.subscription.updated" && obj.status === "canceled");
        if (existing.status === "canceled" && !isIncomingCanceled) {
          return { handled: true, status: "stale_ignored", orgId, planId: existing.plan_id };
        }
        if (existing.status === "past_due" && event.type === "checkout.session.completed") {
          return { handled: true, status: "stale_ignored", orgId, planId: existing.plan_id };
        }
        if (event.type === "checkout.session.completed" && existing.stripe_subscription_id) {
          if (sessionId) {
            await client.query(
              `UPDATE sales.checkout_sessions
               SET status = 'completed', completed_at = now()
               WHERE session_id = $1 AND org_id = $2`,
              [sessionId, orgId],
            );
          }
          return { handled: true, status: "stale_ignored", orgId, planId: existing.plan_id };
        }
      }
    }

    // 3. Determine new plan & subscription status.
    let nextPlan: PlanId = existing?.plan_id ?? "free";
    let nextStatus: SubscriptionStatus = existing?.status ?? "active";
    let customerId = obj.customer ?? existing?.stripe_customer_id ?? null;
    let subscriptionId =
      event.type.startsWith("customer.subscription.")
        ? (obj.id ?? existing?.stripe_subscription_id ?? null)
        : (obj.subscription ?? existing?.stripe_subscription_id ?? null);

    if (event.type === "checkout.session.completed") {
      nextPlan = sessionPlanId ?? nextPlan;
      nextStatus = "active";
    } else if (event.type === "customer.subscription.updated") {
      const priceId = obj.items?.data?.[0]?.price?.id;
      const mapped = resolvePlanFromStripePrice(env, priceId);
      if (mapped) nextPlan = mapped;
      if (obj.status === "active" || obj.status === "trialing" || obj.status === "past_due" || obj.status === "canceled") {
        nextStatus = obj.status;
      }
      if (nextStatus === "canceled") nextPlan = "free";
    } else if (event.type === "customer.subscription.deleted") {
      nextPlan = "free";
      nextStatus = "canceled";
    } else if (event.type === "invoice.payment_failed") {
      nextStatus = "past_due";
    }

    const periodStart = obj.current_period_start
      ? new Date(obj.current_period_start * 1000).toISOString()
      : null;
    const periodEnd = obj.current_period_end
      ? new Date(obj.current_period_end * 1000).toISOString()
      : null;

    await client.query(
      `INSERT INTO sales.company_subscriptions (
         org_id, plan_id, status, stripe_customer_id, stripe_subscription_id,
         current_period_start, current_period_end, last_event_created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
       ON CONFLICT (org_id) DO UPDATE SET
         plan_id                = EXCLUDED.plan_id,
         status                 = EXCLUDED.status,
         stripe_customer_id     = COALESCE(EXCLUDED.stripe_customer_id, sales.company_subscriptions.stripe_customer_id),
         stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, sales.company_subscriptions.stripe_subscription_id),
         current_period_start   = COALESCE(EXCLUDED.current_period_start, sales.company_subscriptions.current_period_start),
         current_period_end     = COALESCE(EXCLUDED.current_period_end, sales.company_subscriptions.current_period_end),
         last_event_created_at  = EXCLUDED.last_event_created_at,
         updated_at             = now()`,
      [orgId, nextPlan, nextStatus, customerId, subscriptionId, periodStart, periodEnd, event.created],
    );

    if (sessionId) {
      await client.query(
        `UPDATE sales.checkout_sessions
         SET status = 'completed', completed_at = now()
         WHERE session_id = $1 AND org_id = $2`,
        [sessionId, orgId],
      );
    }

    return { handled: true, status: "applied", orgId, planId: nextPlan };
  });
}
