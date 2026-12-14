/**
 * src/user-state.ts — Per-user Durable Object for draft orders and write rate limits.
 *
 * Every instance is named `org:<orgId>:user:<userId>` via tenantObjectName()
 * using verified OAuth/membership IDs, never tool input.
 */

import { DurableObject } from "cloudflare:workers";
import { type TenantContext, tenantObjectName } from "./tenant";

export const WRITE_LIMIT_MAX = 20;
export const WRITE_LIMIT_WINDOW_MS = 60_000;
export const STALE_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export interface DraftLineItem {
  product_id: string;
  quantity: number;
}

export interface DraftOrder {
  draftId: string;
  orderId: string;
  customerId: string;
  orderDate: string;
  items: DraftLineItem[];
  createdAt: string;
  updatedAt: string;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetAt: string;
}

export interface AddToDraftInput {
  customer_id?: string;
  order_date?: string;
  items: DraftLineItem[];
}

const DRAFT_KEY = "draft";
const TIMESTAMPS_KEY = "write_timestamps";

/**
 * Resolve the UserState Durable Object stub for the verified caller.
 * Uses `org:<orgId>:user:<userId>` from TenantContext, never from tool input.
 */
export function getUserStateStub(
  env: Pick<Env, "USER_STATE">,
  ctx: Pick<TenantContext, "orgId" | "userId">,
): DurableObjectStub<UserState> {
  const name = tenantObjectName(ctx, "user");
  const id = env.USER_STATE.idFromName(name);
  return env.USER_STATE.get(id);
}

/**
 * Build a clear, recoverable MCP error result when the write rate limit is exceeded.
 */
export function rateLimitErrorResult(quota: RateLimitResult) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text:
          `Rate limit exceeded: you have used all ${quota.limit} write-tool calls allowed per minute. ` +
          `Try again in ${quota.retryAfterSeconds} second(s) (at ${quota.resetAt}). ` +
          `Retrying sooner will not succeed.`,
      },
    ],
  };
}

export class UserState extends DurableObject<Env> {
  async consumeConfirmation(nonce: string, expiresAt: number): Promise<boolean> {
    return this.ctx.storage.transaction(async (transaction) => {
      const now = Date.now();
      const key = "consumed_confirmations";
      const history = (await transaction.get<[string, number][]>(key)) ?? [];
      const active = history.filter(([, expires]) => expires > now);
      if (expiresAt <= now || active.some(([used]) => used === nonce)) return false;
      active.push([nonce, expiresAt]);
      await transaction.put(key, active);
      return true;
    });
  }

  async consumeRequestQuota(): Promise<boolean> {
    const minute = Math.floor(Date.now() / 60_000);
    return this.ctx.storage.transaction(async (transaction) => {
      const quota = await transaction.get<{ minute: number; count: number }>("request_quota");
      const count = quota?.minute === minute ? quota.count : 0;
      if (count >= 120) return false;
      await transaction.put("request_quota", { minute, count: count + 1 });
      return true;
    });
  }

  /**
   * Check and consume 1 write-tool quota slot in a 60-second sliding window.
   * Uses DO storage inside the single-threaded object so concurrent calls
   * cannot read a stale count.
   */
  async consumeWriteQuota(nowMs: number = Date.now()): Promise<RateLimitResult> {
    const cutoff = nowMs - WRITE_LIMIT_WINDOW_MS;
    const stored = (await this.ctx.storage.get<number[]>(TIMESTAMPS_KEY)) ?? [];
    const active = stored.filter((ts) => ts > cutoff);

    if (active.length >= WRITE_LIMIT_MAX) {
      const oldest = active[0]!;
      const resetMs = oldest + WRITE_LIMIT_WINDOW_MS;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetMs - nowMs) / 1000));
      // Persist pruned list if stale entries were removed
      if (active.length !== stored.length) {
        await this.ctx.storage.put(TIMESTAMPS_KEY, active);
      }
      return {
        allowed: false,
        limit: WRITE_LIMIT_MAX,
        remaining: 0,
        retryAfterSeconds,
        resetAt: new Date(resetMs).toISOString(),
      };
    }

    active.push(nowMs);
    await this.ctx.storage.put(TIMESTAMPS_KEY, active);

    const oldest = active[0]!;
    return {
      allowed: true,
      limit: WRITE_LIMIT_MAX,
      remaining: WRITE_LIMIT_MAX - active.length,
      retryAfterSeconds: 0,
      resetAt: new Date(oldest + WRITE_LIMIT_WINDOW_MS).toISOString(),
    };
  }

  /**
   * Read the current draft order, or null if none exists.
   */
  async getDraft(): Promise<DraftOrder | null> {
    return (await this.ctx.storage.get<DraftOrder>(DRAFT_KEY)) ?? null;
  }

  /**
   * Add or merge line items into the user's draft order and schedule a 24h cleanup alarm.
   */
  async addToDraft(input: AddToDraftInput, nowMs: number = Date.now()): Promise<DraftOrder> {
    const existing = await this.ctx.storage.get<DraftOrder>(DRAFT_KEY);

    const customerId = input.customer_id ?? existing?.customerId;
    if (!customerId) {
      throw new Error("customer_id is required when starting a new draft order.");
    }

    const orderDate =
      input.order_date ??
      existing?.orderDate ??
      new Date(nowMs).toISOString().slice(0, 10);

    const itemMap = new Map<string, number>();
    if (existing) {
      for (const item of existing.items) {
        itemMap.set(item.product_id, (itemMap.get(item.product_id) ?? 0) + item.quantity);
      }
    }
    for (const item of input.items) {
      itemMap.set(item.product_id, (itemMap.get(item.product_id) ?? 0) + item.quantity);
    }

    const items: DraftLineItem[] = Array.from(itemMap.entries()).map(
      ([product_id, quantity]) => ({ product_id, quantity }),
    );

    const nowIso = new Date(nowMs).toISOString();
    const draftId = existing?.draftId ?? crypto.randomUUID();
    const orderId =
      existing?.orderId ??
      `ORD-DRAFT-${draftId.replace(/-/g, "").slice(0, 12).toUpperCase()}`;

    const updated: DraftOrder = {
      draftId,
      orderId,
      customerId,
      orderDate,
      items,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };

    await this.ctx.storage.put(DRAFT_KEY, updated);
    await this.ctx.storage.setAlarm(nowMs + STALE_DRAFT_TTL_MS);

    return updated;
  }

  /**
   * Clear the user's draft order (optionally only if draftId matches) and cancel the alarm.
   */
  async clearDraft(expectedDraftId?: string, expectedUpdatedAt?: string): Promise<{ cleared: boolean; draftId: string | null }> {
    const existing = await this.ctx.storage.get<DraftOrder>(DRAFT_KEY);
    if (!existing) {
      return { cleared: false, draftId: null };
    }
    if ((expectedDraftId && existing.draftId !== expectedDraftId) ||
        (expectedUpdatedAt && existing.updatedAt !== expectedUpdatedAt)) {
      return { cleared: false, draftId: existing.draftId };
    }
    await this.ctx.storage.delete(DRAFT_KEY);
    await this.ctx.storage.deleteAlarm();
    return { cleared: true, draftId: existing.draftId };
  }

  /**
   * Alarm handler: clears a draft order left untouched for 24 hours.
   */
  async alarm(): Promise<void> {
    await this.ctx.storage.delete(DRAFT_KEY);
  }
}
