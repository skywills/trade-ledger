import { z } from "zod";
import { AnalyticsQuerySchema } from "./analytics.js";
import { Weekly, WeeklySave } from "./weekly.js";

const Source = z.object({ importId: z.string(), rowNumber: z.number() });
const Evidence = z.object({
  key: z.string(),
  account: z.string(),
  currency: z.string(),
  symbol: z.string(),
  date: z.string(),
  quantity: z.string(),
  price: z.string().nullable(),
  netCash: z.string(),
  brokerPnl: z.string().nullable(),
  sources: z.array(Source),
});
const Slice = z.object({
  lifecycleId: z.string(),
  strategyId: z.string(),
  role: z.string(),
  quantity: z.string(),
  netCash: z.string(),
  brokerPnl: z.string().nullable(),
  attribution: z.string(),
});
export type AllocationSlice = z.infer<typeof Slice>;
const Fill = Evidence.extend({
  slices: z.array(Slice),
  commission: z.string().nullable(),
  taxes: z.string().nullable(),
  event: z.string(),
});
const Summary = z.object({
  account: z.string(),
  currency: z.string(),
  executions: z.number(),
  missing: z.number(),
  brokerPnl: z.string().nullable(),
  knownPnl: z.string(),
  open: z.number(),
  closed: z.number(),
  closedPnl: z.string().nullable(),
  unresolved: z.number(),
  estimated: z.number(),
});
const Build = z.object({
  id: z.string(),
  ledgerId: z.string(),
  watermark: z.number(),
  parser: z.string(),
  algorithm: z.string(),
  createdAt: z.string(),
  groups: z.array(Summary),
});
export const ComparisonSchema = z.object({
  before: Build,
  after: Build,
  decisions: z.array(
    z.object({ id: z.string(), sequence: z.number(), kind: z.string() }),
  ),
  changes: z.array(
    z.object({
      kind: z.enum(["added", "removed", "revised", "allocation", "evidence"]),
      before: Fill.nullable(),
      after: Fill.nullable(),
      fields: z.array(z.string()),
    }),
  ),
});
export const ComparisonSummarySchema = ComparisonSchema.pick({
  before: true,
  after: true,
}).extend({
  changedExecutions: z.number().int().nonnegative(),
  /**
   * `changedExecutions` split by what changed: `added`/`removed` fills, and
   * existing fills whose values were `revised`, whose strategy/lifecycle
   * `allocation` changed, or whose source `evidence` rows changed.
   */
  breakdown: z.object({
    added: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    revised: z.number().int().nonnegative(),
    allocation: z.number().int().nonnegative(),
    evidence: z.number().int().nonnegative(),
  }),
});
export type ComparisonSummary = z.infer<typeof ComparisonSummarySchema>;
export type Comparison = z.infer<typeof ComparisonSchema>;
export type BuildGroup = z.infer<typeof Summary>;
const Finding = z.object({
  key: z.string(),
  owners: z.array(
    z.object({ kind: z.enum(["strategy", "lifecycle"]), id: z.string() }),
  ),
  sources: z.array(Source),
  currency: z.string().nullable(),
  brokerPnl: z.string().nullable(),
  reconstructedPnl: z.string().nullable(),
  difference: z.string().nullable(),
  slices: z.array(
    z.object({
      executionKey: z.string(),
      role: z.enum(["open", "close"]),
      quantity: z.string(),
      netCash: z.string(),
      date: z.string().nullable(),
      account: z.string().nullable(),
      symbol: z.string().nullable(),
      event: z.string().nullable(),
      assetClass: z.string().nullable(),
      split: z.boolean().nullable(),
      basisCheck: z
        .object({
          basis: z.string(),
          reported: z.string(),
          residual: z.string(),
        })
        .nullable()
        .default(null),
      sources: z.array(Source),
    }),
  ),
});
export type ReconciliationFinding = z.infer<typeof Finding>;
export const QualitySchema = z.object({
  reconciliations: z.array(Finding).default([]),
  buildId: z.string().nullable(),
  stale: z.boolean(),
  missing: z.array(Evidence),
  overlap: z.array(Evidence),
  issues: z.array(z.object({ code: z.string(), sources: z.array(Source) })),
  allocations: z.array(
    z.object({ id: z.string(), description: z.string(), reason: z.string() }),
  ),
});
export type Quality = z.infer<typeof QualitySchema>;
const short = z.string().trim().max(1500).default("");
export const ReviewInput = z
  .object({
    buildId: z.string().min(1),
    filters: AnalyticsQuerySchema,
    notes: z.string().trim().max(10000),
    weekly: WeeklySave.optional(),
    thesis: short,
    exit: short,
    mistake: short,
    discipline: z
      .enum(["unrated", "followed", "partial", "missed"])
      .default("unrated"),
    tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  })
  .strict()
  .refine(
    (r) =>
      Boolean(
        r.weekly ||
          r.notes ||
          r.thesis ||
          r.exit ||
          r.mistake ||
          r.tags.length ||
          r.discipline !== "unrated",
      ),
    "Add a review first.",
  );
export const SavedReview = z.object({
  id: z.string(),
  savedAt: z.string(),
  review: ReviewInput,
  weekly: Weekly.optional(),
  closed: z.number(),
  pnl: z.string().nullable(),
  missing: z.number(),
});
export const ReviewHistory = z.object({
  items: z.array(SavedReview),
  total: z.number(),
});
