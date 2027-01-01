import { z } from "zod";
import { AnalyticsQuerySchema, validDay } from "./analytics.js";
import { normalizeTag } from "./trade-tags.js";

const days = z.number().int().min(0).max(36500).nullable();
export const Rules = z
  .object({
    minDays: days,
    maxDays: days,
    setups: z
      .array(z.string().trim().min(1).max(60).transform(normalizeTag))
      .max(20)
      .transform((values) => [...new Set(values)].sort()),
    thesis: z.boolean(),
  })
  .strict()
  .refine(
    (r) => r.minDays === null || r.maxDays === null || r.minDays <= r.maxDays,
    "Minimum DTE exceeds maximum.",
  );
export type Rules = z.infer<typeof Rules>;
export const WeeklyRequest = z
  .object({
    buildId: z.string().min(1),
    filters: AnalyticsQuerySchema,
    rules: Rules.optional(),
  })
  .strict();
export const WeeklySave = z
  .object({ rules: Rules, token: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
const item = z.object({
  key: z.string(),
  strategyId: z.string().nullable(),
  label: z.string(),
  category: z.string(),
  state: z.enum(["New", "Outstanding", "Resolved"]),
});
const check = z.object({
  rule: z.string(),
  result: z.enum(["Pass", "Fail", "Unknown"]),
  evidence: z.string(),
});
export const Weekly = z.object({
  token: z.string(),
  version: z.string(),
  rules: Rules,
  cutoffs: z.array(z.object({ account: z.string(), date: z.string() })),
  latest: z.string().nullable(),
  stale: z.boolean(),
  baseline: z.string().nullable(),
  items: z.array(item),
  entries: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      checks: z.array(check),
      pnl: z.string().nullable(),
    }),
  ),
  previousFailures: z.array(z.string()),
});
export type Weekly = z.infer<typeof Weekly>;
export function weekOf(date: string) {
  if (!validDay(date)) throw Error("Choose a valid date.");
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  const from = day.toISOString().slice(0, 10);
  day.setUTCDate(day.getUTCDate() + 6);
  return { from, to: day.toISOString().slice(0, 10) };
}
