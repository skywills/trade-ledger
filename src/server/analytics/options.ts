import type { Execution } from "../../shared/domain.js";
import { groupBy } from "../../shared/group-by.js";
import type { OptionAnalytics } from "../../shared/options.js";
import { underlyingSymbol } from "../../shared/symbols.js";
import { compareLifecycleTime } from "../lifecycles/chronology.js";
import { shareAvailability } from "../lifecycles/share-availability.js";
import { splitAmount } from "../strategies/allocation.js";
import { validateLifecycle } from "../strategies/lifecycle.js";
import { sellerAnalytics } from "./option-seller.js";
import { closedStats, Money, sum } from "./performance.js";
import type { AnalyticsScope } from "./scope.js";

function contract(e: Execution) {
  return {
    account: e.account,
    underlying: underlyingSymbol(e.instrument),
    right: e.instrument.putCall,
  };
}

// Lifecycle membership supplies the history for classification, even when the
// opening predates the report. Performance still uses the filtered close dates.
function wheelRows(scope: AnalyticsScope): OptionAnalytics["wheels"] {
  if (scope.query.unit === "strategy") return null;
  const { ledger, projection } = scope.snapshot;
  const data = projection?.lifecycles;
  if (!ledger || !projection || !data) return [];
  const exec = new Map(ledger.executions.map((e) => [e.key, e]));
  const members = groupBy(data.members, (m) => m.lifecycleId);
  const shares = shareAvailability(ledger, data);
  const campaigns = new Map(data.campaigns.map((c) => [c.id, c]));
  const closed = new Map(scope.closed.map((s) => [s.id, s]));
  const open = new Set(scope.currentOpen.map((s) => s.id));
  const links = groupBy(
    projection.links.filter((l) => l.type === "assignment"),
    (l) => l.from,
  );

  function detected(id: string, account: string) {
    const slices = (members.get(id) ?? []).flatMap((m) => {
      const e = exec.get(m.allocation.executionKey);
      return e && e.account === account && e.currency === scope.query.currency
        ? [{ ...e, quantity: m.quantity, ...m.allocation }]
        : [];
    });
    const short = slices.filter(
      (e) =>
        e.instrument.assetClass === "OPT" &&
        e.role === "open" &&
        e.action === "open" &&
        e.event === "trade" &&
        new Money(e.quantity).lt(0),
    );
    for (const put of slices) {
      if (
        put.event !== "assignment" ||
        put.instrument.putCall !== "P" ||
        put.role !== "close" ||
        !new Money(put.quantity).gt(0)
      )
        continue;
      if (
        !short.some(
          (e) =>
            e.instrument.key === put.instrument.key &&
            compareLifecycleTime(e, put) === -1,
        )
      )
        continue;
      for (const stock of slices) {
        if (
          stock.role !== "open" ||
          stock.instrument.assetClass !== "STK" ||
          !links.get(put.strategyId)?.some((l) => l.to === stock.strategyId) ||
          validateLifecycle("assignment", put, stock) !== null
        )
          continue;
        if (
          short.some((call) => {
            if (
              call.instrument.putCall !== "C" ||
              underlyingSymbol(call.instrument) !==
                underlyingSymbol(stock.instrument) ||
              compareLifecycleTime(stock, call) !== -1 ||
              compareLifecycleTime(put, call) !== -1
            )
              return false;
            const required = new Money(call.quantity)
              .abs()
              .times(call.instrument.multiplier ?? 0);
            return (
              required.gt(0) &&
              required.lte(stock.quantity) &&
              shares(id, call).gte(required)
            );
          })
        )
          return true;
      }
    }
    return false;
  }

  const rows = data.lifecycles.flatMap((cycle) => {
    if (!closed.has(cycle.id) && !open.has(cycle.id)) return [];
    const campaign = cycle.campaignId
      ? campaigns.get(cycle.campaignId)
      : undefined;
    if (
      campaign
        ? campaign.account !== cycle.account ||
          campaign.currency !== cycle.currency ||
          campaign.underlyingKey !== cycle.underlyingKey
        : !detected(cycle.id, cycle.account)
    )
      return [];
    const first = members.get(cycle.id)?.[0];
    const e = first && exec.get(first.allocation.executionKey);
    return [
      {
        id: cycle.id,
        account: cycle.account,
        underlying: e ? underlyingSymbol(e.instrument) : cycle.underlyingKey,
        campaign: campaign?.name ?? null,
        campaignId: campaign?.id ?? null,
      },
    ];
  });
  const groups = groupBy(rows, (r) =>
    JSON.stringify([r.account, r.underlying, r.campaignId]),
  );
  return [...groups.values()].flatMap((group) => {
    const first = group[0];
    if (!first) return [];
    const { account, underlying, campaign, campaignId } = first;
    const completed = group.flatMap((r) => closed.get(r.id) ?? []);
    return [
      {
        account,
        underlying,
        campaign,
        campaignId,
        open: group.length - completed.length,
        ...closedStats({ query: scope.query, closed: completed }).summary,
      },
    ];
  });
}

export function optionExecutions(scope: AnalyticsScope) {
  const options = scope.executions.filter(
    (e) => e.instrument.assetClass === "OPT",
  );
  // Lifecycle amounts are already sliced by resolveScope. A strategy filter
  // can still leave a shared fill whose cash belongs to several components.
  if (scope.query.unit !== "strategy") return options;
  const ids = new Set(scope.selected.map((s) => s.id));
  const byExecution = groupBy(
    scope.snapshot.projection?.allocations ?? [],
    (a) => a.executionKey,
  );
  return options.map((e) => {
    const all = byExecution.get(e.key) ?? [];
    const selected = all.filter((a) => ids.has(a.strategyId));
    if (all.length === selected.length) return e;
    return {
      ...e,
      commission:
        e.commission === null
          ? null
          : sum(
              splitAmount(e.commission, all)
                .filter((part) => ids.has(part.strategyId))
                .map((part) => part.amount),
            ),
      quantity: sum(selected.map((a) => a.quantity)) ?? "0",
      netCash: sum(selected.map((a) => a.netCash)) ?? "0",
    };
  });
}

export function isShortTrade(e: Execution) {
  return (
    e.event === "trade" &&
    (e.action === "open"
      ? new Money(e.quantity).lt(0)
      : e.action === "close" && new Money(e.quantity).gt(0))
  );
}

export function optionAnalytics(scope: AnalyticsScope): OptionAnalytics {
  const options = optionExecutions(scope);
  const trades = options.filter((e) => e.event === "trade");
  const short = trades.filter(isShortTrade);
  const groups = groupBy(short, (e) => JSON.stringify(contract(e)));
  const premiums = [...groups.values()].flatMap((rows) => {
    const first = rows[0];
    if (!first) return [];
    const sold = rows.filter((e) => e.action === "open");
    const buybacks = rows.filter((e) => e.action === "close");
    return [
      {
        ...contract(first),
        contractsSold: new Money(sum(sold.map((e) => e.quantity)) ?? 0)
          .abs()
          .toFixed(),
        openingCash: sum(sold.map((e) => e.netCash)) ?? "0",
        buybackCash: sum(buybacks.map((e) => e.netCash)) ?? "0",
        netCash: sum(rows.map((e) => e.netCash)) ?? "0",
      },
    ];
  });
  const assignments = options
    .filter((e) => e.event === "assignment")
    .map((e) => ({
      ...contract(e),
      executionKey: e.key,
      source: e.sources[0] ?? null,
      date: e.date,
      strike: e.instrument.strike,
      expiry: e.instrument.expiry,
      contracts: new Money(e.quantity).abs().toFixed(),
    }))
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        a.executionKey.localeCompare(b.executionKey),
    );
  return {
    premiums,
    assignments,
    ambiguousTrades: trades.filter(
      (e) => e.action === "mixed" || e.action === "unknown",
    ).length,
    wheels: wheelRows(scope),
    seller: sellerAnalytics(scope),
  };
}
