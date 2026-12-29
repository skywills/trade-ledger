import { z } from "zod";
import { DecimalTextSchema as amount } from "./lifecycles.js";

const count = z.number().int().nonnegative();
const group = { account: z.string(), underlying: z.string() };
const contract = { ...group, right: z.enum(["P", "C"]).nullable() };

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
});
export type OptionAnalytics = z.infer<typeof OptionsSchema>;
