import { z } from "zod";
import { DecimalTextSchema as amount } from "./lifecycles.js";

const count = z.number().int().nonnegative();
const closed = z.object({
  trades: count,
  known: count,
  credit: amount.nullable(),
  kept: amount.nullable(),
  pct: amount.nullable(),
  pnl: amount.nullable(),
});
const period = closed.extend({
  key: z.string(),
  opening: amount,
  buybacks: amount,
  net: amount,
  commission: amount.nullable(),
  feesKnown: count,
  fills: count,
  assignments: count,
  expiries: count,
});
export const PremiumReportSchema = z.object({
  buildId: z.string().nullable(),
  ambiguous: count,
  total: period,
  days: z.array(period),
  years: z.array(period),
  months: z.array(
    period.extend({
      avg3: amount.nullable(),
      avg6: amount.nullable(),
      avg12: amount.nullable(),
    }),
  ),
  strategies: z.array(closed.extend({ kind: z.string() })),
  average: amount.nullable(),
  positive: count,
  negative: count,
  profitable: count,
  losing: count,
  breakeven: count,
  incomplete: count,
  open: z.array(
    z.object({
      week: z.string(),
      underlying: z.string(),
      strategy: z.string(),
      contracts: amount,
      credit: amount.nullable(),
    }),
  ),
});
export type PremiumReport = z.infer<typeof PremiumReportSchema>;
