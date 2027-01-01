import { Decimal } from "decimal.js";
import type { AnalyticsResponse } from "../../shared/analytics.js";
import { formatMoney } from "../../shared/money.js";
import {
  type PerformanceInsights,
  PerformanceInsightsSchema,
} from "../../shared/performance-insights.js";
import { ErrorPanel, Loading, TableScroll } from "../components.js";
import { RollChainSummary } from "../journal/RollChain.js";
import { AttributionPanel } from "./AttributionPanel.js";
import { queryString, useResource } from "./api.js";
import { Calendar } from "./Calendar.js";
import { rate } from "./KpiCards.js";
import { OptionsPanel } from "./OptionsPanel.js";
import "./insights.css";

function Trends({ reviews }: { reviews: PerformanceInsights["reviews"] }) {
  const recurring = reviews.mistakes.filter((m) => m.count > 1);
  return (
    <article className="dashboard-panel">
      <h3>Saved review trends</h3>
      <p className="dashboard-muted">
        Each saved snapshot counts once. Reviews must match the account,
        currency, basis, reporting unit and trade filters exactly. The report
        end date determines the month, falling back to the UTC save date.
      </p>
      {reviews.months.length ? (
        <div className="dashboard-two-column">
          <TableScroll label="Monthly review counts">
            <table aria-label="Review discipline">
              <thead>
                <tr>
                  <th>Month</th>
                  <th>Saved</th>
                  <th>Followed</th>
                  <th>Partial</th>
                  <th>Missed</th>
                  <th>Unrated</th>
                </tr>
              </thead>
              <tbody>
                {reviews.months.map((m) => (
                  <tr key={m.month}>
                    <th scope="row">{m.month}</th>
                    <td>{m.total}</td>
                    <td>{m.followed}</td>
                    <td>{m.partial}</td>
                    <td>{m.missed}</td>
                    <td>{m.unrated}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          <div>
            <h4>Recurring mistakes</h4>
            {recurring.length ? (
              <ol>
                {recurring.map((m) => (
                  <li key={m.label}>
                    {m.label} · {m.count} reviews
                  </li>
                ))}
              </ol>
            ) : (
              <p>No repeated categories in this selection.</p>
            )}
          </div>
        </div>
      ) : (
        <p>
          No saved reviews for these filters. Save a review in Reports to track
          discipline.
        </p>
      )}
    </article>
  );
}
export function Insights({
  data,
  refresh,
}: {
  data: AnalyticsResponse;
  refresh: () => void;
}) {
  const path = `/api/analytics/insights?${queryString({ ...data.filters, expectedBuildId: data.buildId })}`;
  const remote = useResource(path, PerformanceInsightsSchema);
  if (remote.error)
    return (
      <ErrorPanel
        message={remote.error.message}
        onRetry={
          remote.error.code === "ANALYTICS_BUILD_CHANGED"
            ? refresh
            : remote.reload
        }
      />
    );
  const info = remote.data;
  // A result kept from the previous build or scope is not this scope's.
  if (!info || (remote.refreshing && info.buildId !== data.buildId))
    return <Loading label="Calculating insights…" />;
  if (info.buildId !== data.buildId)
    return <ErrorPanel message="The active build changed." onRetry={refresh} />;
  const currency = data.filters.currency ?? "";
  const money = (n: string | null) => formatMoney(n, currency);
  const rounded = (n: string | null, suffix = "") =>
    n === null ? "Unavailable" : new Decimal(n).toFixed(2) + suffix;
  const p = data.performance;
  return (
    <div
      className={remote.refreshing ? "dashboard-refreshing" : undefined}
      aria-busy={remote.refreshing}
    >
      <div className="dashboard-kpis">
        {[
          [
            "Expectancy per close",
            money(info.expectancy),
            `${p.eligible} with P&L · ${p.missing} missing`,
          ],
          [
            "Reward / risk",
            rounded(info.payoffRatio, "×"),
            "Average win ÷ absolute average loss",
          ],
          ["Average win", money(p.averageWin), `${p.wins} winning closes`],
          ["Average loss", money(p.averageLoss), `${p.losses} losing closes`],
        ].map(([label, value, note]) => (
          <article key={label} className="dashboard-kpi">
            <span className="dashboard-kpi-label">{label}</span>
            <strong>{value}</strong>
            <span className="dashboard-muted">{note}</span>
          </article>
        ))}
      </div>
      <p className="dashboard-muted">
        Historical outcomes in {currency} on the selected P&amp;L basis.
        Expectancy includes breakevens. Reward / risk requires wins and losses
        and measures realized outcomes only.
      </p>
      <AttributionPanel data={data} />
      <div className="dashboard-two-column">
        <Calendar data={data} />
        <article className="dashboard-panel">
          <div className="dashboard-panel-heading">
            <h3>Holding periods</h3>
            <span className="dashboard-unit">
              {rounded(info.duration.averageDays, " days")} average
            </span>
          </div>
          <TableScroll label="Holding period results">
            <table aria-label="Holding periods">
              <thead>
                <tr>
                  <th>Calendar days</th>
                  <th>Closed</th>
                  <th>Known</th>
                  <th>Win rate</th>
                  <th>P&amp;L ({currency})</th>
                </tr>
              </thead>
              <tbody>
                {info.duration.buckets.map((b) => (
                  <tr key={b.label}>
                    <th scope="row">{b.label}</th>
                    <td>{b.closed}</td>
                    <td>{b.eligible}</td>
                    <td>{rate(b.winRatePct)}</td>
                    <td>{money(b.pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
          <p className="dashboard-muted">
            From opening to close, including weekends. {info.duration.undated}{" "}
            excluded for missing or inconsistent dates. P&amp;L and win rate use
            known amounts.
          </p>
        </article>
      </div>
      <OptionsPanel data={info.options} currency={currency} />
      <RollChainSummary
        query={{
          account: data.filters.account,
          currency: data.filters.currency,
          basis: data.filters.basis,
          expectedBuildId: data.buildId,
        }}
      />
      <Trends reviews={info.reviews} />
    </div>
  );
}
