import { z } from "zod";
import { DecimalTextSchema } from "./lifecycles.js";
import { PremiumReportSchema } from "./premiums.js";

const amount = DecimalTextSchema.nullable();
const count = z.number().int().nonnegative();
export const Attribution = z.object({
  buildId: z.string(),
  quality: z.object({
    fills: count,
    commission: amount,
    commissionKnown: count,
    taxes: amount,
    taxesKnown: count,
    cost: amount,
    days: count,
    sameDay: count,
    overnight: count,
    perDay: amount,
    exits: z.array(
      z.object({
        label: z.string(),
        trades: count,
        known: count,
        credit: amount,
        kept: amount,
        pct: amount,
        pnl: amount,
      }),
    ),
  }),
  premium: PremiumReportSchema.shape.total.pick({
    credit: true,
    kept: true,
    trades: true,
    pct: true,
  }),
  units: z.array(z.object({ id: z.string(), label: z.string(), pnl: amount })),
  groups: z.array(
    z.object({
      dimension: z.string(),
      rows: z.array(
        z.object({
          label: z.string(),
          closed: count,
          eligible: count,
          missing: count,
          pnl: amount,
          average: amount,
          winRatePct: amount,
          unitIndexes: z.array(count),
        }),
      ),
    }),
  ),
});
export type Attribution = z.infer<typeof Attribution>;
