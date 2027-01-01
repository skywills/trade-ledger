import { validDay } from "../../shared/analytics.js";
import { groupBy } from "../../shared/group-by.js";
import { splitAmount } from "../strategies/allocation.js";
import { divide, Money, sum } from "./performance.js";
import { retention } from "./premiums.js";
import { type AnalyticsScope, selectedPnl } from "./scope.js";

// Count source fills once, including entries before the close-date filter.
// Split shared charges against *all* allocations before selecting the cohort.
export function executionQuality(
  scope: AnalyticsScope,
  completed: Parameters<typeof retention>[0],
) {
  const { snapshot, closed, query } = scope;
  const ids = new Set(closed.map((s) => s.id));
  const byExecution = groupBy(
    snapshot.projection?.allocations ?? [],
    (a) => a.executionKey,
  );
  const commissions: string[] = [],
    taxes: string[] = [];
  let fills = 0;
  for (const e of snapshot.ledger?.executions ?? []) {
    const parts = byExecution.get(e.key);
    if (!parts?.some((p) => ids.has(p.strategyId))) continue;
    fills++;
    function charge(value: string | null, target: string[]) {
      if (value === null || !parts) return;
      const portion = sum(
        splitAmount(value, parts)
          .filter((p) => ids.has(p.strategyId))
          .map((p) => p.amount),
      );
      if (portion !== null) target.push(portion);
    }
    charge(e.commission, commissions);
    charge(e.taxes, taxes);
  }
  let days = 0,
    sameDay = 0;
  const overnight: string[] = [];
  for (const s of closed) {
    const start = s.openingDate,
      end = s.closeDate;
    if (!start || !end || !validDay(start) || !validDay(end) || end < start)
      continue;
    if (start === end) {
      sameDay++;
      continue;
    }
    const pnl = selectedPnl(s, query);
    if (pnl === null) continue;
    days += (Date.parse(end) - Date.parse(start)) / 86400000;
    overnight.push(pnl);
  }
  const commission = sum(commissions),
    tax = sum(taxes);
  return {
    fills,
    commission,
    commissionKnown: commissions.length,
    taxes: tax,
    taxesKnown: taxes.length,
    cost:
      fills && commissions.length === fills && taxes.length === fills
        ? new Money(commission ?? 0)
            .plus(tax ?? 0)
            .neg()
            .toFixed()
        : null,
    days,
    sameDay,
    overnight: overnight.length,
    perDay: divide(sum(overnight), days),
    exits: [...groupBy(completed, (t) => t.exit)].map(([label, rows]) => ({
      label,
      ...retention(rows),
    })),
  };
}
