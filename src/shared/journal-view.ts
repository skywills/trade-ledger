import { Decimal } from "decimal.js";
import type { Instrument } from "./domain.js";
import {
  normalizeStrategyDescription,
  normalizeSymbol,
  underlyingSymbol,
} from "./symbols.js";
import { allLabels, normalizeTag, type TradeTags } from "./trade-tags.js";

/** Pure filter/sort helpers for the journal table (no React, no I/O). */

export const JOURNAL_SORT_KEYS = [
  "openingDate",
  "closeDate",
  "status",
  "expiry",
  "description",
  "openingAmount",
  "brokerPnl",
  "reconstructedPnl",
] as const;
export type SortKey = (typeof JOURNAL_SORT_KEYS)[number];

export function isJournalSortKey(key: string | null): key is SortKey {
  return JOURNAL_SORT_KEYS.some((value) => value === key);
}

export type SortDirection = "asc" | "desc";

export interface SortState {
  readonly key: SortKey;
  readonly direction: SortDirection;
}

/** Newest trades first: what the journal shows before any column is chosen. */
export const DEFAULT_JOURNAL_SORT: SortState = {
  key: "openingDate",
  direction: "desc",
};

export interface JournalFilters {
  readonly currency: string;
  readonly status: string;
  readonly query: string;
  /** Exact strategy type identifier (`bull_put_spread`). */
  readonly type?: string | undefined;
  /** Underlying symbol, matched case-insensitively against every leg. */
  readonly underlying?: string | undefined;
  /** Inclusive ISO bounds on the opening date. */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  /** A setup, mistake category or tag the trade must carry. */
  readonly tag?: string | undefined;
}

export interface JournalRowLike {
  readonly description: string;
  readonly currency: string;
  readonly status: string;
  readonly openingDate: string | null;
  readonly closeDate: string | null;
  readonly expiry: string | null;
  readonly openingAmount: string | null;
  readonly brokerPnl: string | null;
  readonly reconstructedPnl: string | null;
  readonly type?: string | undefined;
  readonly underlyings?: readonly string[] | undefined;
  readonly tags?: TradeTags | undefined;
}

const NUMERIC_KEYS: ReadonlySet<SortKey> = new Set([
  "openingAmount",
  "brokerPnl",
  "reconstructedPnl",
]);

function symbolKey(symbol: string): string {
  return normalizeSymbol(symbol.trim()).toUpperCase();
}

function openedWithin(
  openingDate: string | null,
  from: string,
  to: string,
): boolean {
  if (from === "" && to === "") return true;
  if (openingDate === null) return false;
  return (
    (from === "" || openingDate >= from) && (to === "" || openingDate <= to)
  );
}

export function filterStrategies<T extends JournalRowLike>(
  rows: readonly T[],
  filters: JournalFilters,
): T[] {
  const query = normalizeStrategyDescription(
    filters.query.trim(),
  ).toLowerCase();
  const type = filters.type ?? "";
  const underlying = symbolKey(filters.underlying ?? "");
  const from = filters.from ?? "";
  const to = filters.to ?? "";
  const tag = normalizeTag(filters.tag ?? "");
  return rows.filter(
    (row) =>
      (tag === "" ||
        (row.tags !== undefined && allLabels(row.tags).includes(tag))) &&
      (filters.currency === "" || row.currency === filters.currency) &&
      (filters.status === "" || row.status === filters.status) &&
      (type === "" || row.type === type) &&
      (underlying === "" ||
        (row.underlyings ?? []).some(
          (symbol) => symbolKey(symbol) === underlying,
        )) &&
      openedWithin(row.openingDate, from, to) &&
      (query === "" ||
        normalizeStrategyDescription(row.description)
          .toLowerCase()
          .includes(query)),
  );
}

function compareValues(key: SortKey, a: string, b: string): number {
  if (NUMERIC_KEYS.has(key)) {
    return new Decimal(a).cmp(b);
  }
  return a.localeCompare(b, undefined, { numeric: true });
}

/** Returns a new array. Null values always sort last, in both directions. */
export function sortStrategies<T extends JournalRowLike>(
  rows: readonly T[],
  sort: SortState | null,
): T[] {
  if (sort === null) return [...rows];
  const sign = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((left, right) => {
    const a = left[sort.key];
    const b = right[sort.key];
    if (a === null && b === null) return 0;
    if (a === null) return 1;
    if (b === null) return -1;
    return sign * compareValues(sort.key, a, b);
  });
}

/** Header click cycle: none -> ascending -> descending -> none. */
export function nextSort(
  current: SortState | null,
  key: SortKey,
): SortState | null {
  if (current === null || current.key !== key) return { key, direction: "asc" };
  if (current.direction === "asc") return { key, direction: "desc" };
  return null;
}

type ContractFields = Pick<
  Instrument,
  "assetClass" | "symbol" | "underlying" | "expiry" | "strike" | "putCall"
>;

const RIGHT_LABEL = { P: "put", C: "call" } as const;

/** Short human name for one contract: `MSFT 2026-04-17 400 put`, or a symbol. */
export function contractLabel(instrument: ContractFields): string {
  if (instrument.expiry === null || instrument.strike === null)
    return normalizeSymbol(instrument.symbol);
  return [
    underlyingSymbol(instrument),
    instrument.expiry,
    new Decimal(instrument.strike).toFixed(),
    instrument.putCall === null ? "" : RIGHT_LABEL[instrument.putCall],
  ]
    .filter(Boolean)
    .join(" ");
}

/** Distinct underlying symbols of a strategy's instruments, sorted. */
export function underlyingsOf(
  instruments: readonly Pick<Instrument, "symbol" | "underlying">[],
): string[] {
  return [...new Set(instruments.map(underlyingSymbol))].sort();
}

const ANONYMOUS_DESCRIPTIONS: ReadonlySet<string> = new Set(["", "Unresolved"]);
const MAX_NAMED_CONTRACTS = 3;

/**
 * The journal name of a strategy. A strategy the grouping could not classify
 * is stored as the bare word "Unresolved"; it is named after its contracts
 * instead so it can be told apart from the others.
 */
export function journalDescription(
  description: string,
  instruments: readonly ContractFields[],
): string {
  if (!ANONYMOUS_DESCRIPTIONS.has(description.trim())) return description;
  const labels = [...new Set(instruments.map(contractLabel))];
  if (labels.length === 0) return "Unidentified position";
  const named = labels.slice(0, MAX_NAMED_CONTRACTS).join(", ");
  const rest = labels.length - MAX_NAMED_CONTRACTS;
  return rest > 0 ? `${named} and ${rest} more` : named;
}

const REVIEW_REASONS: ReadonlyMap<string, string> = new Map([
  ["MISSING_OPENING", "The opening trade is not in the imported files."],
  ["AMBIGUOUS_CLOSE", "The close could belong to more than one open position."],
  ["CONFLICTING_EVIDENCE", "Imported rows disagree about this position."],
  [
    "UNSUPPORTED_INVENTORY",
    "It includes a broker event the journal cannot process yet.",
  ],
  [
    "INCOMPATIBLE_STRATEGY_MEMBERSHIP",
    "Its transactions mix accounts or currencies.",
  ],
  [
    "INCOMPATIBLE_STRATEGY_MERGE",
    "A merge combined strategies that do not belong together.",
  ],
  [
    "LIFECYCLE_INCONSISTENT",
    "Its assignment, exercise or expiry does not line up with the position.",
  ],
  [
    "LIFECYCLE_UNRESOLVED",
    "Its assignment, exercise or expiry could not be linked.",
  ],
  ["QUARANTINED_EVIDENCE", "Some of its rows were set aside during import."],
  ["MISSING_MULTIPLIER", "The contract multiplier is missing."],
  ["SPLIT_NOT_APPLIED", "A stock split has not been applied to it."],
]);
const UNKNOWN_REVIEW_REASON = "The journal could not work out this position.";

function humanizeCode(reason: string): string {
  const words = (reason.split(":")[0] ?? "").replaceAll("_", " ").toLowerCase();
  return words === ""
    ? UNKNOWN_REVIEW_REASON
    : `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
}

const NO_OPENING_REASON =
  "No opening trade was found for this closing transaction.";

/**
 * Why an unresolved strategy needs attention, in plain words. Null for every
 * resolved strategy. Known reasons are preferred over codes that merely
 * accompany them (estimated P&L and the like). A strategy recorded without a
 * reason and without an opening date is a close the grouping could not pair.
 */
export function reviewReason(
  status: string,
  reasons: readonly string[],
  openingDate: string | null = null,
): string | null {
  if (status !== "unresolved") return null;
  const known = reasons.find((reason) => REVIEW_REASONS.has(reason));
  if (known !== undefined)
    return REVIEW_REASONS.get(known) ?? UNKNOWN_REVIEW_REASON;
  const first = reasons[0];
  if (first !== undefined) return humanizeCode(first);
  return openingDate === null ? NO_OPENING_REASON : UNKNOWN_REVIEW_REASON;
}
