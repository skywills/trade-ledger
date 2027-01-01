import { validDay } from "../../shared/analytics.js";
import { SavedReview } from "../../shared/insights.js";
import type { PerformanceInsights } from "../../shared/performance-insights.js";
import type { Store } from "../storage/database.js";
import { optionAnalytics } from "./options.js";
import { closedStats, divide, Money, sum } from "./performance.js";
import { type AnalyticsScope, inPeriod } from "./scope.js";

export const bands = [
  { end: 0, label: "Same day" },
  { end: 7, label: "1–7 days" },
  { end: 30, label: "8–30 days" },
  { end: 90, label: "31–90 days" },
  { end: Infinity, label: "91+ days" },
];
export function outcomes(scope: Pick<AnalyticsScope, "query" | "closed">) {
  const { query, closed } = scope;
  const { summary, wins, losses } = closedStats(scope);
  const groups = bands.map(() => [] as typeof closed);
  let totalDays = 0,
    undated = 0;
  for (const row of closed) {
    const start = row.openingDate,
      end = row.closeDate;
    if (!start || !end || !validDay(start) || !validDay(end) || start > end) {
      undated++;
      continue;
    }
    const days = (Date.parse(end) - Date.parse(start)) / 86400000;
    totalDays += days;
    groups[bands.findIndex((b) => days <= b.end)]?.push(row);
  }
  const grossWin = sum(wins),
    grossLoss = sum(losses);
  return {
    expectancy: divide(summary.pnl, summary.eligible),
    // Divide the exact sums before rounding. Tiny losses can round to zero in the displayed average.
    payoffRatio:
      grossWin && grossLoss
        ? divide(
            new Money(grossWin).times(losses.length).toFixed(),
            new Money(grossLoss).abs().times(wins.length).toFixed(),
          )
        : null,
    duration: {
      undated,
      averageDays: divide(String(totalDays), closed.length - undated),
      buckets: bands.map((band, i) => ({
        label: band.label,
        ...closedStats({ query, closed: groups[i] ?? [] }).summary,
      })),
    },
  };
}

function reviewTrends(
  store: Store,
  { query }: AnalyticsScope,
): PerformanceInsights["reviews"] {
  const months = new Map<
    string,
    PerformanceInsights["reviews"]["months"][number]
  >();
  const mistakes = new Map<string, { label: string; count: number }>();
  const dimensions = [
    "unit",
    "currency",
    "basis",
    "account",
    "symbol",
    "underlying",
    "campaignId",
    "strategyType",
    "assetClass",
    "tag",
    "setup",
    "mistake",
  ] as const;
  for (const json of store.db
    .prepare(
      "SELECT json_remove(review_json,'$.weekly') FROM report_reviews ORDER BY rowid",
    )
    .pluck()
    .iterate()) {
    const { review, savedAt } = SavedReview.parse(JSON.parse(String(json)));
    const date = review.filters.to ?? savedAt.slice(0, 10);
    if (
      !inPeriod(date, query) ||
      dimensions.some((k) => query[k] !== review.filters[k])
    )
      continue;
    const month = date.slice(0, 7);
    const entry = months.get(month) ?? {
      month,
      total: 0,
      partial: 0,
      followed: 0,
      missed: 0,
      unrated: 0,
    };
    entry.total++;
    entry[review.discipline]++;
    months.set(month, entry);
    if (review.mistake) {
      const key = review.mistake.replace(/\s+/g, " ").toLowerCase();
      const item = mistakes.get(key) ?? { label: review.mistake, count: 0 };
      item.count++;
      mistakes.set(key, item);
    }
  }
  return {
    months: [...months.values()].sort((a, b) => b.month.localeCompare(a.month)),
    mistakes: [...mistakes.values()].sort(
      (a, b) => b.count - a.count || a.label.localeCompare(b.label),
    ),
  };
}
export function performanceInsights(
  store: Store,
  scope: AnalyticsScope,
): PerformanceInsights {
  return {
    buildId: scope.snapshot.buildId,
    ...outcomes(scope),
    options: optionAnalytics(scope),
    reviews: reviewTrends(store, scope),
  };
}
