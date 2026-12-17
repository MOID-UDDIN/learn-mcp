/**
 * src/user-state.ts — Per-user Durable Object for multi-turn purchase-order
 * drafts and per-user write rate limits.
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

export interface DraftPurchaseOrder {
  draftId: string;
  supplierId: string;
  notes: string;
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

export interface AddToPoDraftInput {
  supplier_id?: string;
  notes?: string;
  items: DraftLineItem[];
}

const DRAFT_KEY = "po_draft";
const TIMESTAMPS_KEY = "write_timestamps";

export function getUserStateStub(
  env: Pick<Env, "USER_STATE">,
  ctx: Pick<TenantContext, "orgId" | "userId">,
): DurableObjectStub<UserState> {
  const name = tenantObjectName(ctx, "user");
  const id = env.USER_STATE.idFromName(name);
  return env.USER_STATE.get(id);
}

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

  async checkAndConsumeWriteLimit(nowMs: number = Date.now()): Promise<RateLimitResult> {
    return this.ctx.storage.transaction(async (transaction) => {
      const cutoff = nowMs - WRITE_LIMIT_WINDOW_MS;
      const existing = (await transaction.get<number[]>(TIMESTAMPS_KEY)) ?? [];
      const recent = existing.filter((ts) => ts > cutoff);

      if (recent.length >= WRITE_LIMIT_MAX) {
        const oldest = recent[0];
        const resetAtMs = oldest + WRITE_LIMIT_WINDOW_MS;
        const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
        await transaction.put(TIMESTAMPS_KEY, recent);
        return {
          allowed: false,
          limit: WRITE_LIMIT_MAX,
          remaining: 0,
          retryAfterSeconds,
          resetAt: new Date(resetAtMs).toISOString(),
        };
      }

      const updated = [...recent, nowMs];
      await transaction.put(TIMESTAMPS_KEY, updated);
      const resetAtMs = updated[0] + WRITE_LIMIT_WINDOW_MS;
      return {
        allowed: true,
        limit: WRITE_LIMIT_MAX,
        remaining: Math.max(0, WRITE_LIMIT_MAX - updated.length),
        retryAfterSeconds: 0,
        resetAt: new Date(resetAtMs).toISOString(),
      };
    });
  }

  async addToPoDraft(
    input: AddToPoDraftInput,
    nowMs: number = Date.now(),
  ): Promise<{ draft: DraftPurchaseOrder; expiredPrevious: boolean }> {
    return this.ctx.storage.transaction(async (transaction) => {
      const existing = await transaction.get<DraftPurchaseOrder>(DRAFT_KEY);
      let expiredPrevious = false;
      let base: DraftPurchaseOrder | null = null;

      if (existing) {
        const updatedMs = Date.parse(existing.updatedAt);
        if (Number.isFinite(updatedMs) && nowMs - updatedMs > STALE_DRAFT_TTL_MS) {
          expiredPrevious = true;
        } else {
          base = existing;
        }
      }

      const nowIso = new Date(nowMs).toISOString();
      const supplierId = input.supplier_id ?? base?.supplierId ?? "";
      if (!supplierId) {
        throw new Error(
          "No supplier_id on the active PO draft yet. Pass supplier_id when starting a draft.",
        );
      }

      const merged = new Map<string, number>();
      for (const item of base?.items ?? []) {
        merged.set(item.product_id, (merged.get(item.product_id) ?? 0) + item.quantity);
      }
      for (const item of input.items) {
        merged.set(item.product_id, (merged.get(item.product_id) ?? 0) + item.quantity);
      }

      const draft: DraftPurchaseOrder = {
        draftId: base?.draftId ?? `draft_${crypto.randomUUID().slice(0, 8)}`,
        supplierId,
        notes: input.notes ?? base?.notes ?? "",
        items: Array.from(merged.entries()).map(([product_id, quantity]) => ({
          product_id,
          quantity,
        })),
        createdAt: base?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };

      await transaction.put(DRAFT_KEY, draft);
      return { draft, expiredPrevious };
    });
  }

  async getPoDraft(nowMs: number = Date.now()): Promise<{
    draft: DraftPurchaseOrder | null;
    expired: boolean;
  }> {
    return this.ctx.storage.transaction(async (transaction) => {
      const existing = await transaction.get<DraftPurchaseOrder>(DRAFT_KEY);
      if (!existing) return { draft: null, expired: false };

      const updatedMs = Date.parse(existing.updatedAt);
      if (Number.isFinite(updatedMs) && nowMs - updatedMs > STALE_DRAFT_TTL_MS) {
        await transaction.delete(DRAFT_KEY);
        return { draft: null, expired: true };
      }
      return { draft: existing, expired: false };
    });
  }

  async clearPoDraft(): Promise<boolean> {
    return this.ctx.storage.transaction(async (transaction) => {
      const existing = await transaction.get<DraftPurchaseOrder>(DRAFT_KEY);
      if (!existing) return false;
      await transaction.delete(DRAFT_KEY);
      return true;
    });
  }

  async consumePoDraft(nowMs: number = Date.now()): Promise<{
    draft: DraftPurchaseOrder | null;
    expired: boolean;
  }> {
    return this.ctx.storage.transaction(async (transaction) => {
      const existing = await transaction.get<DraftPurchaseOrder>(DRAFT_KEY);
      if (!existing) return { draft: null, expired: false };

      await transaction.delete(DRAFT_KEY);
      const updatedMs = Date.parse(existing.updatedAt);
      if (Number.isFinite(updatedMs) && nowMs - updatedMs > STALE_DRAFT_TTL_MS) {
        return { draft: null, expired: true };
      }
      return { draft: existing, expired: false };
    });
  }
}
