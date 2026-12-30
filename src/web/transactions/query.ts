import { normalizeDate } from "../../shared/timestamps.js";
import { pageNumber } from "../components.js";

/** URL-backed view state for the transactions ledger (no React, no I/O). */

export const TRANSACTION_SORT_KEYS = [
  "date",
  "symbol",
  "quantity",
  "amount",
  "commission",
] as const;
export type TransactionSortKey = (typeof TRANSACTION_SORT_KEYS)[number];

export interface TransactionSort {
  readonly key: TransactionSortKey;
  readonly direction: "asc" | "desc";
}

export const SIDES = ["buy", "sell"] as const;
export const ACTIONS = ["open", "close", "mixed", "unknown"] as const;

export interface TransactionsView {
  readonly page: number;
  readonly q: string;
  readonly from: string;
  readonly to: string;
  readonly assetClass: string;
  readonly side: string;
  readonly action: string;
  readonly sort: TransactionSort;
}

/** Newest first: what a trader looks for when opening the ledger. */
export const DEFAULT_TRANSACTION_SORT: TransactionSort = {
  key: "date",
  direction: "desc",
};

const PAGE_SIZE = 100;
const FILTER_KEYS = [
  "q",
  "from",
  "to",
  "assetClass",
  "side",
  "action",
] as const;

function oneOf(allowed: readonly string[], raw: string | null): string {
  return raw !== null && allowed.includes(raw) ? raw : "";
}

function isoDate(raw: string | null): string {
  return raw !== null && normalizeDate(raw) === raw && raw.length === 10
    ? raw
    : "";
}

function readSort(params: URLSearchParams): TransactionSort {
  const key = oneOf(TRANSACTION_SORT_KEYS, params.get("sort"));
  if (key === "") return DEFAULT_TRANSACTION_SORT;
  return {
    key: key as TransactionSortKey,
    direction: params.get("order") === "asc" ? "asc" : "desc",
  };
}

/** Values the API would reject are dropped rather than failing the page. */
export function readTransactionsView(
  params: URLSearchParams,
): TransactionsView {
  return {
    page: pageNumber(params.get("page")),
    q: params.get("q") ?? "",
    from: isoDate(params.get("from")),
    to: isoDate(params.get("to")),
    assetClass: params.get("assetClass") ?? "",
    side: oneOf(SIDES, params.get("side")),
    action: oneOf(ACTIONS, params.get("action")),
    sort: readSort(params),
  };
}

export function hasTransactionFilters(view: TransactionsView): boolean {
  return FILTER_KEYS.some((key) => view[key].trim() !== "");
}

export function transactionsApiPath(view: TransactionsView): string {
  const api = new URLSearchParams({
    pageSize: String(PAGE_SIZE),
    page: String(view.page),
    sort: view.sort.key,
    order: view.sort.direction,
  });
  for (const key of FILTER_KEYS) {
    const value = view[key].trim();
    if (value !== "") api.set(key, value);
  }
  return `/api/transactions?${api}`;
}

/**
 * Link to the ledger with `changes` applied to the current query string. An
 * empty value removes a parameter; any change other than `page` itself
 * returns to the first page.
 */
export function transactionsHref(
  params: URLSearchParams,
  changes: Readonly<Record<string, string>>,
): string {
  const next = new URLSearchParams(params);
  if (!Object.hasOwn(changes, "page")) next.delete("page");
  for (const [name, value] of Object.entries(changes)) {
    if (value) next.set(name, value);
    else next.delete(name);
  }
  return next.size ? `/transactions?${next}` : "/transactions";
}

/** Same column flips direction; a new column starts A–Z or largest/newest first. */
export function toggleTransactionSort(
  current: TransactionSort,
  key: TransactionSortKey,
): TransactionSort {
  if (current.key === key)
    return { key, direction: current.direction === "asc" ? "desc" : "asc" };
  return { key, direction: key === "symbol" ? "asc" : "desc" };
}
