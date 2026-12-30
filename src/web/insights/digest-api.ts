import { z } from "zod";
import { ComparisonSummarySchema } from "../../shared/insights.js";

/**
 * Client contract for `GET /api/insights/digest`: a deterministic summary of
 * the journal after an import. Nothing here is produced by a model.
 */
const count = z.number().int().nonnegative();
const DigestSuggestionSchema = z.object({
  key: z.string(),
  shape: z.string().nullable(),
  underlying: z.string().nullable(),
  expiry: z.string().nullable(),
  currency: z.string().nullable(),
  premium: z.string().nullable(),
  legCount: count.nullable(),
  isNew: z.boolean().nullable(),
});
const DigestExpirySchema = z.object({
  account: z.string(),
  currency: z.string(),
  symbol: z.string(),
  underlying: z.string(),
  assetClass: z.string(),
  expiry: z.string(),
  daysLeft: count,
  netQuantity: z.string(),
});
export const ImportDigestSchema = z.object({
  buildId: z.string().nullable(),
  stale: z.boolean(),
  generatedAt: z.string(),
  asOf: z.string(),
  latestImport: z
    .object({ id: z.string(), filename: z.string(), importedAt: z.string() })
    .nullable(),
  baselineBuildId: z.string().nullable(),
  comparison: ComparisonSummarySchema.nullable(),
  comparisonUnavailable: z.string().nullable(),
  issues: z.object({
    total: count,
    newCount: count.nullable(),
    byCode: z.array(
      z.object({ code: z.string(), count, newCount: count.nullable() }),
    ),
    items: z.array(
      z.object({ key: z.string(), code: z.string(), severity: z.string() }),
    ),
  }),
  spreadSuggestions: z.object({
    total: count,
    newCount: count.nullable(),
    items: z.array(DigestSuggestionSchema),
  }),
  expiring: z.object({
    withinDays: count,
    total: count,
    items: z.array(DigestExpirySchema),
    pastExpiry: count,
    unresolved: count,
  }),
});
export type ImportDigestView = z.infer<typeof ImportDigestSchema>;
export type DigestSuggestionView = z.infer<typeof DigestSuggestionSchema>;
export type DigestExpiryView = z.infer<typeof DigestExpirySchema>;

/** The user's calendar day, so "expiring within 7 days" follows their clock. */
export function localDay(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function digestPath(options: { baseline?: string; today?: string }) {
  const query = new URLSearchParams();
  if (options.baseline) query.set("baseline", options.baseline);
  query.set("today", options.today ?? localDay());
  return `/api/insights/digest?${query.toString()}`;
}
