import { validDay } from "../../shared/analytics.js";
import type { Execution } from "../../shared/domain.js";
import { groupBy } from "../../shared/group-by.js";
import type { PremiumReport } from "../../shared/premiums.js";
import { underlyingSymbol } from "../../shared/symbols.js";
import { monthlySpan } from "./aggregate.js";
import { premiumComponents } from "./option-seller.js";
import { isShortTrade, optionExecutions } from "./options.js";
import { divide, Money, sum } from "./performance.js";
import { expiryWeekStart } from "./position-board.js";
import type { AnalyticsScope } from "./scope.js";

type Components = ReturnType<typeof premiumComponents>;
export function retention(rows: Components["completed"]) {
  const credit = sum(rows.map((r) => r.credit)),
    kept = sum(rows.map((r) => r.kept));
  return {
    trades: rows.length,
    known: rows.filter((r) => r.pnl !== null).length,
    credit,
    kept,
    pct:
      credit && kept
        ? divide(new Money(kept).times(100).toFixed(), credit)
        : null,
    pnl: sum(rows.map((r) => r.pnl)),
  };
}
function period(
  key: string,
  events: Execution[],
  closed: Components["completed"],
) {
  const trades = events.filter(isShortTrade);
  const cash = (rows: Execution[]) => sum(rows.map((e) => e.netCash)) ?? "0";
  return {
    key,
    ...retention(closed),
    opening: cash(trades.filter((e) => e.action === "open")),
    buybacks: cash(trades.filter((e) => e.action === "close")),
    net: cash(trades),
    commission: sum(trades.map((e) => e.commission)),
    feesKnown: trades.filter((e) => e.commission !== null).length,
    fills: trades.length,
    assignments: events.filter((e) => e.event === "assignment").length,
    expiries: events.filter((e) => e.event === "expiry").length,
  };
}

/** Allocate the average opening credit only to contracts still short. */
function exposure(scope: AnalyticsScope, slices: Components["inScope"]) {
  const open = new Map(scope.currentOpen.map((s) => [s.id, s.type]));
  const options = slices.filter(
    (s) => open.has(s.unitId) && s.execution.instrument.assetClass === "OPT",
  );
  const legs = groupBy(options, (s) =>
    JSON.stringify([s.unitId, s.componentId, s.execution.instrument.key]),
  );
  const buckets = new Map<string, PremiumReport["open"][number]>();
  for (const rows of legs.values()) {
    const first = rows[0];
    if (!first) continue;
    const instrument = first.execution.instrument;
    const qty = new Money(sum(rows.map((s) => s.quantity)) ?? 0).neg();
    if (!qty.gt(0)) continue;
    const entries = rows.filter((s) => s.role === "open");
    const sold = new Money(sum(entries.map((s) => s.quantity)) ?? 0).neg();
    const credit =
      sold.gte(qty) && entries.every((s) => new Money(s.quantity).lt(0))
        ? new Money(sum(entries.map((s) => s.netCash)) ?? 0)
            .times(qty)
            .div(sold)
        : null;
    const expiry = instrument.expiry?.replace(
      /^(\d{4})(\d{2})(\d{2})$/,
      "$1-$2-$3",
    );
    const week =
      expiry && validDay(expiry) ? expiryWeekStart(expiry) : "Unknown";
    const underlying = underlyingSymbol(instrument),
      strategy = open.get(first.unitId) ?? "unknown";
    const key = JSON.stringify([week, underlying, strategy]);
    const prior = buckets.get(key);
    buckets.set(key, {
      week,
      underlying,
      strategy,
      contracts: qty.plus(prior?.contracts ?? 0).toFixed(),
      credit:
        prior?.credit === null || !credit
          ? null
          : credit.plus(prior?.credit ?? 0).toFixed(),
    });
  }
  return [...buckets.values()].sort(
    (a, b) =>
      a.week.localeCompare(b.week) ||
      a.underlying.localeCompare(b.underlying) ||
      a.strategy.localeCompare(b.strategy),
  );
}
export function premiumReport(scope: AnalyticsScope): PremiumReport {
  const options = optionExecutions(scope);
  const events = options.filter(
    (e) => isShortTrade(e) || e.event === "assignment" || e.event === "expiry",
  );
  const { completed, inScope } = premiumComponents(scope);
  const grouped = (length: number) => {
    const executions = groupBy(events, (e) => e.date.slice(0, length));
    const results = groupBy(completed, (t) => t.date.slice(0, length));
    return {
      keys: [...new Set([...executions.keys(), ...results.keys()])].sort(),
      get: (key: string) =>
        period(key, executions.get(key) ?? [], results.get(key) ?? []),
    };
  };
  const daily = grouped(10),
    monthly = grouped(7),
    annual = grouped(4);
  const { year, month, monthCount } = monthlySpan(scope);
  const series = Array.from({ length: monthCount }, (_, i) => {
    const index = month - 1 + i;
    return monthly.get(
      `${String(year + Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`,
    );
  });
  const months = series.map((row, i) => {
    const trailing = (n: number) =>
      i + 1 < n
        ? null
        : divide(sum(series.slice(i + 1 - n, i + 1).map((r) => r.net)), n);
    return {
      ...row,
      avg3: trailing(3),
      avg6: trailing(6),
      avg12: trailing(12),
    };
  });
  const priced = series.flatMap((r) =>
    r.known === r.trades && r.pnl !== null ? [new Money(r.pnl)] : [],
  );
  return {
    profitable: priced.filter((p) => p.gt(0)).length,
    losing: priced.filter((p) => p.lt(0)).length,
    breakeven: priced.filter((p) => p.isZero()).length,
    incomplete: series.filter((r) => r.known < r.trades).length,
    buildId: scope.snapshot.buildId,
    ambiguous: options.filter(
      (e) =>
        e.event === "trade" && (e.action === "mixed" || e.action === "unknown"),
    ).length,
    total: period("Total", events, completed),
    days: daily.keys.map(daily.get),
    months,
    years: [...new Set(series.map((r) => r.key.slice(0, 4)))].map(annual.get),
    strategies: [...groupBy(completed, (t) => t.kind)].map(([kind, rows]) => ({
      kind,
      ...retention(rows),
    })),
    average: divide(sum(series.map((r) => r.net)), series.length),
    positive: series.filter((r) => new Money(r.net).gt(0)).length,
    negative: series.filter((r) => new Money(r.net).lt(0)).length,
    open: exposure(scope, inScope),
  };
}
