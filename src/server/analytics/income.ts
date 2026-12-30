import { Decimal } from "decimal.js";
import {
  CASH_CATEGORIES,
  type CampaignDividends,
  type CashCategory,
  type CashEntry,
  type CategoryTotal,
  type CurrencyIncome,
  INCOME_CATEGORIES,
  type IncomeCoverage,
  type IncomeMonth,
  type IncomeQuery,
  type IncomeResponse,
  type IncomeUnderlying,
} from "../../shared/income.js";
import type { Lifecycle, WheelCampaign } from "../../shared/lifecycles.js";
import { normalizeSymbol } from "../../shared/symbols.js";
import { activityCodeMeaning } from "../ledger/cash-ledger.js";
import type { AnalyticsSnapshot } from "./snapshot.js";

const INCOME: ReadonlySet<CashCategory> = new Set(INCOME_CATEGORIES);
const DIVIDENDS: ReadonlySet<CashCategory> = new Set([
  "dividend",
  "payment_in_lieu",
]);

type Counted = CashEntry & { amount: string };

/** Entries that reach totals: unambiguous and carrying an amount. */
function counted(entries: readonly CashEntry[]): Counted[] {
  return entries.filter(
    (entry): entry is Counted => entry.state === "ok" && entry.amount !== null,
  );
}

/** Exact sum, or null when there is nothing to add: absence is not zero. */
function sum(entries: readonly Counted[]): string | null {
  if (!entries.length) return null;
  return entries
    .reduce((total, entry) => total.plus(entry.amount), new Decimal(0))
    .toFixed();
}

function sorted(values: Iterable<string>): string[] {
  return [...new Set(values)].filter(Boolean).sort();
}

/**
 * Account and date filters, as on the other analytics routes. A row whose
 * date or currency could not be read stays in scope so it still shows up in
 * the coverage counts.
 */
function inScope(entry: CashEntry, query: IncomeQuery): boolean {
  if (query.account && entry.account !== query.account) return false;
  if (query.currency && entry.currency && entry.currency !== query.currency)
    return false;
  if (entry.date === null) return true;
  return (
    (!query.from || entry.date >= query.from) &&
    (!query.to || entry.date <= query.to)
  );
}

function categoryTotals(entries: readonly Counted[]): CategoryTotal[] {
  return CASH_CATEGORIES.map((category) => {
    const rows = entries.filter((entry) => entry.category === category);
    return {
      category,
      total: sum(rows),
      credits: sum(rows.filter((entry) => new Decimal(entry.amount).gt(0))),
      debits: sum(rows.filter((entry) => new Decimal(entry.amount).lt(0))),
      count: rows.length,
    };
  });
}

function groupBy<T>(
  rows: readonly T[],
  key: (row: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(key(row));
    if (group === undefined) groups.set(key(row), [row]);
    else group.push(row);
  }
  return groups;
}

function monthRows(entries: readonly Counted[]): IncomeMonth[] {
  const months = groupBy(entries, (entry) => (entry.date ?? "").slice(0, 7));
  return [...months.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([month, rows]) => {
      const of = (category: CashCategory) =>
        sum(rows.filter((entry) => entry.category === category));
      return {
        month,
        netIncome: sum(rows.filter((entry) => INCOME.has(entry.category))),
        dividend: of("dividend"),
        payment_in_lieu: of("payment_in_lieu"),
        withholding_tax: of("withholding_tax"),
        interest: of("interest"),
        fee: of("fee"),
        deposit_withdrawal: of("deposit_withdrawal"),
        other: of("other"),
        count: rows.length,
      };
    });
}

function dividendSplit(rows: readonly Counted[]) {
  const dividends = rows.filter((entry) => DIVIDENDS.has(entry.category));
  const tax = rows.filter((entry) => entry.category === "withholding_tax");
  return {
    dividends: sum(dividends),
    withholdingTax: sum(tax),
    net: sum([...dividends, ...tax]),
    count: dividends.length + tax.length,
  };
}

function underlyingRows(entries: readonly Counted[]): IncomeUnderlying[] {
  const relevant = entries.filter(
    (entry) =>
      DIVIDENDS.has(entry.category) || entry.category === "withholding_tax",
  );
  return [...groupBy(relevant, (entry) => entry.underlying ?? "").entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([underlying, rows]) => ({
      underlying: underlying || null,
      ...dividendSplit(rows),
    }));
}

function currencyIncome(
  currency: string,
  entries: readonly Counted[],
): CurrencyIncome {
  return {
    currency,
    netIncome: sum(entries.filter((entry) => INCOME.has(entry.category))),
    categories: categoryTotals(entries),
    byMonth: monthRows(entries),
    byUnderlying: underlyingRows(entries),
  };
}

function coverage(entries: readonly CashEntry[]): IncomeCoverage {
  const ok = entries.filter((entry) => entry.state === "ok");
  const other = ok.filter((entry) => entry.category === "other");
  const state = (name: CashEntry["state"]) =>
    entries.filter((entry) => entry.state === name).length;
  return {
    total: entries.length,
    classified: ok.length - other.length,
    other: other.length,
    ambiguous: state("ambiguous"),
    invalid: state("invalid"),
    restated: state("restated"),
    otherCodes: [...groupBy(other, (entry) => entry.activityCode).entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([code, rows]) => ({
        code,
        count: rows.length,
        documented: activityCodeMeaning(code) !== null,
        meaning: activityCodeMeaning(code),
      })),
  };
}

/**
 * Income and cash movements of the active build, per currency. Currencies are
 * never added together, and deposits, withdrawals and unclassified rows are
 * reported but never counted as income.
 */
export function incomeAnalytics(
  snapshot: AnalyticsSnapshot,
  query: IncomeQuery,
): IncomeResponse {
  const all = snapshot.ledger?.cash ?? [];
  const scoped = all.filter((entry) => inScope(entry, query));
  const usable = counted(scoped);
  return {
    buildId: snapshot.buildId,
    ledgerId: snapshot.ledgerId,
    stale: snapshot.stale,
    generatedAt: snapshot.generatedAt,
    filters: {
      account: query.account ?? null,
      currency: query.currency ?? null,
      from: query.from ?? null,
      to: query.to ?? null,
    },
    options: {
      accounts: sorted(all.map((entry) => entry.account)),
      currencies: sorted(
        all
          .filter((entry) => !query.account || entry.account === query.account)
          .map((entry) => entry.currency),
      ),
    },
    currencies: sorted(usable.map((entry) => entry.currency)).map((currency) =>
      currencyIncome(
        currency,
        usable.filter((entry) => entry.currency === currency),
      ),
    ),
    coverage: coverage(scoped),
  };
}

function campaignSymbol(underlyingKey: string): string | null {
  return underlyingKey.startsWith("value:")
    ? normalizeSymbol(underlyingKey.slice(6)).toUpperCase()
    : null;
}

/**
 * Dividends paid on the campaign's underlying, in its account and currency,
 * between its first opening and its last close (open-ended while a cycle is
 * open). This is income shown beside realized P&L, never part of it, and it
 * can include shares held outside the campaign: a dividend row names the
 * instrument, not the position that earned it. Null when the campaign has no
 * dated opening or no symbol to match on.
 */
export function campaignDividends(
  snapshot: AnalyticsSnapshot,
  campaign: WheelCampaign,
  cycles: readonly Pick<Lifecycle, "openingDate" | "closeDate">[],
): CampaignDividends | null {
  const symbol = campaignSymbol(campaign.underlyingKey);
  const openings = cycles
    .map((cycle) => cycle.openingDate)
    .filter((date): date is string => date !== null);
  const from = [...openings].sort()[0];
  if (!snapshot.ledger?.cash || symbol === null || from === undefined)
    return null;
  const closes = cycles.map((cycle) => cycle.closeDate);
  const to = closes.every((date): date is string => date !== null)
    ? ([...closes].sort().at(-1) ?? null)
    : null;
  const matching = snapshot.ledger.cash.filter(
    (entry) =>
      entry.account === campaign.account &&
      entry.currency === campaign.currency &&
      entry.underlying?.toUpperCase() === symbol &&
      (DIVIDENDS.has(entry.category) || entry.category === "withholding_tax") &&
      (entry.date === null ||
        (entry.date >= from && (to === null || entry.date <= to))),
  );
  const usable = counted(matching);
  return {
    currency: campaign.currency,
    from,
    to,
    ...dividendSplit(usable),
    excluded: matching.length - usable.length,
  };
}
