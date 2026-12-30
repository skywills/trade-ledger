import { Decimal } from "decimal.js";
import { useId, useState } from "react";
import type { GroupRow } from "../../shared/analytics.js";
import { formatMoney } from "../../shared/money.js";
import { TableScroll } from "../components.js";
import { rate } from "./KpiCards.js";

const HEADLINE_ROWS = 10;
/**
 * Keys of the `limit` best and `limit` worst rows by P&L, or `null` when the
 * table is short enough to show whole. Rows without a P&L are not headline
 * rows; they appear once the table is expanded.
 */
export function headlineKeys(
  rows: readonly GroupRow[],
  limit = HEADLINE_ROWS,
): Set<string> | null {
  if (rows.length <= limit * 2) return null;
  const ranked = rows
    .filter((row) => row.pnl !== null)
    .sort(
      (a, b) =>
        new Decimal(b.pnl ?? 0).cmp(a.pnl ?? 0) || a.key.localeCompare(b.key),
    );
  return new Set(
    [...ranked.slice(0, limit), ...ranked.slice(-limit)].map((row) => row.key),
  );
}
export function BreakdownTable({
  rows,
  currency,
  onSelect,
  title,
  formatLabel = (label) => label,
}: {
  rows: readonly GroupRow[];
  currency: string;
  onSelect?: ((key: string) => void) | undefined;
  title: string;
  /** Maps a group's raw label to display text; sorting follows the display. */
  formatLabel?: ((label: string) => string) | undefined;
}) {
  const [sort, setSort] = useState<"pnl" | "closed" | "label">("pnl");
  const [asc, setAsc] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const tableId = useId();
  const headline = headlineKeys(rows);
  const sorted = [...rows].sort((a, b) => {
    if (sort === "pnl" && (a.pnl === null || b.pnl === null))
      return a.pnl === null ? (b.pnl === null ? 0 : 1) : -1;
    const c =
      sort === "pnl"
        ? new Decimal(a.pnl ?? 0).cmp(b.pnl ?? 0)
        : sort === "closed"
          ? a.closed - b.closed
          : formatLabel(a.label).localeCompare(formatLabel(b.label));
    return (asc ? c : -c) || a.key.localeCompare(b.key);
  });
  const visible =
    headline && !showAll ? sorted.filter((r) => headline.has(r.key)) : sorted;
  return (
    <article className="dashboard-panel dashboard-breakdown">
      <div className="dashboard-panel-heading">
        <h3>{title}</h3>
        <span className="dashboard-unit">{currency}</span>
      </div>
      <TableScroll label={`${title} scroll`}>
        <table aria-label={title} id={tableId}>
          <thead>
            <tr>
              {(
                [
                  ["label", "Group"],
                  ["pnl", "P&L"],
                  ["closed", "Trades"],
                ] as const
              ).map(([key, label]) => (
                <th
                  key={key}
                  aria-sort={
                    sort === key ? (asc ? "ascending" : "descending") : "none"
                  }
                >
                  <button
                    type="button"
                    className="dashboard-sort"
                    onClick={() => {
                      if (sort === key) setAsc((v) => !v);
                      else {
                        setSort(key);
                        setAsc(false);
                      }
                    }}
                  >
                    {label} <span aria-hidden="true">↕</span>
                  </button>
                </th>
              ))}
              <th>Win rate</th>
              <th>Coverage</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.key}>
                <td>
                  {onSelect ? (
                    <button
                      type="button"
                      className="dashboard-text-button"
                      onClick={() => onSelect(r.key)}
                    >
                      {formatLabel(r.label)}
                    </button>
                  ) : (
                    formatLabel(r.label)
                  )}
                </td>
                <td
                  className={
                    r.pnl?.startsWith("-")
                      ? "dashboard-loss"
                      : "dashboard-profit"
                  }
                >
                  {formatMoney(r.pnl, currency)}
                </td>
                <td>{r.closed}</td>
                <td>{rate(r.winRatePct)}</td>
                <td>
                  {r.eligible} / {r.closed}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      {headline && (
        <div className="dashboard-breakdown-more">
          <span className="dashboard-muted" aria-live="polite">
            {showAll
              ? `Showing all ${rows.length}.`
              : `Showing the ${HEADLINE_ROWS} best and ${HEADLINE_ROWS} worst of ${rows.length} by P&L.`}
          </span>
          <button
            type="button"
            className="dashboard-text-button"
            aria-expanded={showAll}
            aria-controls={tableId}
            onClick={() => setShowAll((all) => !all)}
          >
            {showAll ? "Show fewer" : `Show all ${rows.length}`}
            <span className="sr-only"> in {title}</span>
          </button>
        </div>
      )}
      {!rows.length && (
        <p className="dashboard-muted">No closed trades match these filters.</p>
      )}
    </article>
  );
}
