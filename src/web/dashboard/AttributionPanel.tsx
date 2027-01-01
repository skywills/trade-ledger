import { useState } from "react";
import type { AnalyticsResponse } from "../../shared/analytics.js";
import { Attribution } from "../../shared/attribution.js";
import { formatMoney } from "../../shared/money.js";
import { ErrorPanel, Loading, TableScroll } from "../components.js";
import { Link } from "../navigation.js";
import { queryString, useResource } from "./api.js";
import { rate } from "./KpiCards.js";

function Contributions({
  report,
  data,
}: {
  report: Attribution;
  data: AnalyticsResponse;
}) {
  const [dimension, setDimension] = useState("Underlying");
  const [selection, setSelection] = useState<string | null>(null);
  const [limit, setLimit] = useState(20);
  const [tradeLimit, setTradeLimit] = useState(15);
  const rows = report.groups.find((g) => g.dimension === dimension)?.rows ?? [];
  const selected = rows.find((r) => r.label === selection);
  const units =
    selected?.unitIndexes
      .slice(0, tradeLimit)
      .flatMap((i) => report.units[i] ?? []) ?? [];
  const recurring =
    dimension === "Setup"
      ? rows.filter((r) => r.eligible >= 2 && r.label.startsWith("Setup · "))
      : [];
  const money = (n: string | null) =>
    formatMoney(n, data.filters.currency ?? "");
  const p = report.premium;
  const path =
    data.filters.unit === "strategy" ? "/strategies/" : "/lifecycles/";
  return (
    <>
      <div className="weekly-controls">
        <label>
          Group closed trades by
          <select
            value={dimension}
            onChange={(e) => {
              setDimension(e.target.value);
              setSelection(null);
              setLimit(20);
            }}
          >
            {report.groups.map((g) => (
              <option key={g.dimension}>{g.dimension}</option>
            ))}
          </select>
        </label>
        <div>
          <small>Net P&amp;L · {data.filters.basis}</small>
          <br />
          <strong>{money(data.performance.pnl)}</strong>
        </div>
        <div>
          <small>Premium collected → retained</small>
          <br />
          <strong>
            {money(p.credit)} → {money(p.kept)}
          </strong>
          <br />
          {p.trades} eligible seller trades · {rate(p.pct)}
        </div>
      </div>
      <Quality quality={report.quality} money={money} />
      <p className="dashboard-muted">
        {dimension === "Recurring mistakes"
          ? "Mistake tags on at least two closed trades appear here. A trade can have multiple tags, so these groups overlap."
          : `Each closed ${data.filters.unit} counts once in this view.`}{" "}
        Premium uses eligible seller components and is separate from P&amp;L.
        Select a close count to inspect contributing trades.
      </p>
      {(dimension === "Assignment and roll" ||
        dimension === "Roll participation") && (
        <p>
          These are outcomes of trades with recorded events. They cannot isolate
          the effect of rolling or assignment.
        </p>
      )}
      {dimension === "Entry DTE" && (
        <p>
          Calendar days from each opening option fill to its expiry. Entries
          spanning different ranges appear under Multiple bands.
        </p>
      )}
      {dimension === "Setup" && (
        <p>
          Compare the number of known results before ranking setups. Trades with
          more than one setup stay together.
        </p>
      )}
      {dimension === "Setup" &&
        (recurring.length >= 2 ? (
          <p>
            Among setups with at least two known results, the highest total was{" "}
            {recurring[0]?.label} ({money(recurring[0]?.pnl ?? null)}) and the
            lowest was {recurring.at(-1)?.label} (
            {money(recurring.at(-1)?.pnl ?? null)}).
          </p>
        ) : (
          <p>Ranking needs at least two setups with two known results each.</p>
        ))}
      {rows.length ? (
        <TableScroll label="Performance attribution results">
          <table aria-label="P&L contribution">
            <thead>
              <tr>
                {[
                  dimension,
                  "Closed",
                  "Missing P&L",
                  "Net P&L",
                  "Average per known close",
                  "Win rate",
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((r) => (
                <tr key={r.label}>
                  <th scope="row">{r.label}</th>
                  <td>
                    <button
                      type="button"
                      aria-pressed={selection === r.label}
                      onClick={() => {
                        setSelection(selection === r.label ? null : r.label);
                        setTradeLimit(15);
                      }}
                    >
                      {r.closed} {r.closed === 1 ? "close" : "closes"}
                    </button>
                  </td>
                  <td>{r.missing}</td>
                  <td>{money(r.pnl)}</td>
                  <td>{money(r.average)}</td>
                  <td>{rate(r.winRatePct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      ) : (
        <p>
          {dimension === "Recurring mistakes"
            ? "No repeated mistake tags in this selection."
            : "No closed trades in this selection."}
        </p>
      )}
      {rows.length > limit && (
        <button type="button" onClick={() => setLimit(limit + 20)}>
          Show more groups
        </button>
      )}
      {selected && (
        <section aria-label="Contributing trades">
          <h4>
            {selected.label} · {selected.eligible} with known P&amp;L
          </h4>
          <ul>
            {units.map((u) => (
              <li key={u.id}>
                <Link
                  to={
                    path +
                    encodeURIComponent(u.id) +
                    "?expectedBuildId=" +
                    encodeURIComponent(report.buildId)
                  }
                >
                  {u.label}
                </Link>{" "}
                · {money(u.pnl)}
              </li>
            ))}
          </ul>
          {selected.unitIndexes.length > tradeLimit && (
            <button
              type="button"
              onClick={() => setTradeLimit(tradeLimit + 15)}
            >
              Show more trades
            </button>
          )}
        </section>
      )}
    </>
  );
}
export function AttributionPanel({ data }: { data: AnalyticsResponse }) {
  const [open, setOpen] = useState(false);
  const path =
    "/api/analytics/attribution?" +
    queryString({ ...data.filters, expectedBuildId: data.buildId });
  const remote = useResource(open ? path : null, Attribution);
  return (
    <details
      className="dashboard-panel weekly-panel"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>Performance attribution</summary>
      {remote.error ? (
        <ErrorPanel message={remote.error.message} onRetry={remote.reload} />
      ) : remote.data && !remote.refreshing ? (
        <Contributions key={path} report={remote.data} data={data} />
      ) : (
        open && <Loading label="Grouping closed trades…" />
      )}
    </details>
  );
}

function Quality({
  quality: q,
  money,
}: {
  quality: Attribution["quality"];
  money: (value: string | null) => string;
}) {
  return (
    <details>
      <summary>Execution quality and holding efficiency</summary>
      <div className="weekly-controls">
        <div>
          <small>
            Commission · {q.commissionKnown}/{q.fills} fills
          </small>
          <br />
          <strong>{money(q.commission)}</strong>
        </div>
        <div>
          <small>
            Taxes · {q.taxesKnown}/{q.fills} fills
          </small>
          <br />
          <strong>{money(q.taxes)}</strong>
        </div>
        <div>
          <small>Net trading cost</small>
          <br />
          <strong>{money(q.cost)}</strong>
        </div>
        <div>
          <small>P&amp;L per holding day</small>
          <br />
          <strong>{money(q.perDay)}</strong>
        </div>
      </div>
      <p>
        Signed charges include entries and exits of selected closed trades.
        Shared fills are prorated. Net cost requires both fields on every fill
        and is shown separately from reported P&amp;L.
      </p>
      <p>
        Daily efficiency divides known P&amp;L on {q.overnight} overnight trades
        by {q.days} total calendar days held. Overlapping trades count
        separately. Excludes {q.sameDay} same-day trades and trades missing
        dates or P&amp;L.
      </p>
      {q.exits.length > 0 ? (
        <TableScroll label="Profit capture by exit">
          <table aria-label="Seller exits">
            <thead>
              <tr>
                <th>Seller exit</th>
                <th>Trades</th>
                <th>Credit</th>
                <th>Kept</th>
                <th>Capture</th>
                <th>Known P&amp;L</th>
                <th>With P&amp;L</th>
              </tr>
            </thead>
            <tbody>
              {q.exits.map((r) => (
                <tr key={r.label}>
                  <th scope="row">{r.label}</th>
                  <td>{r.trades}</td>
                  <td>{money(r.credit)}</td>
                  <td>{money(r.kept)}</td>
                  <td>{rate(r.pct)}</td>
                  <td>{money(r.pnl)}</td>
                  <td>{r.known}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      ) : (
        <p>No eligible seller exits.</p>
      )}
      <p>
        Capture is retained cash divided by opening credit. Early buybacks use
        the final close date. Credit verticals appear separately. Choose Roll
        participation or Recurring mistakes above to inspect individual
        outcomes.
      </p>
    </details>
  );
}
