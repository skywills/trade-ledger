import { z } from "zod";
import { DecimalTextSchema } from "./lifecycles.js";
import { OptionsSchema } from "./options.js";

const amount = DecimalTextSchema.nullable();
const count = z.number().int().nonnegative();
export const PerformanceInsightsSchema = z.object({
  buildId: z.string().nullable(),
  expectancy: amount,
  payoffRatio: amount,
  duration: z.object({
    averageDays: amount,
    undated: count,
    buckets: z.array(
      z.object({
        label: z.string(),
        closed: count,
        eligible: count,
        wins: count,
        losses: count,
        breakeven: count,
        missing: count,
        pnl: amount,
        winRatePct: amount,
      }),
    ),
  }),
  options: OptionsSchema,
  reviews: z.object({
    months: z.array(
      z.object({
        month: z.string(),
        total: count,
        followed: count,
        partial: count,
        missed: count,
        unrated: count,
      }),
    ),
    mistakes: z.array(z.object({ label: z.string(), count })),
  }),
});
export type PerformanceInsights = z.infer<typeof PerformanceInsightsSchema>;
