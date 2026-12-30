import type { SortKey, SortState } from "../../shared/journal-view.js";
import { formatMoney } from "../../shared/money.js";
import { NO_TRADE_TAGS } from "../../shared/trade-tags.js";
import type { Strategy } from "../api.js";
import { pnlClass, TableScroll } from "../components.js";
import { enumLabel } from "../labels.js";
import { Link } from "../navigation.js";
import type { JournalRow } from "./api.js";
import { SORT_LABEL, STATUS_LABEL } from "./JournalFilterBar.js";

const STATUS_BADGE: Record<Strategy["status"], string> = {
  open: "badge-accent",
  partially_closed: "badge-warn",
  closed: "",
  unresolved: "badge-danger",
};

function positionsText(strategy: Strategy): string {
  if (strategy.positions.length === 0) return "—";
  return strategy.positions.map((entry) => entry.quantity).join(", ");
}

function amount(value: string | null, currency: string): string {
  return `${formatMoney(value, currency)} ${currency}`;
}

function StatusBadge({ status }: { status: Strategy["status"] }) {
  return (
    <span className={`badge ${STATUS_BADGE[status]}`}>
      {STATUS_LABEL[status]}
    </span>
  );
}

function CompletenessBadge({ complete }: { complete: boolean }) {
  return (
    <span className={`badge ${complete ? "badge-success" : "badge-warn"}`}>
      {complete ? "Complete" : "Incomplete"}
    </span>
  );
}

/** Why an unresolved row needs attention, shown under its name. */
function ReviewReason({ row }: { row: JournalRow }) {
  if (row.reviewReason === null) return null;
  return (
    <span className="journal-review-reason" data-testid="journal-review-reason">
      Needs review: {row.reviewReason}
    </span>
  );
}

const TAG_CHIP_KINDS = [
  ["Setup", "journal-tag-setup"],
  ["Mistake", "journal-tag-mistake"],
  ["Tag", "journal-tag"],
] as const;

/** The trader's setup, mistake categories and tags, shown under the name. */
function TagChips({ row }: { row: JournalRow }) {
  // A response from an older server carries no labels at all.
  const tags = row.tags ?? NO_TRADE_TAGS;
  const groups = [
    tags.setup === null ? [] : [tags.setup],
    tags.mistakes,
    tags.tags,
  ];
  if (groups.every((group) => group.length === 0)) return null;
  return (
    <span className="journal-tags" data-testid="journal-tags">
      {groups.flatMap((values, index) => {
        const [kind, className] = TAG_CHIP_KINDS[index] ?? TAG_CHIP_KINDS[2];
        return values.map((value) => (
          <span key={`${kind}:${value}`} className={`badge ${className}`}>
            <span className="sr-only">{kind}: </span>
            {value}
          </span>
        ));
      })}
    </span>
  );
}

function SortHeader({
  column,
  sort,
  onSort,
}: {
  column: SortKey;
  sort: SortState;
  onSort: (column: SortKey) => void;
}) {
  const active = sort.key === column ? sort.direction : null;
  const ariaSort =
    active === "asc" ? "ascending" : active === "desc" ? "descending" : "none";
  return (
    <th aria-sort={ariaSort}>
      <button
        type="button"
        className="sort-button"
        onClick={() => onSort(column)}
      >
        {SORT_LABEL[column]}
        <span aria-hidden="true" className="sort-indicator">
          {active === "asc" ? "▲" : active === "desc" ? "▼" : "↕"}
        </span>
      </button>
    </th>
  );
}

interface RowsProps {
  rows: readonly JournalRow[];
  /** Target of a row's detail link. */
  strategyHref: (id: string) => string;
}

/**
 * The journal table. Every monetary value is rendered from the server's
 * string with `formatMoney`, and a null amount shows `Unavailable`. There is
 * intentionally no summed P/L across currencies.
 */
export function JournalTable({
  rows,
  strategyHref,
  sort,
  onSort,
}: RowsProps & { sort: SortState; onSort: (column: SortKey) => void }) {
  const header = (column: SortKey) => (
    <SortHeader column={column} sort={sort} onSort={onSort} />
  );
  return (
    <TableScroll label="Journal table">
      <table aria-label="Journal">
        <thead>
          <tr>
            {header("description")}
            <th>Type</th>
            {header("status")}
            {header("brokerPnl")}
            {header("openingDate")}
            {header("closeDate")}
            {header("expiry")}
            <th>Year</th>
            <th>Quantity / remaining</th>
            {header("openingAmount")}
            {header("reconstructedPnl")}
            <th>Completeness</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((strategy) => (
            <tr key={strategy.id}>
              <td data-column="description">
                <Link to={strategyHref(strategy.id)}>
                  {strategy.description}
                </Link>
                <ReviewReason row={strategy} />
                <TagChips row={strategy} />
              </td>
              <td data-column="type">{enumLabel(strategy.type)}</td>
              <td data-column="status">
                <StatusBadge status={strategy.status} />
              </td>
              <td
                data-column="brokerPnl"
                className={pnlClass(strategy.brokerPnl)}
              >
                {amount(strategy.brokerPnl, strategy.currency)}
              </td>
              <td data-column="openDate">{strategy.openingDate ?? "—"}</td>
              <td data-column="closeDate">{strategy.closeDate ?? "—"}</td>
              <td data-column="expiry">{strategy.expiry ?? "—"}</td>
              <td data-column="year">{strategy.expiryYear ?? "—"}</td>
              <td data-column="quantity">{positionsText(strategy)}</td>
              <td data-column="debitCredit">
                {amount(strategy.openingAmount, strategy.currency)}
              </td>
              <td
                data-column="reconstructedPnl"
                className={pnlClass(strategy.reconstructedPnl)}
              >
                {amount(strategy.reconstructedPnl, strategy.currency)}
              </td>
              <td data-column="completeness">
                <CompletenessBadge complete={strategy.complete} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

function datesText(strategy: Strategy): string {
  const opened = `Opened ${strategy.openingDate ?? "—"}`;
  return strategy.closeDate === null
    ? opened
    : `${opened} · Closed ${strategy.closeDate}`;
}

/**
 * Phone layout: one stacked card per strategy. Name, status, dates and broker
 * P/L lead; the remaining columns sit in a compact definition list, so
 * nothing scrolls sideways.
 */
export function JournalCards({ rows, strategyHref }: RowsProps) {
  return (
    <ul className="journal-cards" aria-label="Journal">
      {rows.map((strategy) => (
        <li key={strategy.id} className="card journal-card">
          <div className="journal-card-head">
            <span data-column="description">
              <Link to={strategyHref(strategy.id)}>{strategy.description}</Link>
              <ReviewReason row={strategy} />
              <TagChips row={strategy} />
            </span>
            <span data-column="status">
              <StatusBadge status={strategy.status} />
            </span>
          </div>
          <p className="journal-card-pnl">
            <span className="muted">Broker realized P/L</span>
            <strong
              data-column="brokerPnl"
              className={pnlClass(strategy.brokerPnl)}
            >
              {amount(strategy.brokerPnl, strategy.currency)}
            </strong>
          </p>
          <p className="journal-card-dates muted">{datesText(strategy)}</p>
          <dl>
            <dt>Type</dt>
            <dd data-column="type">{enumLabel(strategy.type)}</dd>
            <dt>Expiry</dt>
            <dd data-column="expiry">{strategy.expiry ?? "—"}</dd>
            <dt>Quantity / remaining</dt>
            <dd data-column="quantity">{positionsText(strategy)}</dd>
            <dt>Debit / credit</dt>
            <dd data-column="debitCredit">
              {amount(strategy.openingAmount, strategy.currency)}
            </dd>
            <dt>Reconstructed P/L</dt>
            <dd
              data-column="reconstructedPnl"
              className={pnlClass(strategy.reconstructedPnl)}
            >
              {amount(strategy.reconstructedPnl, strategy.currency)}
            </dd>
            <dt>Completeness</dt>
            <dd data-column="completeness">
              <CompletenessBadge complete={strategy.complete} />
            </dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}
