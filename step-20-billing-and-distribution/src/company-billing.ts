/**
 * src/company-billing.ts — Per-company Durable Object for atomic monthly usage metering.
 *
 * Every instance is named `org:<orgId>` via tenantObjectName(ctx, "org") using
 * verified OAuth/membership IDs, never tool input. Single-threaded DO transactions
 * guarantee concurrent requests cannot exceed the company's monthly limit.
 */

import { DurableObject } from "cloudflare:workers";
import { type TenantContext, tenantObjectName } from "./tenant";

export type QuotaKind = "tool_call" | "report" | "import";

export interface MonthlyUsage {
  month: string;
  toolCalls: number;
  reports: number;
  imports: number;
  resetAt: string;
  updatedAt: string;
}

export interface ConsumeQuotaInput {
  month?: string;
  kind: QuotaKind;
  toolCallLimit: number;
  kindLimit?: number;
  units?: number;
}

export interface ConsumeQuotaResult {
  allowed: boolean;
  reason?: "tool_call_limit" | "report_limit" | "import_limit";
  usage: MonthlyUsage;
}

export function currentBillingMonth(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

export function nextMonthResetIso(month: string): string {
  const [yStr, mStr] = month.split("-");
  const year = Number(yStr);
  const m = Number(mStr);
  const next = m === 12 ? new Date(Date.UTC(year + 1, 0, 1, 0, 0, 0)) : new Date(Date.UTC(year, m, 1, 0, 0, 0));
  return next.toISOString();
}

export function getCompanyBillingStub(
  env: Pick<Env, "COMPANY_BILLING">,
  ctx: Pick<TenantContext, "orgId">,
): DurableObjectStub<CompanyBilling> {
  const name = tenantObjectName({ orgId: ctx.orgId, userId: "" }, "org");
  const id = env.COMPANY_BILLING.idFromName(name);
  return env.COMPANY_BILLING.get(id);
}

export class CompanyBilling extends DurableObject<Env> {
  private storageKey(month: string): string {
    return `usage:${month}`;
  }

  private emptyUsage(month: string): MonthlyUsage {
    return {
      month,
      toolCalls: 0,
      reports: 0,
      imports: 0,
      resetAt: nextMonthResetIso(month),
      updatedAt: new Date().toISOString(),
    };
  }

  async getUsage(month: string = currentBillingMonth()): Promise<MonthlyUsage> {
    const stored = await this.ctx.storage.get<MonthlyUsage>(this.storageKey(month));
    return stored ?? this.emptyUsage(month);
  }

  async checkQuota(input: ConsumeQuotaInput): Promise<ConsumeQuotaResult> {
    const month = input.month ?? currentBillingMonth();
    const units = Math.max(1, Math.floor(input.units ?? 1));
    const current = (await this.ctx.storage.get<MonthlyUsage>(this.storageKey(month))) ?? this.emptyUsage(month);

    if (current.toolCalls + units > input.toolCallLimit) {
      return { allowed: false, reason: "tool_call_limit", usage: current };
    }
    if (input.kind === "report" && input.kindLimit !== undefined && current.reports + 1 > input.kindLimit) {
      return { allowed: false, reason: "report_limit", usage: current };
    }
    if (input.kind === "import" && input.kindLimit !== undefined && current.imports + 1 > input.kindLimit) {
      return { allowed: false, reason: "import_limit", usage: current };
    }

    return { allowed: true, usage: current };
  }

  async consumeQuota(input: ConsumeQuotaInput): Promise<ConsumeQuotaResult> {
    const month = input.month ?? currentBillingMonth();
    const units = Math.max(1, Math.floor(input.units ?? 1));
    const key = this.storageKey(month);

    return this.ctx.storage.transaction(async (tx) => {
      const current = (await tx.get<MonthlyUsage>(key)) ?? this.emptyUsage(month);

      if (current.toolCalls + units > input.toolCallLimit) {
        return { allowed: false, reason: "tool_call_limit", usage: current };
      }
      if (input.kind === "report" && input.kindLimit !== undefined && current.reports + 1 > input.kindLimit) {
        return { allowed: false, reason: "report_limit", usage: current };
      }
      if (input.kind === "import" && input.kindLimit !== undefined && current.imports + 1 > input.kindLimit) {
        return { allowed: false, reason: "import_limit", usage: current };
      }

      const updated: MonthlyUsage = {
        month,
        toolCalls: current.toolCalls + units,
        reports: current.reports + (input.kind === "report" ? 1 : 0),
        imports: current.imports + (input.kind === "import" ? 1 : 0),
        resetAt: current.resetAt,
        updatedAt: new Date().toISOString(),
      };
      await tx.put(key, updated);
      return { allowed: true, usage: updated };
    });
  }
}
