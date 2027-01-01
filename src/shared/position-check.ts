import { z } from "zod";
import { DecimalTextSchema as amount } from "./lifecycles.js";

const row = z.object({
  symbol: z.string(),
  identity: z.string(),
  journal: amount.nullable(),
  broker: amount.nullable(),
  difference: amount.nullable(),
  status: z.enum([
    "Matched",
    "Quantity mismatch",
    "Journal only",
    "Statement only",
    "Ambiguous",
  ]),
  rowNumber: z.number().nullable(),
  strategyIds: z.array(z.string()),
});
export const PositionCheck = z.object({
  unresolved: z.number(),
  rejected: z.array(
    z.object({
      importId: z.string(),
      rowNumber: z.number(),
      reason: z.string(),
    }),
  ),
  statements: z.array(
    z.object({
      importId: z.string(),
      account: z.string(),
      date: z.string(),
      currency: z.string(),
      latest: z.string().nullable(),
      blocked: z.boolean(),
      rows: z.array(row),
    }),
  ),
});
export type PositionCheck = z.infer<typeof PositionCheck>;
