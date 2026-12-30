import {
  JOURNAL_SORT_KEYS,
  type SortState,
} from "../../shared/journal-view.js";
import { formatCount } from "../../shared/money.js";
import {
  EMPTY_TAG_VOCABULARY,
  normalizeTag,
  type TagVocabulary,
} from "../../shared/trade-tags.js";
import type { Strategy } from "../api.js";
import { enumLabel } from "../labels.js";
import {
  CLEARED_JOURNAL_FILTERS,
  effectiveJournalSort,
  hasJournalFilterInput,
  hasJournalFilters,
  type JournalView,
} from "./query.js";

export const STATUS_LABEL: Record<Strategy["status"], string> = {
  open: "Open",
  partially_closed: "Partially closed",
  closed: "Closed",
  unresolved: "Unresolved",
};

export const SORT_LABEL: Record<(typeof JOURNAL_SORT_KEYS)[number], string> = {
  openingDate: "Open date",
  closeDate: "Close date",
  status: "Status",
  expiry: "Expiry",
  description: "Symbol / description",
  openingAmount: "Debit / credit",
  brokerPnl: "Broker realized P/L",
  reconstructedPnl: "Reconstructed P/L",
};

/** Keeps a value from the URL selectable even when the build no longer has it. */
function withCurrent(options: readonly string[], current: string): string[] {
  return current === "" || options.includes(current)
    ? [...options]
    : [...options, current];
}

function countText(total: number, filtered: boolean): string {
  const noun = total === 1 ? "strategy" : "strategies";
  return `${formatCount(total)} ${filtered ? "matching " : ""}${noun}`;
}

const MORE_FILTER_KEYS = [
  "type",
  "underlying",
  "status",
  "currency",
  "from",
  "to",
  "tag",
] as const;

export interface JournalChoices {
  currencies: readonly string[];
  types: readonly string[];
  underlyings: readonly string[];
  /** Labels in use: setups, mistake categories and tags. */
  tags?: TagVocabulary | undefined;
}

const TAG_GROUPS = [
  ["setups", "Setup"],
  ["mistakes", "Mistake category"],
  ["tags", "Tags"],
] as const;

/**
 * One choice per label. A word used as, say, both a setup and a tag is
 * offered once, under the first group that has it: the filter matches a
 * trade that carries the label in any role.
 */
function tagGroups(vocabulary: TagVocabulary) {
  const seen = new Set<string>();
  return TAG_GROUPS.map(([key, label]) => {
    const values = vocabulary[key].filter((value) => !seen.has(value));
    for (const value of values) seen.add(value);
    return { label, values };
  }).filter((group) => group.values.length > 0);
}

/**
 * Search, filters and result count for the journal. Every control writes to
 * the query string through `onChange`, so Back and refresh keep the view.
 */
export function JournalFilterBar({
  view,
  choices,
  total,
  updating,
  compact,
  onChange,
  onSort,
}: {
  view: JournalView;
  choices: JournalChoices;
  total: number;
  updating: boolean;
  /**
   * Phone layout: only the search stays in view, the other filters fold into
   * a disclosure, and a sort menu stands in for the missing column headers.
   */
  compact: boolean;
  onChange: (changes: Record<string, string>, replace?: boolean) => void;
  onSort: (sort: SortState) => void;
}) {
  const filtered = hasJournalFilters(view);
  const sort = effectiveJournalSort(view);
  const active = MORE_FILTER_KEYS.filter((key) => view[key] !== "").length;
  const labelGroups = tagGroups(choices.tags ?? EMPTY_TAG_VOCABULARY);
  const currentTag = normalizeTag(view.tag);
  const tagOffered = labelGroups.some((group) =>
    group.values.includes(currentTag),
  );
  const search = (
    <label className="filter-search">
      Search
      <input
        type="search"
        aria-label="Search strategies"
        placeholder="Symbol or description"
        value={view.q}
        onChange={(event) => onChange({ q: event.target.value }, true)}
      />
    </label>
  );
  const more = (
    <>
      <label>
        Strategy type
        <select
          aria-label="Strategy type"
          value={view.type}
          onChange={(event) => onChange({ type: event.target.value })}
        >
          <option value="">All types</option>
          {withCurrent(choices.types, view.type).map((type) => (
            <option key={type} value={type}>
              {enumLabel(type)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Underlying
        <select
          aria-label="Underlying"
          value={view.underlying}
          onChange={(event) => onChange({ underlying: event.target.value })}
        >
          <option value="">All underlyings</option>
          {withCurrent(choices.underlyings, view.underlying).map((symbol) => (
            <option key={symbol} value={symbol}>
              {symbol}
            </option>
          ))}
        </select>
      </label>
      <label>
        Status
        <select
          aria-label="Status"
          value={view.status}
          onChange={(event) => onChange({ status: event.target.value })}
        >
          <option value="">All statuses</option>
          {view.status && !Object.hasOwn(STATUS_LABEL, view.status) && (
            <option value={view.status}>{enumLabel(view.status)}</option>
          )}
          {Object.entries(STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Currency
        <select
          aria-label="Currency"
          value={view.currency}
          onChange={(event) => onChange({ currency: event.target.value })}
        >
          <option value="">All currencies</option>
          {withCurrent(choices.currencies, view.currency).map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </select>
      </label>
      <label>
        Opened from
        <input
          type="date"
          aria-label="Opened from"
          value={view.from}
          max={view.to || undefined}
          onChange={(event) => onChange({ from: event.target.value })}
        />
      </label>
      <label>
        Opened to
        <input
          type="date"
          aria-label="Opened to"
          value={view.to}
          min={view.from || undefined}
          onChange={(event) => onChange({ to: event.target.value })}
        />
      </label>
      {labelGroups.length > 0 || view.tag !== "" ? (
        <label>
          Tag
          <select
            aria-label="Tag"
            value={currentTag}
            onChange={(event) => onChange({ tag: event.target.value })}
          >
            <option value="">All trades</option>
            {currentTag !== "" && !tagOffered && (
              <option value={currentTag}>{currentTag}</option>
            )}
            {labelGroups.map((group) => (
              <optgroup key={group.label} label={group.label}>
                {group.values.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      ) : null}
      {compact ? (
        <label>
          Sort by
          <select
            aria-label="Sort by"
            value={`${sort.key}:${sort.direction}`}
            onChange={(event) => {
              const [key, direction] = event.target.value.split(":");
              const match = JOURNAL_SORT_KEYS.find((entry) => entry === key);
              if (match === undefined) return;
              onSort({
                key: match,
                direction: direction === "desc" ? "desc" : "asc",
              });
            }}
          >
            {JOURNAL_SORT_KEYS.flatMap((key) =>
              (["desc", "asc"] as const).map((direction) => (
                <option
                  key={`${key}:${direction}`}
                  value={`${key}:${direction}`}
                >
                  {SORT_LABEL[key]} ·{" "}
                  {direction === "desc" ? "descending" : "ascending"}
                </option>
              )),
            )}
          </select>
        </label>
      ) : null}
    </>
  );
  return (
    <>
      {compact ? (
        <>
          <div className="filter-bar">{search}</div>
          <details className="filter-more" open={active > 0}>
            <summary>
              Filters and sort{active > 0 ? ` (${active} on)` : ""}
            </summary>
            <div className="filter-bar">{more}</div>
          </details>
        </>
      ) : (
        <div className="filter-bar">
          {search}
          {more}
        </div>
      )}
      <div className="filter-bar-footer">
        {hasJournalFilterInput(view) ? (
          <button
            type="button"
            onClick={() => onChange({ ...CLEARED_JOURNAL_FILTERS })}
          >
            Clear filters
          </button>
        ) : null}
        <p className="muted toolbar-count" role="status">
          {updating ? "Updating results…" : countText(total, filtered)}
        </p>
      </div>
    </>
  );
}
