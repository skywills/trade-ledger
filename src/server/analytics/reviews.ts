import { createHash } from "node:crypto";
import type { z } from "zod";
import { AppError } from "../../shared/errors.js";
import { ReviewInput, SavedReview } from "../../shared/insights.js";
import { type Store, write } from "../storage/database.js";
import { summarizePerformance } from "./performance.js";
import { resolveScope } from "./scope.js";
import { readAnalyticsSnapshot } from "./snapshot.js";
import { weeklyPreview } from "./weekly.js";

export type SavedReviewItem = z.infer<typeof SavedReview>;
export type ReviewDraft = z.infer<typeof ReviewInput>;

/** Validates a review payload; the first problem becomes a 400. */
export function parseReviewInput(raw: unknown): ReviewDraft {
  const input = ReviewInput.safeParse(raw);
  if (!input.success)
    throw new AppError(
      "INVALID_INPUT",
      input.error.issues[0]?.message ?? "Check review fields.",
      400,
    );
  return input.data;
}

/**
 * Saves a period review against the active build. Saving is idempotent: an
 * identical review returns the stored item with `created: false`.
 */
export async function saveReview(
  store: Store,
  raw: unknown,
): Promise<{ created: boolean; item: SavedReviewItem }> {
  const input = parseReviewInput(raw);
  return write(store, () => {
    const snapshot = readAnalyticsSnapshot(store);
    if (snapshot.buildId !== input.buildId)
      throw new AppError(
        "BUILD_CHANGED",
        "Refresh the report before saving.",
        409,
      );
    const scope = resolveScope(snapshot, input.filters);
    // Canonical field order and the resolved scope give identical retries the
    // same identity, even when two requests arrive before either is acknowledged.
    const review = ReviewInput.parse({ ...input, filters: scope.query });
    const id = createHash("sha256")
      .update(JSON.stringify(review))
      .digest("hex");
    const prior = store.db
      .prepare("SELECT review_json FROM report_reviews WHERE id=?")
      .pluck()
      .get(id);
    if (typeof prior === "string")
      return { created: false, item: SavedReview.parse(JSON.parse(prior)) };
    const preview = review.weekly
      ? weeklyPreview(
          store,
          {
            buildId: review.buildId,
            filters: review.filters,
            rules: review.weekly.rules,
          },
          snapshot,
        )
      : undefined;
    const weekly = preview?.report;
    if (weekly && weekly.token !== review.weekly?.token)
      throw new AppError(
        "STALE_INPUT",
        "The journal changed. Preview this week again.",
        409,
      );
    // The preview token protects against concurrent changes. It is not
    // review content: refreshing the same week must not create a revision.
    const previous = preview?.previous;
    if (
      weekly &&
      previous?.weekly &&
      weeklyContent(review, weekly) ===
        weeklyContent(previous.review, previous.weekly)
    )
      return { created: false, item: previous };
    const { closed, pnl, missing } = summarizePerformance(scope);
    const item = SavedReview.parse({
      id,
      ...(weekly ? { weekly } : {}),
      savedAt: new Date().toISOString(),
      review,
      closed,
      pnl,
      missing,
    });
    store.db
      .prepare(
        "INSERT INTO report_reviews(id,build_id,saved_at,review_json) VALUES(?,?,?,?)",
      )
      .run(item.id, snapshot.buildId, item.savedAt, JSON.stringify(item));
    return { created: true, item };
  });
}

/** A window of saved reviews, newest first, with the count of all of them. */
export function listReviewWindow(
  store: Store,
  offset: number,
  limit: number,
): { items: SavedReviewItem[]; total: number } {
  const json = store.db
    .prepare(
      "SELECT json_remove(review_json,'$.weekly') FROM report_reviews ORDER BY rowid DESC LIMIT ? OFFSET ?",
    )
    .pluck()
    .all(limit, offset) as string[];
  return {
    items: json.map((s) => SavedReview.parse(JSON.parse(s))),
    total: store.db
      .prepare("SELECT count(*) FROM report_reviews")
      .pluck()
      .get() as number,
  };
}

/** Saved reviews by page, newest first. */
export function listReviews(
  store: Store,
  page: { page: number; pageSize: number },
): { items: SavedReviewItem[]; total: number } {
  return listReviewWindow(
    store,
    (page.page - 1) * page.pageSize,
    page.pageSize,
  );
}

export function readReview(store: Store, id: string): SavedReviewItem | null {
  const json = store.db
    .prepare("SELECT review_json FROM report_reviews WHERE id=?")
    .pluck()
    .get(id);
  return typeof json === "string" ? SavedReview.parse(JSON.parse(json)) : null;
}

function weeklyContent(
  review: ReviewDraft,
  report: NonNullable<SavedReviewItem["weekly"]>,
) {
  return JSON.stringify({
    ...review,
    weekly: report.rules,
    cutoffs: report.cutoffs,
    stale: report.stale,
    entries: report.entries,
    previousFailures: report.previousFailures,
    active: report.items
      .filter((i) => i.state !== "Resolved")
      .map(({ state: _state, ...item }) => item),
  });
}
