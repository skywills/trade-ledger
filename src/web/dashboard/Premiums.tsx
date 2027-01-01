import { useState } from "react";
import type { AnalyticsResponse } from "../../shared/analytics.js";
import { formatMoney, formatMoneyDelta } from "../../shared/money.js";
import {
  type PremiumReport,
  PremiumReportSchema,
} from "../../shared/premiums.js";
import { ErrorPanel, Loading, TableScroll } from "../components.js";
import { enumLabel } from "../labels.js";
import { Link } from "../navigation.js";
import { queryString, useResource } from "./api.js";
import { AnalyticsChart } from "./Charts.js";
import { compactAmount } from "./compact.js";
import { rate } from "./KpiCards.js";
import { detailHref } from "./query.js";
import "./insights.css";

export function Premiums({
  data,
  refresh,
}: {
  data: AnalyticsResponse;
  refresh: (() => void) | undefined;
}) {
  const url = `/api/analytics/premiums?${queryString({ ...data.filters, expectedBuildId: data.buildId })}`;
  const remote = useResource(url, PremiumReportSchema);
  if (remote.error)
    return (
      <ErrorPanel
        message={remote.error.message}
        onRetry={
          remote.error.code === "ANALYTICS_BUILD_CHANGED" && refresh
            ? refresh
            : remote.reload
        }
      />
    );
  if (!remote.data || remote.refreshing)
    return <Loading label="Calculating option premiums…" />;
  if (remote.data.buildId !== data.buildId)
    return (
      <ErrorPanel
        message="The active build changed."
        onRetry={refresh ?? remote.reload}
      />
    );
  return <PremiumView key={url} data={data} report={remote.data} />;
}
function PremiumView({
  data,
  report,
}: {
  data: AnalyticsResponse;
  report: PremiumReport;
}) {
  const { total, months, days, open } = report;
  const currency = data.filters.currency ?? "";
  const money = (n: string | null) => formatMoney(n, currency);
  return (
    <>
      <div className="dashboard-panel-heading">
        <h3>Option premiums</h3>
        <span className="dashboard-unit">{currency} · execution dates</span>
      </div>
      <div className="dashboard-kpis">
        {[
          ["Sold to open", money(total.opening), "Net opening credits"],
          ["Bought to close", money(total.buybacks), "Signed buyback cash"],
          [
            "Net premium cash",
            money(total.net),
            `${total.fills} short-option fills`,
          ],
          [
            "Commissions",
            money(total.commission),
            `${total.feesKnown} / ${total.fills} known · included in cash`,
          ],
        ].map(([label, amount, note]) => (
          <div className="dashboard-kpi" key={label}>
            <span className="dashboard-kpi-label">{label}</span>
            <strong>{amount}</strong>
            <span className="dashboard-kpi-detail">{note}</span>
          </div>
        ))}
      </div>
      <p className="dashboard-muted">
        Cash includes open shorts and both sides of short rolls. Long protection
        is excluded here.{" "}
        {report.ambiguous > 0 &&
          `Excluded ${report.ambiguous} trades with mixed or unknown actions.`}
      </p>
      {!days.length ? (
        <p>
          No short premium activity, expirations or assignments in this period.
        </p>
      ) : (
        <>
          <PremiumCalendar data={data} report={report} />
          <article className="dashboard-panel">
            <h3>Premium retention by strategy</h3>
            <p className="dashboard-muted">
              Completed single-leg shorts and credit verticals use the final
              close date. Retained cash includes opening credits from earlier
              periods and both spread legs. Assigned options exclude any
              subsequent share result. P&amp;L follows the selected basis.
            </p>
            {total.trades ? (
              <TableScroll label="Premium retention">
                <table aria-label="Premium retention">
                  <thead>
                    <tr>
                      {[
                        "Strategy",
                        "Closes",
                        "Opening credit",
                        "Retained",
                        "Retention",
                        "P&L",
                        "Known",
                      ].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {[...report.strategies, { ...total, kind: "Total" }].map(
                      (r) => (
                        <tr key={r.kind}>
                          <th scope="row">{r.kind}</th>
                          <td>{r.trades}</td>
                          <td>{money(r.credit)}</td>
                          <td>{money(r.kept)}</td>
                          <td>{rate(r.pct)}</td>
                          <td>{money(r.pnl)}</td>
                          <td>
                            {r.known}/{r.trades}
                          </td>
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </TableScroll>
            ) : (
              <p>No eligible closes in this period.</p>
            )}
          </article>
          <AnalyticsChart
            title="Monthly net premium cash"
            variant="bar"
            currency={currency}
            signLabels={["Inflow", "Outflow"]}
            points={months.map((m) => ({
              key: m.key,
              label: m.key,
              value: m.net,
            }))}
          />
          <article className="dashboard-panel">
            <h3>Cash flow consistency</h3>
            <p>
              Monthly average{" "}
              <strong>
                {money(report.average)} {currency}
              </strong>{" "}
              · {report.positive} positive · {report.negative} negative ·{" "}
              {months.length - report.positive - report.negative} flat
            </p>
            <p>
              Months with seller closes · {report.profitable} profitable ·{" "}
              {report.losing} losing · {report.breakeven} breakeven ·{" "}
              {report.incomplete} with incomplete P&amp;L
            </p>
            <p className="dashboard-muted">
              Averages include quiet months and partial periods. Trailing
              averages need the full number of months in the selection.
            </p>
            <TableScroll label="Premium history">
              <table aria-label="Premium history">
                <thead>
                  <tr>
                    {[
                      "Period",
                      "Opening",
                      "Buybacks",
                      "Net cash",
                      "Retained",
                      "Closed P&L",
                      "Known",
                      "3 mo avg",
                      "6 mo avg",
                      "12 mo avg",
                    ].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[
                    ...report.years.map((row) => ({
                      ...row,
                      avg3: null,
                      avg6: null,
                      avg12: null,
                    })),
                    ...months.slice().reverse(),
                  ].map((m) => (
                    <tr key={m.key}>
                      <th scope="row">{m.key}</th>
                      <td>{money(m.opening)}</td>
                      <td>{money(m.buybacks)}</td>
                      <td>{money(m.net)}</td>
                      <td>{money(m.kept)}</td>
                      <td>{money(m.pnl)}</td>
                      <td>
                        {m.known}/{m.trades}
                      </td>
                      {m.key.length === 7 ? (
                        <>
                          <td>{money(m.avg3)}</td>
                          <td>{money(m.avg6)}</td>
                          <td>{money(m.avg12)}</td>
                        </>
                      ) : (
                        <td colSpan={3}>—</td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          </article>
        </>
      )}
      <article className="dashboard-panel">
        <h3>Current open short premiums</h3>
        <p className="dashboard-muted">
          Current holdings across all dates. Credits use average opening cash
          for remaining short contracts. They exclude long legs and do not
          measure unrealized P&amp;L.
        </p>
        {open.length ? (
          <TableScroll label="Open premium exposure">
            <table>
              <thead>
                <tr>
                  {[
                    "Expiry week of",
                    "Underlying",
                    "Strategy",
                    "Short contracts",
                    "Opening cash",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {open.map((r) => (
                  <tr key={JSON.stringify(r)}>
                    <th scope="row">{r.week}</th>
                    <td>{r.underlying}</td>
                    <td>{enumLabel(r.strategy)}</td>
                    <td>{r.contracts}</td>
                    <td>{money(r.credit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        ) : (
          <p>No open short option contracts.</p>
        )}
      </article>
    </>
  );
}
function PremiumCalendar({
  data,
  report,
}: {
  data: AnalyticsResponse;
  report: PremiumReport;
}) {
  const { months, days } = report;
  const currency = data.filters.currency ?? "";
  const money = (n: string | null) => formatMoney(n, currency);
  const [month, setMonth] = useState(
    days.at(-1)?.key.slice(0, 7) ?? months.at(-1)?.key ?? "",
  );
  const current = months.find((r) => r.key === month);
  const first = new Date(`${month}-01T00:00:00Z`);
  const offset = (first.getUTCDay() + 6) % 7;
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  const dates = new Map(days.map((d) => [d.key, d]));
  return (
    <article className="dashboard-panel closing-calendar">
      <div className="dashboard-panel-heading">
        <h3>Premium calendar</h3>
        <select
          aria-label="Premium month"
          value={month}
          onChange={(e) => setMonth(e.target.value)}
        >
          {months.map((m) => (
            <option key={m.key}>{m.key}</option>
          ))}
        </select>
      </div>
      {current && (
        <p className="calendar-total">
          Net premium <strong>{formatMoneyDelta(current.net, currency)}</strong>{" "}
          {currency} · {current.assignments} assignment fills ·{" "}
          {current.expiries} expiry fills · Closed seller P&amp;L{" "}
          {money(current.pnl)} ({current.known}/{current.trades} known)
        </p>
      )}
      <div className="day-grid">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <span key={d}>{d}</span>
        ))}
        {Array.from({ length: last.getUTCDate() }, (_, i) => {
          const key = `${month}-${String(i + 1).padStart(2, "0")}`;
          const d = dates.get(key);
          const style = i === 0 ? { gridColumnStart: offset + 1 } : undefined;
          if (!d)
            return (
              <span key={key} style={style} className="no-close">
                {i + 1}
              </span>
            );
          const title = `${key} · Opening ${money(d.opening)} · Buyback ${money(d.buybacks)} · Net ${money(d.net)} · Assignments ${d.assignments} · Expiries ${d.expiries} · Closed seller P&L ${money(d.pnl)}`;
          return (
            <Link
              key={key}
              style={style}
              className={
                d.net.startsWith("-")
                  ? "loss"
                  : d.net === "0"
                    ? "flat"
                    : "profit"
              }
              title={title}
              aria-label={title}
              to={detailHref(data, {
                kind: "transactions",
                date: key,
                groupBy: "assetClass",
                group: "OPT",
              })}
            >
              <span className="day-number">{i + 1}</span>
              <strong>{compactAmount(d.net)}</strong>
              <small>
                {d.assignments ? "A " : ""}
                {d.expiries ? "E " : ""}
                {d.fills ? `${d.fills}×` : ""}
              </small>
            </Link>
          );
        })}
      </div>
      <p className="dashboard-muted">
        Select a day for all option transactions. Cells show rounded net cash
        and short fill count. A marks assignments and E marks expirations.
      </p>
      <details>
        <summary>Daily amounts and closed results</summary>
        <TableScroll label="Premium daily amounts">
          <table>
            <thead>
              <tr>
                {[
                  "Date",
                  "Opening",
                  "Buybacks",
                  "Net cash",
                  "Assigned",
                  "Expired",
                  "Closed P&L",
                  "Known",
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days
                .filter((d) => d.key.startsWith(month))
                .map((d) => (
                  <tr key={d.key}>
                    <th scope="row">{d.key}</th>
                    <td>{money(d.opening)}</td>
                    <td>{money(d.buybacks)}</td>
                    <td>{money(d.net)}</td>
                    <td>{d.assignments}</td>
                    <td>{d.expiries}</td>
                    <td>{money(d.pnl)}</td>
                    <td>
                      {d.known}/{d.trades}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </TableScroll>
      </details>
    </article>
  );
}
