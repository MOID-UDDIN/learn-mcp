import { z } from "zod";

export const ReportIdSchema = z.object({ run_id: z.uuid() });
export const ReportAckSchema = ReportIdSchema.extend({ message: z.string() });
const ReportTotalSchema = z.object({ key: z.string(), revenue: z.string() });
export const ReportStatusSchema = ReportIdSchema.extend({
  year: z.number().int(),
  through_year: z.number().int().nullable().optional(),
  status: z.enum(["queued", "reading", "summarizing", "awaiting_approval",
    "published", "refused", "expired", "failed", "input_required", "cancelled"]),
  current_step: z.string(),
  reason: z.union([z.string().describe("Explanation when the report status has a reason."), z.null()]),
  report: z.object({
    revenue: z.string(),
    months: z.array(ReportTotalSchema),
    products: z.array(ReportTotalSchema),
    customers: z.array(ReportTotalSchema),
  }).nullable(),
});
