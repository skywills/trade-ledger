import { useEffect, useState } from "react";
import { formatMoney } from "../../shared/money.js";
import { underlyingSymbol } from "../../shared/symbols.js";
import { type Execution, TransactionsEnvelope, useJson } from "../api.js";
import {
  ErrorPanel,
  Loading,
  PageLinks,
  pageNumber,
  TableScroll,
} from "../components.js";
import { Link, useQuery } from "../navigation.js";

function SourceLink({ execution }: { execution: Execution }) {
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
function CompactTransaction({ execution: e }: { execution: Execution }) {
  return (
    <li className="card">
      <div>
        <strong>{e.instrument.symbol}</strong> · {e.action} · {e.date}
      </div>
      {e.instrument.expiry && (
        <div className="muted">
          {e.instrument.expiry} · {e.instrument.strike} {e.instrument.putCall}
        </div>
      )}
      <div>
        Net cash{" "}
        <strong>
          {formatMoney(e.netCash, e.currency)} {e.currency}
        </strong>
      </div>
      <SourceLink execution={e} />
      <details>
        <summary>Trade details</summary>
        <p>
          {underlyingSymbol(e.instrument)} · {e.instrument.assetClass} ·{" "}
          {e.event}
        </p>
        <p>
          Quantity {e.quantity} · Price {e.price ?? "—"} {e.currency}
        </p>
        <p>
          Broker P/L{" "}
          {e.brokerPnl === null
            ? "Unavailable"
            : formatMoney(e.brokerPnl, e.currency)}
        </p>
      </details>
    </li>
  );
}

/** Ledger transactions with retained source references for drilldown. */
export function TransactionsPage() {
  const [narrow, setNarrow] = useState(
    () => window.matchMedia("(max-width: 640px)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(max-width: 640px)");
    const update = () => setNarrow(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  const [full, setFull] = useState(false);
  const page = pageNumber(useQuery().get("page"));
  const remote = useJson(
    `/api/transactions?pageSize=100&page=${page}`,
    TransactionsEnvelope,
  );
  if (remote.status === "loading") {
    return <Loading label="Loading transactions…" />;
  }
  if (remote.status === "error") {
    return (
      <ErrorPanel
        message="Failed to load transactions."
        onRetry={remote.reload}
      />
    );
  }
  return (
    <section>
      <h2>Transactions</h2>
      {remote.data?.items.length ? (
        <div>
          {narrow && (
            <button type="button" onClick={() => setFull(!full)}>
              {full ? "Show compact list" : "Show full table"}
            </button>
          )}
          {narrow && !full ? (
            <ul className="compact-transactions">
              {remote.data.items.map((e) => (
                <CompactTransaction key={e.key} execution={e} />
              ))}
            </ul>
          ) : (
            <TableScroll label="Transactions table">
              <table aria-label="Transactions">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Symbol</th>
                    <th>Underlying</th>
                    <th>Asset class</th>
                    <th>Action</th>
                    <th>Event</th>
                    <th className="ledger-number">Quantity</th>
                    <th className="ledger-number">Price</th>
                    <th>Currency</th>
                    <th className="ledger-number">Net cash</th>
                    <th className="ledger-number">Broker P/L</th>
                    <th>Source</th>
                  </tr>
                </thead>
                <tbody>
                  {(remote.data?.items ?? []).map((execution) => {
                    return (
                      <tr key={execution.key}>
                        <td>{execution.date}</td>
                        <td>{execution.instrument.symbol}</td>
                        <td>{underlyingSymbol(execution.instrument)}</td>
                        <td>{execution.instrument.assetClass}</td>
                        <td>{execution.action}</td>
                        <td>{execution.event}</td>
                        <td className="ledger-number">{execution.quantity}</td>
                        <td className="ledger-number">
                          {execution.price ?? "—"}
                        </td>
                        <td>{execution.currency}</td>
                        <td className="ledger-number">
                          {formatMoney(execution.netCash, execution.currency)}
                        </td>
                        <td className="ledger-number">
                          {execution.brokerPnl === null
                            ? "Unavailable"
                            : formatMoney(
                                execution.brokerPnl,
                                execution.currency,
                              )}
                        </td>
                        <td>
                          <SourceLink execution={execution} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
          )}
        </div>
      ) : (
        <p className="empty-state">
          {remote.data?.total ? (
            "No transactions on this page."
          ) : (
            <>
              No transactions yet. <Link to="/imports">Import trades</Link> to
              populate the ledger.
            </>
          )}
        </p>
      )}
      {remote.data && (
        <PageLinks {...remote.data} href={(n) => `/transactions?page=${n}`} />
      )}
    </section>
  );
}
