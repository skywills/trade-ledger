import type { ReactNode } from "react";
import type { AnalyticsResponse } from "../../shared/analytics.js";
import { Link } from "../navigation.js";
import { detailHref } from "./query.js";

const BASIS_RECONCILED_HELP =
  "Basis-reconciled: matched opening costs reconcile to the broker total; rounding adjustments are retained.";
const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

interface Notice {
  key: string;
  /** Warnings change what the totals mean; notes only explain provenance. */
  warning: boolean;
  body: ReactNode;
}

function notices(data: AnalyticsResponse): Notice[] {
  const q = data.quality;
  const strategy = data.filters.unit === "strategy";
  const closed = strategy
    ? "closed strategy components"
    : "completed lifecycles";
  const units = strategy ? "strategy components" : "lifecycles";
  const scoped = (scope: string) =>
    detailHref(data, { kind: "strategies", scope });
  const all: (Notice | false)[] = [
    data.performance.missing > 0 && {
      key: "missing",
      warning: true,
      body: (
        <>
          {data.performance.missing} {closed} have unavailable P&amp;L. Totals
          show the available subtotal.
        </>
      ),
    },
    q.undatedClosed > 0 && {
      key: "undated",
      warning: true,
      body: (
        <>
          <Link to={scoped("undated-closed")}>
            {q.undatedClosed} {closed} with unknown dates
          </Link>{" "}
          · excluded from period totals
        </>
      ),
    },
    q.unresolved > 0 && {
      key: "unresolved",
      warning: true,
      body: (
        <>
          <Link to={scoped("unresolved")}>
            {q.unresolved} unresolved {units}
          </Link>{" "}
          · excluded from closed-trade performance
        </>
      ),
    },
    q.estimatedClosed > 0 && {
      key: "estimated",
      warning: true,
      body: (
        <Link to={scoped("estimated-closed")}>
          {q.estimatedClosed} {closed} include estimated broker P&amp;L
        </Link>
      ),
    },
    q.excludedUnallocated > 0 && {
      key: "unallocated",
      warning: true,
      body: (
        <>
          {q.excludedUnallocated} unallocated executions excluded by strategy
          filters
        </>
      ),
    },
    q.basisReconciledClosed > 0 && {
      key: "basis-reconciled",
      warning: false,
      body: (
        <>
          <Link to={scoped("basis-reconciled-closed")}>
            {q.basisReconciledClosed} {closed} use broker P&amp;L{" "}
            <abbr title={BASIS_RECONCILED_HELP}>matched to opening costs</abbr>
          </Link>{" "}
          · the broker total is kept; rounding adjustments are retained
        </>
      ),
    },
  ];
  return all.filter((notice): notice is Notice => notice !== false);
}

/**
 * One compact line that says how many data quality issues affect the
 * figures, with the detail behind a disclosure so it never pushes the KPIs
 * off the first screen.
 */
export function DataQuality({ data }: { data: AnalyticsResponse }) {
  const items = notices(data);
  if (!items.length) return null;
  const warnings = items.filter((item) => item.warning).length;
  const notes = items.length - warnings;
  return (
    <details
      className={`dashboard-quality${warnings ? " dashboard-quality-warning" : ""}`}
    >
      <summary>
        <strong>
          {warnings
            ? plural(warnings, "data quality issue")
            : plural(notes, "data note")}
        </strong>
        <span className="dashboard-quality-hint">
          {warnings
            ? `${warnings === 1 ? "affects" : "affect"} these figures${notes ? ` · ${plural(notes, "note")}` : ""}`
            : "about how these figures were calculated"}
          {" · details"}
        </span>
      </summary>
      {(
        [
          ["Data quality", true],
          ["P&L attribution", false],
        ] as const
      ).map(([label, warning]) =>
        items.some((item) => item.warning === warning) ? (
          <ul key={label} aria-label={label}>
            {items
              .filter((item) => item.warning === warning)
              .map((item) => (
                <li key={item.key}>{item.body}</li>
              ))}
          </ul>
        ) : null,
      )}
    </details>
  );
}
