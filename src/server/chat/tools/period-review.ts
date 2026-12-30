import { z } from "zod";
import { AnalyticsQuerySchema } from "../../../shared/analytics.js";
import { saveReview } from "../../analytics/reviews.js";
import {
  type ChatTool,
  type ChatToolContext,
  jsonResult,
  refuseInvalidInput,
} from "./shared.js";

const text = (max: number) => z.string().trim().max(max).default("");
const DISCIPLINE = {
  unrated: "Not rated",
  followed: "Followed plan",
  partial: "Partly followed",
  missed: "Missed plan",
} as const;

/** Mirrors the review form: the same limits apply again inside saveReview. */
const SaveReview = z
  .object({
    expectedBuildId: z.string().min(1),
    filters: z.object(AnalyticsQuerySchema.shape).strict().default({
      unit: "lifecycle",
      basis: "broker",
    }),
    notes: text(10_000),
    thesis: text(1_500),
    exit: text(1_500),
    mistake: text(1_500),
    discipline: z
      .enum(["unrated", "followed", "partial", "missed"])
      .default("unrated"),
    tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  })
  .strict();
type SaveReviewInput = z.infer<typeof SaveReview>;

const SCOPE_LABELS: Readonly<Record<string, string>> = {
  account: "Account",
  symbol: "Symbol",
  underlying: "Underlying",
  strategyType: "Strategy type",
  assetClass: "Asset class",
  campaignId: "Campaign",
  tag: "Tag",
  setup: "Setup",
  mistake: "Mistake",
  unit: "Unit",
  basis: "Basis",
};
/** Shown on their own leading lines, so they are skipped in the generic pass. */
const SCOPE_LEAD_KEYS = new Set(["from", "to", "currency"]);

/**
 * Every filter that narrows the saved review appears on the approval card.
 * The scope is built from all keys of the parsed filters, so a filter added
 * to the analytics query later cannot be saved without being shown.
 */
function scopeLine({ filters }: SaveReviewInput): string {
  const period =
    filters.from || filters.to
      ? `${filters.from ?? "start"} to ${filters.to ?? "latest"}`
      : "All dates";
  const rest = Object.entries(filters)
    .filter(([key]) => !SCOPE_LEAD_KEYS.has(key))
    .filter(
      ([, value]) => value !== undefined && value !== null && value !== "",
    )
    .map(([key, value]) => `${SCOPE_LABELS[key] ?? key}: ${String(value)}`);
  return [
    `Period: ${period}`,
    `Currency: ${filters.currency ?? "chosen when saved"}`,
    ...rest,
  ].join(" · ");
}

/** Everything the save would write, as plain text for the approval card. */
export function reviewApprovalText(input: SaveReviewInput): string {
  const sections: Array<[string, string]> = [
    ["Notes", input.notes],
    ["Thesis", input.thesis],
    ["Exit", input.exit],
    ["Mistake", input.mistake],
  ];
  return [
    "Save this period review to the journal?",
    scopeLine(input),
    `Build: ${input.expectedBuildId}`,
    `Discipline: ${DISCIPLINE[input.discipline]}`,
    `Tags: ${input.tags.length ? input.tags.join(", ") : "none"}`,
    ...sections
      .filter(([, body]) => body !== "")
      .flatMap(([title, body]) => ["", title, body]),
  ].join("\n");
}

function describeSave(ctx: ChatToolContext, input: unknown): string {
  const parsed = SaveReview.safeParse(input ?? {});
  if (!parsed.success)
    return "Save a period review (invalid input; nothing will be saved)";
  const full = reviewApprovalText(parsed.data);
  return ctx.previews ? ctx.previews.summarize(full) : full;
}

/**
 * Saves a review the agent drafted. The approval card shows the whole text;
 * Deny never reaches `run`, and an identical retry stores nothing new.
 */
export function savePeriodReviewTool(ctx: ChatToolContext): ChatTool {
  return {
    name: "save_period_review",
    description:
      "Save a period review you drafted with the user to their review notebook. Pass the current buildId as expectedBuildId and the analytics filters the review covers (include currency). The user sees the full text and must Allow this; saving the same review twice stores it once. Never save a review the user has not asked for.",
    inputSchema: z.toJSONSchema(SaveReview, { io: "input", target: "draft-7" }),
    approval: "always",
    describe: (input) => describeSave(ctx, input),
    run: (input) =>
      refuseInvalidInput(async () => {
        const { expectedBuildId, ...review } = SaveReview.parse(input ?? {});
        const { created, item } = await saveReview(ctx.store, {
          ...review,
          buildId: expectedBuildId,
        });
        return jsonResult({
          created,
          reviewId: item.id,
          savedAt: item.savedAt,
          buildId: item.review.buildId,
          filters: item.review.filters,
          closed: item.closed,
          pnl: item.pnl,
          missing: item.missing,
          note: created
            ? "Saved to the review notebook."
            : "An identical review was already saved; nothing new was written.",
        });
      }),
  };
}
