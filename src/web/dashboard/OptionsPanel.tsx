import { type ReactNode, useState } from "react";
import { formatMoney } from "../../shared/money.js";
import type { OptionAnalytics } from "../../shared/options.js";
import { TableScroll } from "../components.js";
import { Link } from "../navigation.js";
import { rate } from "./KpiCards.js";
import { SellerMetrics } from "./SellerMetrics.js";

function OptionTable<T>({
  rows,
  title,
  unit,
  note,
  headers,
  empty,
  children,
}: {
  title: string;
  unit: string;
  note: ReactNode;
  headers: string[];
  empty: string;
  rows: T[];
  children: (row: T) => ReactNode;
}) {
  const [current, setCurrent] = useState(1);
  const pages = Math.ceil(rows.length / 25);
  const page = Math.min(current, pages);
  return (
    <article className="dashboard-panel">
      <div className="dashboard-panel-heading">
        <h3>{title}</h3>
        <span className="dashboard-unit">{unit}</span>
      </div>
      <p className="dashboard-muted">{note}</p>
      {rows.length ? (
        <TableScroll label={`${title} scroll`}>
          <table aria-label={title}>
            <thead>
              <tr>
                {headers.map((h) => (
                  <th scope="col" key={h}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice((page - 1) * 25, page * 25).map(children)}
            </tbody>
          </table>
        </TableScroll>
      ) : (
        <p>{empty}</p>
      )}
      {pages > 1 && (
        <nav aria-label={`${title} pages`} className="dashboard-pagination">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => setCurrent(page - 1)}
          >
            Previous page
          </button>
          <span aria-live="polite">
            Page {page} of {pages}
          </span>
          <button
            type="button"
            disabled={page >= pages}
            onClick={() => setCurrent(page + 1)}
          >
            Next page
          </button>
        </nav>
      )}
    </article>
  );
}

const right = (value: string | null) =>
  value === "P" ? "Put" : value === "C" ? "Call" : "Unknown";

export function OptionsPanel({
  data,
  currency,
}: {
  data: OptionAnalytics;
  currency: string;
}) {
  const money = (value: string | null) => formatMoney(value, currency);
  return (
    <>
      {data.seller && <SellerMetrics data={data.seller} currency={currency} />}
      <OptionTable
        title="Option premium income"
        rows={data.premiums}
        unit={currency}
        note={
          <>
            Short sales and buybacks use signed net cash on each trade date.
            Cash flow can include open positions and differs from realized
            P&amp;L.
            {data.ambiguousTrades > 0 && (
              <strong>
                {" "}
                Excluded {data.ambiguousTrades} trades with mixed or unknown
                actions.
              </strong>
            )}
          </>
        }
        headers={[
          "Account",
          "Underlying",
          "Type",
          "Contracts sold",
          "Opening cash",
          "Buyback cash",
          "Net premium",
        ]}
        empty="No short option trades in this period."
      >
        {(row) => (
          <tr key={JSON.stringify([row.account, row.underlying, row.right])}>
            <td>{row.account}</td>
            <td>{row.underlying}</td>
            <td>{right(row.right)}</td>
            <td>{row.contractsSold}</td>
            <td>{money(row.openingCash)}</td>
            <td>{money(row.buybackCash)}</td>
            <td>
              <strong>{money(row.netCash)}</strong>
            </td>
          </tr>
        )}
      </OptionTable>
      <OptionTable
        title="Assignments"
        rows={data.assignments}
        unit={currency}
        note="Each row represents an option execution marked as assigned. Stock delivery rows and exercises are excluded."
        headers={[
          "Date",
          "Account",
          "Underlying",
          "Type",
          "Strike",
          "Expiry",
          "Contracts",
          "Evidence",
        ]}
        empty="No option assignments in this period."
      >
        {(row) => (
          <tr key={row.executionKey}>
            <td>{row.date}</td>
            <td>{row.account}</td>
            <td>{row.underlying}</td>
            <td>{right(row.right)}</td>
            <td>{row.strike ?? "Unavailable"}</td>
            <td>{row.expiry ?? "Unavailable"}</td>
            <td>{row.contracts}</td>
            <td>
              {row.source ? (
                <Link
                  to={`/imports?import=${encodeURIComponent(row.source.importId)}&row=${row.source.rowNumber}`}
                >
                  View source
                </Link>
              ) : (
                "Unavailable"
              )}
            </td>
          </tr>
        )}
      </OptionTable>
      <OptionTable
        title="Wheel performance"
        rows={data.wheels ?? []}
        unit={currency}
        note="Named campaigns take precedence. Detected sequences require a short put assignment, linked shares and a later covered call in one lifecycle. P&L and win rate use available results for period closes. Open counts reflect current positions."
        headers={[
          "Account",
          "Underlying",
          "Campaign",
          "Open now",
          "Closed",
          "With P&L",
          "Win rate",
          "Closed P&L",
        ]}
        empty={
          data.wheels === null
            ? "Select lifecycle mode to view Wheel performance."
            : "No matching campaigns or detected sequences."
        }
      >
        {(row) => (
          <tr
            key={JSON.stringify([row.account, row.underlying, row.campaignId])}
          >
            <td>{row.account}</td>
            <td>{row.underlying}</td>
            <td>{row.campaign ?? "Detected"}</td>
            <td>{row.open}</td>
            <td>{row.closed}</td>
            <td>
              {row.eligible} / {row.closed}
            </td>
            <td>{rate(row.winRatePct)}</td>
            <td>
              <strong>{money(row.pnl)}</strong>
            </td>
          </tr>
        )}
      </OptionTable>
    </>
  );
}
