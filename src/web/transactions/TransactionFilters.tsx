import { formatCount } from "../../shared/money.js";
import { assetClassLabel, enumLabel } from "../labels.js";
import {
  ACTIONS,
  hasTransactionFilters,
  TRANSACTION_SORT_KEYS,
  type TransactionSort,
  type TransactionSortKey,
  type TransactionsView,
} from "./query.js";

const SIDE_LABEL: Record<string, string> = { buy: "Buy", sell: "Sell" };

export const SORT_LABEL: Record<TransactionSortKey, string> = {
  date: "Date",
  symbol: "Symbol",
  quantity: "Quantity",
  amount: "Net cash",
  commission: "Commission",
};

const MORE_FILTER_KEYS = [
  "from",
  "to",
  "assetClass",
  "side",
  "action",
] as const;

/** Keeps a value from the URL selectable even when the ledger no longer has it. */
function withCurrent(options: readonly string[], current: string): string[] {
  return current === "" || options.includes(current)
    ? [...options]
    : [...options, current];
}

function countText(total: number, filtered: boolean): string {
  const noun = total === 1 ? "transaction" : "transactions";
  return `${formatCount(total)} ${filtered ? "matching " : ""}${noun}`;
}

/**
 * Search, filters and result count for the ledger. Every control writes to the
 * query string through `onChange`, so Back and refresh keep the view.
 */
export function TransactionFilters({
  view,
  assetClasses,
  total,
  updating,
  compact,
  onChange,
  onSort,
}: {
  view: TransactionsView;
  assetClasses: readonly string[];
  total: number;
  updating: boolean;
  /**
   * Phone layout: only the search stays in view, the other filters fold into
   * a disclosure, and a sort menu stands in for the missing column headers.
   */
  compact: boolean;
  onChange: (changes: Record<string, string>, replace?: boolean) => void;
  onSort: (sort: TransactionSort) => void;
}) {
  const filtered = hasTransactionFilters(view);
  const active = MORE_FILTER_KEYS.filter((key) => view[key] !== "").length;
  const search = (
    <label className="filter-search">
      Search
      <input
        type="search"
        aria-label="Search transactions"
        placeholder="Symbol or underlying"
        value={view.q}
        onChange={(event) => onChange({ q: event.target.value }, true)}
      />
    </label>
  );
  const more = (
    <>
      <label>
        From
        <input
          type="date"
          aria-label="From date"
          value={view.from}
          max={view.to || undefined}
          onChange={(event) => onChange({ from: event.target.value })}
        />
      </label>
      <label>
        To
        <input
          type="date"
          aria-label="To date"
          value={view.to}
          min={view.from || undefined}
          onChange={(event) => onChange({ to: event.target.value })}
        />
      </label>
      <label>
        Asset class
        <select
          aria-label="Asset class"
          value={view.assetClass}
          onChange={(event) => onChange({ assetClass: event.target.value })}
        >
          <option value="">All asset classes</option>
          {withCurrent(assetClasses, view.assetClass).map((code) => (
            <option key={code} value={code}>
              {assetClassLabel(code)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Side
        <select
          aria-label="Side"
          value={view.side}
          onChange={(event) => onChange({ side: event.target.value })}
        >
          <option value="">Buys and sells</option>
          {Object.entries(SIDE_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Action
        <select
          aria-label="Action"
          value={view.action}
          onChange={(event) => onChange({ action: event.target.value })}
        >
          <option value="">Opens and closes</option>
          {ACTIONS.map((value) => (
            <option key={value} value={value}>
              {enumLabel(value)}
            </option>
          ))}
        </select>
      </label>
      {compact ? (
        <label>
          Sort by
          <select
            aria-label="Sort by"
            value={`${view.sort.key}:${view.sort.direction}`}
            onChange={(event) => {
              const [key, direction] = event.target.value.split(":");
              onSort({
                key: key as TransactionSortKey,
                direction: direction === "asc" ? "asc" : "desc",
              });
            }}
          >
            {TRANSACTION_SORT_KEYS.flatMap((key) =>
              (["desc", "asc"] as const).map((direction) => (
                <option
                  key={`${key}:${direction}`}
                  value={`${key}:${direction}`}
                >
                  {SORT_LABEL[key]} · {sortDirectionLabel(key, direction)}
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
        {filtered ? (
          <button
            type="button"
            onClick={() =>
              onChange({
                q: "",
                from: "",
                to: "",
                assetClass: "",
                side: "",
                action: "",
              })
            }
          >
            Clear filters
          </button>
        ) : null}
        <p
          className="muted toolbar-count"
          role="status"
          data-testid="transactions-count"
        >
          {updating ? "Updating results…" : countText(total, filtered)}
        </p>
      </div>
    </>
  );
}

function sortDirectionLabel(
  key: TransactionSortKey,
  direction: "asc" | "desc",
): string {
  if (key === "date")
    return direction === "desc" ? "newest first" : "oldest first";
  if (key === "symbol") return direction === "asc" ? "A to Z" : "Z to A";
  return direction === "desc" ? "largest first" : "smallest first";
}
