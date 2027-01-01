import { useState } from "react";
import type { AnalyticsResponse } from "../../shared/analytics.js";
import { formatMoney } from "../../shared/money.js";
import { PositionCheck } from "../../shared/position-check.js";
import { ErrorPanel, Loading, TableScroll } from "../components.js";
import { Link } from "../navigation.js";
import { queryString, useResource } from "./api.js";

function source(importId: string, row: number) {
  return (
    <Link to={`/imports?import=${encodeURIComponent(importId)}&row=${row}`}>
      Row {row}
    </Link>
  );
}
function Results({
  report,
  buildId,
}: {
  report: PositionCheck;
  buildId: string;
}) {
  const [idx, setIdx] = useState(0);
  const [exceptions, setExceptions] = useState(false);
  const [limit, setLimit] = useState(25);
  const s = report.statements[idx];
  const matched = s?.rows.filter((r) => r.status === "Matched").length ?? 0;
  const rows =
    s?.rows.filter((r) => !exceptions || r.status !== "Matched") ?? [];
  return (
    <>
      {report.rejected.length > 0 && (
        <details>
          <summary>{report.rejected.length} excluded statement rows</summary>
          <ul>
            {report.rejected.map((r) => (
              <li key={r.importId + r.rowNumber}>
                {r.reason} · {source(r.importId, r.rowNumber)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {report.unresolved > 0 && (
        <p role="alert">
          {report.unresolved} journal quantities lack reliable attribution.
        </p>
      )}
      {!s ? (
        <p>
          No comparable statements. Include Open Positions at summary level in
          your <Link to="/imports">Flex CSV import</Link> with account, report
          date, currency, asset class, Conid and quantity, then rebuild.
        </p>
      ) : (
        <>
          <div className="weekly-controls">
            <label>
              Statement
              <select
                value={idx}
                onChange={(e) => {
                  setIdx(Number(e.target.value));
                  setLimit(25);
                  setExceptions(false);
                }}
              >
                {report.statements.map((item, i) => (
                  <option
                    key={JSON.stringify([
                      item.importId,
                      item.account,
                      item.date,
                      item.currency,
                    ])}
                    value={i}
                  >
                    {item.date} · {item.account} · {item.currency} ·{" "}
                    {item.importId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p>
            Last journal trade for {s.account} · {s.latest ?? "Unavailable"} ·{" "}
            <Link to={`/imports?import=${encodeURIComponent(s.importId)}`}>
              View import
            </Link>
          </p>
          {s.sourceAccount && (
            <p>
              Positions imported from {s.sourceAccount} for {s.account}. The
              original trade history is unchanged.
            </p>
          )}
          <Valuations statement={s} report={report} />
          {s.blocked ? (
            <p role="alert">
              Later trades exist. Use a statement dated {s.latest} or later to
              compare current holdings.
            </p>
          ) : (
            <>
              <div className="dashboard-panel-heading">
                <strong>
                  {matched} matched · {s.rows.length - matched} to check
                </strong>
                <label>
                  <input
                    type="checkbox"
                    checked={exceptions}
                    onChange={(e) => {
                      setExceptions(e.target.checked);
                      setLimit(25);
                    }}
                  />{" "}
                  Show differences only
                </label>
              </div>
              <p className="dashboard-muted">
                Difference is journal minus IBKR. A dash means one side is
                absent or ambiguous. Check that both exports cover the full
                account through the report date before treating a difference as
                an error.
              </p>
              {rows.length > 0 ? (
                <TableScroll label="Holdings and statement rows">
                  <table aria-label="Position comparison">
                    <thead>
                      <tr>
                        {[
                          "Contract",
                          "Journal",
                          "IBKR",
                          "Difference",
                          "Result",
                          "Evidence",
                        ].map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.slice(0, limit).map((r) => (
                        <tr
                          key={JSON.stringify([
                            r.identity,
                            r.symbol,
                            r.rowNumber,
                            r.strategyIds,
                          ])}
                        >
                          <th scope="row">
                            {r.symbol}
                            <br />
                            <small>{r.identity}</small>
                          </th>
                          <td>{r.journal ?? "—"}</td>
                          <td>{r.broker ?? "—"}</td>
                          <td>{r.difference ?? "—"}</td>
                          <td>
                            <span
                              className={
                                r.status === "Matched"
                                  ? "badge badge-success"
                                  : "badge badge-warn"
                              }
                            >
                              {r.status}
                            </span>
                          </td>
                          <td>
                            {r.rowNumber && source(s.importId, r.rowNumber)}
                            {r.strategyIds.map((id, i) => (
                              <span key={id}>
                                {" "}
                                <Link
                                  to={`/strategies/${encodeURIComponent(id)}?expectedBuildId=${encodeURIComponent(buildId)}`}
                                >
                                  Trade {i + 1}
                                </Link>
                              </span>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              ) : (
                <p>No differences in this comparison.</p>
              )}
              {rows.length > limit && (
                <button type="button" onClick={() => setLimit(limit + 25)}>
                  Show more positions
                </button>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
export function StatementChecks({ data }: { data: AnalyticsResponse }) {
  const [open, setOpen] = useState(false);
  const path =
    "/api/insights/positions?" +
    queryString({
      expectedBuildId: data.buildId,
      account: data.filters.account,
    });
  const remote = useResource(open ? path : null, PositionCheck);
  return (
    <details
      className="dashboard-panel weekly-panel"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>IBKR position reconciliation</summary>
      <p>
        Read-only comparison of current net holdings with each imported
        statement. Uses {data.filters.account ?? "all accounts"} across
        currencies, independently of the other trade filters.
      </p>
      {remote.error ? (
        <ErrorPanel message={remote.error.message} onRetry={remote.reload} />
      ) : remote.data && !remote.refreshing ? (
        <Results key={path} report={remote.data} buildId={data.buildId ?? ""} />
      ) : (
        open && <Loading label="Comparing positions…" />
      )}
    </details>
  );
}

function Valuations({
  statement: s,
  report,
}: {
  statement: PositionCheck["statements"][number];
  report: PositionCheck;
}) {
  const money = (n: string | null) => formatMoney(n, s.currency);
  const history = report.statements.filter(
    (r) => r.account === s.account && r.currency === s.currency,
  );
  return (
    <details>
      <summary>
        Historical position values · {s.account} · {s.currency}
      </summary>
      <p>
        IBKR statement values exclude cash and may cover only part of the
        account. Gross exposure adds absolute position values. Each export
        stands alone. Missing amounts, duplicate holdings or rejected rows can
        prevent totals.
      </p>
      <TableScroll label="Statement history">
        <table aria-label="Historical position values">
          <thead>
            <tr>
              <th>Report date</th>
              <th>Import</th>
              <th>Holdings</th>
              <th>Net value</th>
              <th>Gross exposure</th>
              <th>FIFO unrealized P&amp;L</th>
            </tr>
          </thead>
          <tbody>
            {history.map((r) => (
              <tr key={r.importId + r.date}>
                <th scope="row">
                  {r.date}
                  {r === s ? " · selected" : ""}
                </th>
                <td>
                  <Link
                    to={`/imports?import=${encodeURIComponent(r.importId)}`}
                  >
                    {r.importId.slice(0, 8)}
                  </Link>
                </td>
                <td>{r.marks.length}</td>
                <td>{money(r.net)}</td>
                <td>{money(r.gross)}</td>
                <td>{money(r.unrealized)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <h4>Statement marks · {s.date}</h4>
      {s.incomplete && (
        <p role="alert">
          Check duplicate holdings or excluded rows in this import before using
          the totals.
        </p>
      )}
      <p className="dashboard-muted">
        Select a statement above to inspect its holdings. Include MarkPrice,
        PositionValue and FifoPnlUnrealized in Open Positions for full coverage.
      </p>
      <TableScroll label="Broker marks">
        <table aria-label="Statement marks">
          <thead>
            <tr>
              <th>Symbol</th>
              <th>Quantity</th>
              <th>Mark price</th>
              <th>Position value</th>
              <th>FIFO unrealized P&amp;L</th>
              <th>Source</th>
            </tr>
          </thead>
          <tbody>
            {s.marks.map((m) => (
              <tr key={m.rowNumber}>
                <th scope="row">{m.symbol}</th>
                <td>{m.quantity}</td>
                <td>{m.mark ?? "—"}</td>
                <td>{money(m.value)}</td>
                <td>{money(m.unrealized)}</td>
                <td>{source(s.importId, m.rowNumber)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </details>
  );
}
