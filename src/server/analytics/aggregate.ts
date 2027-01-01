import type {
  AnalyticsQuery,
  AnalyticsResponse,
  GroupRow,
  StrategyResult,
} from "../../shared/analytics.js";
import type { Strategy } from "../../shared/domain.js";
import { groupBy } from "../../shared/group-by.js";
import { normalizeStrategyDescription } from "../../shared/symbols.js";
import {
  closedStats,
  dailySeries,
  Money,
  sum,
  summarizePerformance,
} from "./performance.js";
import { invalid } from "./query.js";
import { summarizeRealizedPnl } from "./realized.js";
import {
  type AnalyticsScope,
  bucketLabel,
  resolveScope,
  selectedPnl,
} from "./scope.js";
import { type TaggedSnapshot, tagBreakdown } from "./tags.js";
import { summarizeTransactions } from "./transactions.js";
export function strategyResult(
  s: Strategy,
  scope: AnalyticsScope,
): StrategyResult {
  return {
    ...s,
    description: normalizeStrategyDescription(s.description),
    selectedPnl: selectedPnl(s, scope.query),
    ...(scope.query.unit === "lifecycle"
      ? {
          valuationAsOf:
            scope.snapshot.projection?.lifecycles?.valuations.find(
              (value) => value.lifecycleId === s.id,
            )?.asOf ?? null,
        }
      : {}),
    underlying: scope.attribution.get(s.id)?.underlying ?? "__unknown__",
    assetClass: scope.attribution.get(s.id)?.assetClass ?? "__unknown__",
  };
}
function group(
  scope: AnalyticsScope,
  key: string,
  label: string,
  rows: Strategy[],
): GroupRow {
  return {
    key,
    label,
    ...closedStats({ closed: rows, query: scope.query }).summary,
  };
}
/** Largest P&L first; groups without a P&L last; ties by key. */
function byPnlDescending(a: GroupRow, b: GroupRow): number {
  return a.pnl === null
    ? b.pnl === null
      ? a.key.localeCompare(b.key)
      : 1
    : b.pnl === null
      ? -1
      : new Money(b.pnl).cmp(a.pnl) || a.key.localeCompare(b.key);
}
/** Bound both inferred and explicit endpoints before generating a report. */
export function monthlySpan({ query, closed, executions }: AnalyticsScope) {
  let first = query.from,
    last = query.to;
  const observe = (date: string | null) => {
    if (!date) return;
    if (!query.from && (!first || date < first)) first = date;
    if (!query.to && (!last || date > last)) last = date;
  };
  if (!first || !last) {
    for (const row of closed) observe(row.closeDate);
    for (const row of executions) observe(row.date);
  }
  if (!first || !last) return { year: 0, month: 0, monthCount: 0 };
  const year = Number(first.slice(0, 4)),
    month = Number(first.slice(5, 7));
  const monthCount =
    (Number(last.slice(0, 4)) - year) * 12 +
    Number(last.slice(5, 7)) -
    month +
    1;
  if (monthCount > 1200)
    invalid(
      "Monthly analytics support at most 1,200 months. Select a narrower date range.",
    );
  return { year, month, monthCount };
}
export function aggregateAnalytics(
  snapshot: TaggedSnapshot,
  query: AnalyticsQuery,
): AnalyticsResponse {
  return aggregateScope(resolveScope(snapshot, query));
}
export function aggregateScope(scope: AnalyticsScope): AnalyticsResponse {
  const { snapshot, query } = scope;
  const daily = dailySeries(scope);
  const performance = summarizePerformance(scope, daily);
  const transactions = summarizeTransactions(scope);
  const breakdown = (dim: "strategyType" | "underlying") => {
    const key = (s: Strategy) =>
      dim === "strategyType"
        ? `value:${s.type}`
        : (scope.attribution.get(s.id)?.underlying ?? "__unknown__");
    return [...groupBy(scope.closed, key)]
      .map(([key, closed]) => {
        // Drawdown starts at zero for each group and uses its own close dates.
        const {
          open: _open,
          partiallyClosed: _partial,
          ...stats
        } = summarizePerformance({ ...scope, closed, currentOpen: [] });
        return { key, label: bucketLabel(key), ...stats };
      })
      .sort(byPnlDescending);
  };
  const unitTags = scope.tags;
  const byLabel = (dimension: "tag" | "setup" | "mistake") =>
    unitTags === undefined
      ? []
      : tagBreakdown(scope.closed, unitTags, dimension, (key, label, rows) =>
          group(scope, key, label, rows),
        ).sort(byPnlDescending);
  const closedByMonth = groupBy(scope.closed, (s) =>
    (s.closeDate ?? "").slice(0, 7),
  );
  const executionsByMonth = groupBy(scope.executions, (e) =>
    e.date.slice(0, 7),
  );
  const { year, month, monthCount } = monthlySpan(scope);
  let y = year,
    m = month;
  const filled: string[] = [];
  for (let offset = 0; offset < monthCount; offset++) {
    filled.push(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`);
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  const monthly = filled.map((month) => {
    const closed = closedByMonth.get(month) ?? [];
    const tx = executionsByMonth.get(month) ?? [];
    const g = group(scope, month, month, closed);
    return {
      ...g,
      pnl: closed.length ? g.pnl : "0",
      month,
      executions: tx.length,
      netCash: tx.length ? sum(tx.map((e) => e.netCash)) : "0",
    };
  });
  const recent = [...scope.closed].sort(
    (a, b) =>
      (b.closeDate ?? "").localeCompare(a.closeDate ?? "") ||
      a.id.localeCompare(b.id),
  );
  const ranked = scope.closed
    .filter((s) => selectedPnl(s, scope.query) !== null)
    .sort(
      (a, b) =>
        new Money(selectedPnl(b, scope.query) ?? "0").cmp(
          selectedPnl(a, scope.query) ?? "0",
        ) ||
        (b.closeDate ?? "").localeCompare(a.closeDate ?? "") ||
        a.id.localeCompare(b.id),
    );
  const eligibleIds = new Set(
    scope.closed
      .filter((s) => selectedPnl(s, scope.query) !== null)
      .map((s) => s.id),
  );
  return {
    unit: scope.query.unit ?? "lifecycle",
    buildId: snapshot.buildId,
    ledgerId: snapshot.ledgerId,
    stale: snapshot.stale,
    generatedAt: snapshot.generatedAt,
    filters: scope.query,
    options: scope.options,
    performance,
    ...(scope.query.unit === "lifecycle" && scope.query.basis === "broker"
      ? { realizedPnl: summarizeRealizedPnl(scope) }
      : {}),
    transactions,
    daily,
    monthly,
    byStrategyType: breakdown("strategyType"),
    byUnderlying: breakdown("underlying"),
    ...(unitTags === undefined
      ? {}
      : {
          byTag: byLabel("tag"),
          bySetup: byLabel("setup"),
          byMistake: byLabel("mistake"),
        }),
    recent: recent.slice(0, 10).map((s) => strategyResult(s, scope)),
    best: ranked
      .filter((s) => new Money(selectedPnl(s, scope.query) ?? "0").gt(0))
      .slice(0, 10)
      .map((s) => strategyResult(s, scope)),
    worst: [...ranked]
      .sort(
        (a, b) =>
          new Money(selectedPnl(a, scope.query) ?? "0").cmp(
            selectedPnl(b, scope.query) ?? "0",
          ) ||
          (b.closeDate ?? "").localeCompare(a.closeDate ?? "") ||
          a.id.localeCompare(b.id),
      )
      .filter((s) => new Money(selectedPnl(s, scope.query) ?? "0").lt(0))
      .slice(0, 10)
      .map((s) => strategyResult(s, scope)),
    quality: {
      undatedClosed: scope.undatedClosed.length,
      unresolved: scope.unresolved.length,
      estimatedClosed:
        query.basis === "broker"
          ? new Set(
              (snapshot.projection?.allocations ?? [])
                .filter((a) => a.pnlEstimated && eligibleIds.has(a.strategyId))
                .map((a) => a.strategyId),
            ).size
          : 0,
      basisReconciledClosed:
        query.basis === "broker"
          ? new Set(
              (snapshot.projection?.allocations ?? [])
                .filter(
                  (a) =>
                    a.brokerPnl !== null &&
                    a.pnlAttribution === "basis-reconciled" &&
                    eligibleIds.has(a.strategyId),
                )
                .map((a) => a.strategyId),
            ).size
          : 0,
      excludedUnallocated: scope.excludedUnallocated,
    },
  };
}
