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
      sourceAccount: z.string().optional(),
      date: z.string(),
      currency: z.string(),
      latest: z.string().nullable(),
      blocked: z.boolean(),
      net: amount.nullable(),
      gross: amount.nullable(),
      unrealized: amount.nullable(),
      incomplete: z.boolean(),
      marks: z.array(
        z.object({
          symbol: z.string(),
          quantity: amount,
          mark: amount.nullable(),
          value: amount.nullable(),
          unrealized: amount.nullable(),
          rowNumber: z.number(),
        }),
      ),
      rows: z.array(row),
    }),
  ),
});
export type PositionCheck = z.infer<typeof PositionCheck>;
