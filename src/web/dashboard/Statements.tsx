import type { AnalyticsResponse } from "../../shared/analytics.js";
import { formatMoney } from "../../shared/money.js";
import { NavReport } from "../../shared/nav.js";
import { ErrorPanel, Loading } from "../components.js";
import { Link } from "../navigation.js";
import { queryString, useResource } from "./api.js";
export function Statements({ data }: { data: AnalyticsResponse }) {
  const { account } = data.filters;
  const remote = useResource(
    "/api/insights/nav?" +
      queryString({ expectedBuildId: data.buildId, account }),
    NavReport,
  );
  const r = remote.data;
  return (
    <details className="dashboard-panel weekly-panel">
      <summary>Account statements</summary>
      <section aria-label="Account NAV">
        <p>
          Change in net asset value · {account ?? "All accounts"} · All imported
          statement periods. Each row uses its reported currency independently
          of the trade filters.
        </p>
        {remote.error ? (
          <ErrorPanel message={remote.error.message} onRetry={remote.reload} />
        ) : !r || remote.refreshing ? (
          <Loading label="Reading statements…" />
        ) : (
          <>
            {!r.rows.length && (
              <p>
                No matching NAV statements. Add Change in NAV to a Flex CSV with
                account, dates, starting and ending values, then{" "}
                <Link to="/imports">import it</Link> and rebuild.
              </p>
            )}
            {r.invalid > 0 && (
              <details>
                <summary>
                  {r.invalid} invalid statement rows excluded across imports
                </summary>
                <ul>
                  {r.rejected.map((row) => (
                    <li key={`${row.importId}:${row.rowNumber}`}>
                      {row.reason} ·{" "}
                      <Link
                        to={`/imports?import=${encodeURIComponent(row.importId)}&row=${row.rowNumber}`}
                      >
                        Source row {row.rowNumber}
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {r.duplicates > 0 && <p>{r.duplicates} duplicate rows excluded.</p>}
            {r.rows.map((row) => {
              const money = (v: string | null) =>
                row.currency ? formatMoney(v, row.currency) : (v ?? "—");
              return (
                <article key={`${row.importId}:${row.rowNumber}`}>
                  <h4>
                    {row.account} {row.model} ·{" "}
                    {row.currency ?? "Currency unknown"} · {row.from} — {row.to}
                  </h4>
                  {row.overlap && (
                    <p className="dashboard-warning">
                      Overlapping periods. Compare individually.
                    </p>
                  )}
                  <dl className="weekly-controls">
                    {[
                      ["Opening NAV", money(row.opening)],
                      ["Closing NAV", money(row.closing)],
                      ["Change", money(row.change)],
                      ["Net deposits / withdrawals", money(row.flows)],
                      ["Broker TWR", row.twr === null ? "—" : `${row.twr}%`],
                      ["Unexplained change", money(row.residual)],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <details>
                    <summary>Statement components</summary>
                    <p>
                      Unexplained change is the NAV change less net flows and
                      the reported components below. Missing fields can cause a
                      difference. No return is inferred.
                    </p>
                    {row.components.map((c) => (
                      <p key={c.name}>
                        {c.name} · {money(c.value)}
                      </p>
                    ))}
                    <Link
                      to={
                        "/imports?import=" +
                        encodeURIComponent(row.importId) +
                        "&row=" +
                        row.rowNumber
                      }
                    >
                      Source row {row.rowNumber}
                    </Link>
                  </details>
                </article>
              );
            })}
          </>
        )}
      </section>
    </details>
  );
}
