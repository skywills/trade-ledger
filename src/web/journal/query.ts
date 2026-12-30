import {
  DEFAULT_JOURNAL_SORT,
  isJournalSortKey,
  nextSort,
  type SortKey,
  type SortState,
} from "../../shared/journal-view.js";
import { normalizeDate } from "../../shared/timestamps.js";
import { pageNumber } from "../components.js";

/** URL-backed view state for the journal (no React, no I/O). */

const FILTER_KEYS = [
  "q",
  "currency",
  "status",
  "type",
  "underlying",
  "from",
  "to",
  "tag",
] as const;
export type JournalFilterKey = (typeof FILTER_KEYS)[number];

export interface JournalView
  extends Readonly<Record<JournalFilterKey, string>> {
  readonly page: number;
  /** The column chosen in the URL; null means the newest-first default. */
  readonly sort: SortState | null;
}

const PAGE_SIZE = 100;

function isoDate(raw: string | null): string {
  return raw !== null && raw.length === 10 && normalizeDate(raw) === raw
    ? raw
    : "";
}

/** Values the API would reject are dropped rather than failing the page. */
export function readJournalView(params: URLSearchParams): JournalView {
  const key = params.get("sort");
  return {
    page: pageNumber(params.get("page")),
    q: params.get("q") ?? "",
    currency: params.get("currency") ?? "",
    status: params.get("status") ?? "",
    type: params.get("type") ?? "",
    underlying: params.get("underlying") ?? "",
    from: isoDate(params.get("from")),
    to: isoDate(params.get("to")),
    tag: params.get("tag") ?? "",
    sort: isJournalSortKey(key)
      ? { key, direction: params.get("order") === "desc" ? "desc" : "asc" }
      : null,
  };
}

export function effectiveJournalSort(view: JournalView): SortState {
  return view.sort ?? DEFAULT_JOURNAL_SORT;
}

/** True when a filter narrows the list (a search of only spaces does not). */
export function hasJournalFilters(view: JournalView): boolean {
  return FILTER_KEYS.some((key) => view[key].trim() !== "");
}

/** True when a filter control holds input, even input that matches everything. */
export function hasJournalFilterInput(view: JournalView): boolean {
  return FILTER_KEYS.some((key) => view[key] !== "");
}

export const CLEARED_JOURNAL_FILTERS: Readonly<
  Record<JournalFilterKey, string>
> = {
  q: "",
  currency: "",
  status: "",
  type: "",
  underlying: "",
  from: "",
  to: "",
  tag: "",
};

export function journalApiPath(view: JournalView): string {
  const sort = effectiveJournalSort(view);
  const api = new URLSearchParams({
    pageSize: String(PAGE_SIZE),
    page: String(view.page),
    sort: sort.key,
    order: sort.direction,
  });
  for (const key of FILTER_KEYS) {
    const value = view[key].trim();
    if (value !== "") api.set(key, value);
  }
  return `/api/journal?${api}`;
}

/**
 * Link to the journal with `changes` applied to the current query string. An
 * empty value removes a parameter; any change other than `page` itself
 * returns to the first page.
 */
export function journalHref(
  params: URLSearchParams,
  changes: Readonly<Record<string, string>>,
): string {
  const next = new URLSearchParams(params);
  if (!Object.hasOwn(changes, "page")) next.delete("page");
  for (const [name, value] of Object.entries(changes)) {
    if (value) next.set(name, value);
    else next.delete(name);
  }
  return next.size ? `/journal?${next}` : "/journal";
}

/**
 * Header click. Columns cycle none → ascending → descending → none, where
 * "none" is the newest-first default; the open date itself just toggles
 * between oldest first and that default.
 */
export function nextJournalSort(
  current: SortState | null,
  key: SortKey,
): SortState | null {
  if (key !== DEFAULT_JOURNAL_SORT.key) return nextSort(current, key);
  return current?.key === key && current.direction === "asc"
    ? null
    : { key, direction: "asc" };
}
