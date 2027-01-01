import { z } from "zod";
import { DecimalTextSchema } from "./lifecycles.js";

const count = z.number().int().nonnegative();
const totals = z.object({
  closed: count,
  broker: DecimalTextSchema.nullable(),
  missing: count,
  reconstructed: DecimalTextSchema.nullable(),
  missingReconstructed: count,
});
const summary = totals.extend({
  strategies: count,
  singles: count,
  verticals: count,
  unresolved: count,
  open: count,
});
export const SpreadImpactSchema = z.array(
  z.object({
    account: z.string(),
    currency: z.string(),
    before: summary,
    after: summary,
    months: z.array(
      z.object({ month: z.string(), before: totals, after: totals }),
    ),
  }),
);
export type SpreadImpact = z.infer<typeof SpreadImpactSchema>;
