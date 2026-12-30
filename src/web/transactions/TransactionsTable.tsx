import { underlyingSymbol } from "../../shared/symbols.js";
import type { Execution } from "../api.js";
import { Money, TableScroll } from "../components.js";
import { assetClassLabel, enumLabel } from "../labels.js";
import { Link } from "../navigation.js";
import { formatTradeTime } from "./format.js";
import {
  type TransactionSort,
  type TransactionSortKey,
  toggleTransactionSort,
} from "./query.js";
import { SORT_LABEL } from "./TransactionFilters.js";

/** Net cash is stored as text; an absent amount must not render as zero. */
function netCash(execution: Execution): string | null {
  return execution.netCash === "" ? null : execution.netCash;
}

export function SourceLink({ execution }: { execution: Execution }) {
  const source = execution.sources[0];
  if (!source) return <>—</>;
  return (
    <Link
      aria-label={`View source for ${execution.instrument.symbol}, ${execution.date}, row ${source.rowNumber}, import ${source.importId.slice(0, 8)}`}
      to={`/imports?import=${encodeURIComponent(source.importId)}&row=${source.rowNumber}`}
    >
      View source
    </Link>
  );
}

function TradeTime({ execution }: { execution: Execution }) {
  return (
    <time dateTime={execution.rawDateTime} title={execution.rawDateTime}>
      {formatTradeTime(execution.rawDateTime || execution.date)}
    </time>
  );
}

function SortHeader({
  column,
  sort,
  numeric = false,
  onSort,
}: {
  column: TransactionSortKey;
  sort: TransactionSort;
  numeric?: boolean;
  onSort: (next: TransactionSort) => void;
}) {
  const active = sort.key === column ? sort.direction : null;
  const ariaSort =
    active === "asc" ? "ascending" : active === "desc" ? "descending" : "none";
  return (
    <th aria-sort={ariaSort} className={numeric ? "ledger-number" : undefined}>
      <button
        type="button"
        className="sort-button"
        onClick={() => onSort(toggleTransactionSort(sort, column))}
      >
        {SORT_LABEL[column]}
        <span aria-hidden="true" className="sort-indicator">
          {active === "asc" ? "▲" : active === "desc" ? "▼" : "↕"}
        </span>
      </button>
    </th>
  );
}

/** Stacked card for one execution on a phone-sized viewport. */
export function CompactTransaction({ execution: e }: { execution: Execution }) {
  return (
    <li className="card">
      <div>
        <strong>{e.instrument.symbol}</strong> · {enumLabel(e.action)} ·{" "}
        <TradeTime execution={e} />
      </div>
      {e.instrument.expiry && (
        <div className="muted">
          {e.instrument.expiry} · {e.instrument.strike} {e.instrument.putCall}
        </div>
      )}
      <div>
        Net cash{" "}
        <strong>
          <Money value={netCash(e)} currency={e.currency} /> {e.currency}
        </strong>
      </div>
      <SourceLink execution={e} />
      <details>
        <summary>Trade details</summary>
        <p>
          {underlyingSymbol(e.instrument)} ·{" "}
          {assetClassLabel(e.instrument.assetClass)} · {enumLabel(e.event)}
        </p>
        <p>
          Quantity {e.quantity} · Price {e.price ?? "—"} {e.currency}
        </p>
        <p>
          Commission <Money value={e.commission} currency={e.currency} />
        </p>
        <p>
          Broker P/L <Money value={e.brokerPnl} currency={e.currency} />
        </p>
      </details>
    </li>
  );
}

/** The full ledger table. Sorting is requested from the server via `onSort`. */
export function TransactionsTable({
  executions,
  sort,
  onSort,
}: {
  executions: readonly Execution[];
  sort: TransactionSort;
  onSort: (next: TransactionSort) => void;
}) {
  return (
    <TableScroll label="Transactions table">
      <table aria-label="Transactions">
        <thead>
          <tr>
            <SortHeader column="date" sort={sort} onSort={onSort} />
            <SortHeader column="symbol" sort={sort} onSort={onSort} />
            <th>Underlying</th>
            <th>Asset class</th>
            <th>Action</th>
            <th>Event</th>
            <SortHeader column="quantity" sort={sort} onSort={onSort} numeric />
            <th className="ledger-number">Price</th>
            <th>Currency</th>
            <SortHeader column="amount" sort={sort} onSort={onSort} numeric />
            <SortHeader
              column="commission"
              sort={sort}
              onSort={onSort}
              numeric
            />
            <th className="ledger-number">Broker P/L</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {executions.map((execution) => (
            <tr key={execution.key}>
              <td>
                <TradeTime execution={execution} />
              </td>
              <td>{execution.instrument.symbol}</td>
              <td>{underlyingSymbol(execution.instrument)}</td>
              <td>{assetClassLabel(execution.instrument.assetClass)}</td>
              <td>{enumLabel(execution.action)}</td>
              <td>{enumLabel(execution.event)}</td>
              <td className="ledger-number">{execution.quantity}</td>
              <td className="ledger-number">{execution.price ?? "—"}</td>
              <td>{execution.currency}</td>
              <td className="ledger-number">
                <Money
                  value={netCash(execution)}
                  currency={execution.currency}
                />
              </td>
              <td className="ledger-number" data-column="commission">
                <Money
                  value={execution.commission}
                  currency={execution.currency}
                />
              </td>
              <td className="ledger-number">
                <Money
                  value={execution.brokerPnl}
                  currency={execution.currency}
                />
              </td>
              <td>
                <SourceLink execution={execution} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}
