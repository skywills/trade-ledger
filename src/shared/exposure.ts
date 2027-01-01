import { z } from "zod";
import { DecimalTextSchema as amount } from "./lifecycles.js";

const count = z.number().int().nonnegative();
const bucket = z.object({
  key: z.string(),
  contracts: amount,
  obligation: amount.nullable(),
  sharePct: amount.nullable(),
  premium: amount.nullable(),
});
const assignment = z.object({
  account: z.string(),
  underlying: z.string(),
  held: amount,
  added: amount.nullable(),
  after: amount.nullable(),
  cash: amount.nullable(),
  entry: amount.nullable(),
  calls: amount.nullable(),
  covered: amount.nullable(),
  shortfall: amount.nullable(),
  coveragePct: amount.nullable(),
  callStrikeValue: amount.nullable(),
});
export const ExposureSchema = z.object({
  currency: z.string(),
  total: bucket,
  underlyings: z.array(bucket),
  weeks: z.array(bucket),
  assignments: z.array(assignment),
  strategies: z.array(
    z.object({
      id: z.string(),
      account: z.string(),
      underlying: z.string(),
      kind: z.string(),
      loss: amount,
    }),
  ),
  coveredValue: amount.nullable(),
  spreadLoss: amount.nullable(),
  longCost: amount.nullable(),
  unpriced: z.array(
    z.object({ id: z.string(), label: z.string(), reason: z.string() }),
  ),
  expired: count,
  unresolved: count,
  missingTerms: count,
});
export type Exposure = z.infer<typeof ExposureSchema>;
