import { z } from "zod";

const amount = z.string().nullable();
export const NavReport = z.object({
  invalid: z.number(),
  rejected: z.array(
    z.object({
      importId: z.string(),
      rowNumber: z.number(),
      reason: z.string(),
    }),
  ),
  duplicates: z.number(),
  rows: z.array(
    z.object({
      account: z.string(),
      model: z.string(),
      currency: amount,
      from: z.string(),
      to: z.string(),
      opening: z.string(),
      closing: z.string(),
      change: z.string(),
      flows: amount,
      twr: amount,
      residual: amount,
      components: z.array(z.object({ name: z.string(), value: amount })),
      overlap: z.boolean(),
      importId: z.string(),
      rowNumber: z.number(),
    }),
  ),
});
export type NavReport = z.infer<typeof NavReport>;
