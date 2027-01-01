import { z } from "zod";
import { DecimalTextSchema as amount } from "./lifecycles.js";

const count = z.number().int().nonnegative();
const group = { account: z.string(), underlying: z.string() };
const contract = { ...group, right: z.enum(["P", "C"]).nullable() };

const pct = amount.nullable();
/** One row of a seller breakdown. Percentages are null when nothing qualifies. */
const sellerBucket = z.object({
  members: z
    .array(
      z.object({
        unitId: z.string(),
        strategyId: z.string(),
        label: z.string(),
      }),
    )
    .optional(),
  key: z.string(),
  label: z.string(),
  trades: count,
  /** Trades with a P&L on the selected basis. */
  eligible: count,
  wins: count,
  winRatePct: pct,
  pnl: pct,
  /** Premium kept ÷ premium collected, pooled over the row. */
  capturePct: pct,
});
/** Premium against capital at risk: collateral for puts, notional for calls. */
const sellerSide = z.object({
  trades: count,
  premium: pct,
  base: pct,
  returnPct: pct,
  annualisedPct: pct,
  annualisedTrades: count,
  /** Opened and closed on one date: reported as a plain return, never annualised. */
  sameDay: z.object({ trades: count, returnPct: pct }),
});
export const SellerExclusionReasons = [
  "multi_leg",
  "mixed_direction",
  "missing_right",
  "missing_strike",
  "missing_multiplier",
  "no_opening_credit",
] as const;
const cohort = z.object({
  trades: count,
  eligible: count,
  credit: pct,
  pnl: pct,
  capital: pct,
  returnPct: pct,
  priced: count,
  rows: z.array(
    z.object({
      unitId: z.string(),
      strategyId: z.string(),
      account: z.string(),
      underlying: z.string(),
      closed: z.string(),
      kind: z.string(),
      credit: amount,
      pnl: pct,
      capital: pct,
    }),
  ),
});
export type SellerCohort = z.infer<typeof cohort>;
export const SellerSchema = z.object({
  buildId: z.string().nullable().optional(),
  verticals: cohort.optional(),
  coveredCalls: cohort.optional(),
  total: sellerBucket,
  puts: sellerSide,
  calls: sellerSide,
  capture: z.object({ pct, collected: pct, kept: pct }),
  feeDrag: z.object({
    pct,
    fees: pct,
    grossPremium: pct,
    trades: count,
    missing: count,
  }),
  outcomes: z.array(sellerBucket),
  dte: z.array(sellerBucket),
  weekdays: z.array(sellerBucket),
  coverage: z.object({
    candidates: count,
    included: count,
    exclusions: z.array(
      z.object({ reason: z.enum(SellerExclusionReasons), count }),
    ),
  }),
});
export type SellerAnalytics = z.infer<typeof SellerSchema>;
export type SellerBucket = z.infer<typeof sellerBucket>;
export type SellerSide = z.infer<typeof sellerSide>;

export const OptionsSchema = z.object({
  ambiguousTrades: count,
  premiums: z.array(
    z.object({
      ...contract,
      contractsSold: amount,
      openingCash: amount,
      buybackCash: amount,
      netCash: amount,
    }),
  ),
  assignments: z.array(
    z.object({
      ...contract,
      executionKey: z.string(),
      source: z.object({ importId: z.string(), rowNumber: count }).nullable(),
      date: z.iso.date(),
      strike: amount.nullable(),
      expiry: z.string().nullable(),
      contracts: amount,
    }),
  ),
  wheels: z
    .array(
      z.object({
        ...group,
        campaign: z.string().nullable(),
        campaignId: z.string().nullable(),
        open: count,
        closed: count,
        eligible: count,
        missing: count,
        wins: count,
        losses: count,
        breakeven: count,
        pnl: amount.nullable(),
        winRatePct: amount.nullable(),
      }),
    )
    .nullable(),
  /** Closed single-leg short puts and calls; absent on older responses. */
  seller: SellerSchema.optional(),
});
export type OptionAnalytics = z.infer<typeof OptionsSchema>;
