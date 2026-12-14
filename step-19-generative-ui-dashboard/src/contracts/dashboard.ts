import { z } from "zod";

const widget = z.enum(["kpi", "chart", "table"]);
const breakdown = z.enum(["month", "product", "customer"]);
const date = z.iso.date().describe("Inclusive calendar date (YYYY-MM-DD).");
const panels = z.array(widget).min(1).max(3);
export const DashboardInput = z.strictObject({
  date_from: date,
  date_to: date,
  breakdown: breakdown.default("month"),
  panels: panels.describe("Choose KPI, chart, table, or a combination in display order."),
});

export const DashboardOutput = z.strictObject({
  date_from: date,
  date_to: date,
  breakdown,
  panels,
  currency: z.string(),
  revenue: z.string(),
  order_count: z.number().int().nonnegative(),
  rows: z.array(z.strictObject({ label: z.string(), revenue: z.string() })).max(24),
});

export function validDashboardRange(from: string, to: string): boolean {
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  return days >= 0 && days <= 365;
}
