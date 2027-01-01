import { Decimal } from "decimal.js";
import {
  type AnalyticsResponse,
  DetailQuerySchema,
  type GroupRow,
} from "../../shared/analytics.js";
import { formatMoney } from "../../shared/money.js";
import { assetClassLabel, enumLabel } from "../labels.js";
import { Link, navigate, useLocation } from "../navigation.js";
import { AnalyticsChart } from "./Charts.js";
import { Comparison } from "./Comparison.js";
import { DetailTable } from "./DetailTable.js";
import { KpiCards } from "./KpiCards.js";
import { Premiums } from "./Premiums.js";
import {
  changeDashboard,
  dashboardHref,
  detailHref,
  localToday,
  readDashboardQuery,
} from "./query.js";
import { TagBreakdown } from "./TagBreakdown.js";
export function ContributionBars({
  title,
  rows,
  currency,
  onSelect,
  formatLabel = (label) => label,
}: {
  title: string;
  rows: readonly GroupRow[];
  currency: string;
  onSelect: ((key: string) => void) | undefined;
  formatLabel?: ((label: string) => string) | undefined;
}) {
  const max = rows.reduce(
    (m, r) => Decimal.max(m, new Decimal(r.pnl ?? 0).abs()),
    new Decimal(1),
  );
  return (
    <article className="dashboard-panel">
      <div className="dashboard-panel-heading">
        <h3>{title}</h3>
        <span className="dashboard-unit">{currency}</span>
      </div>
      {rows.slice(0, 10).map((r) => (
        <button
          type="button"
          className="dashboard-contribution"
          key={r.key}
          onClick={() => onSelect?.(r.key)}
        >
          <span>{formatLabel(r.label)}</span>
          <span className="dashboard-contribution-track">
            <span
              className={
                r.pnl?.startsWith("-") ? "dashboard-contribution-loss" : ""
              }
              style={{
                width: `${new Decimal(r.pnl ?? 0).abs().div(max).times(100).toNumber()}%`,
              }}
            />
          </span>
          <strong>{formatMoney(r.pnl, currency)}</strong>
        </button>
      ))}
      {!rows.length && (
        <p className="dashboard-muted">No available contributions.</p>
      )}
    </article>
  );
}
export function Analysis({
  data,
  section,
  onRefresh,
}: {
  data: AnalyticsResponse;
  section: "performance" | "transactions" | "compare" | "premiums";
  onRefresh?: (() => void) | undefined;
}) {
  const { search } = useLocation();
  const state = readDashboardQuery(search, "analysis", localToday());
  const currency = data.filters.currency ?? "";
  const detail = state.detail.kind
    ? DetailQuerySchema.safeParse({
        ...data.filters,
        ...state.detail,
        expectedBuildId:
          state.detail.expectedBuildId ?? data.buildId ?? undefined,
      })
    : null;
  const selectedDay = data.daily.find(
    (point) => point.date === state.detail.date,
  );
  const back = dashboardHref("analysis", { ...state, detail: {} });
  const chartPoints = (key: "executions" | "netCash") =>
    data.monthly.map((p) => ({
      key: p.month,
      label: p.month,
      value: key === "executions" ? String(p.executions) : p.netCash,
    }));
  return (
    <>
      <nav className="dashboard-subtabs" aria-label="Analysis sections">
        {(["performance", "compare", "premiums", "transactions"] as const).map(
          (s) => (
            <Link
              key={s}
              to={dashboardHref("analysis", {
                ...state,
                section: s,
                detail: {},
              })}
              aria-current={section === s ? "page" : undefined}
            >
              {s === "performance"
                ? "Performance"
                : s === "compare"
                  ? "Compare"
                  : s === "premiums"
                    ? "Option premiums"
                    : "Transactions"}
            </Link>
          ),
        )}
      </nav>
      {state.detail.kind ? (
        <>
          <div className="dashboard-detail-bar">
            <Link to={back}>Back to analysis</Link>
            <span>
              {state.detail.outcome
                ? `Outcome: ${enumLabel(state.detail.outcome)}`
                : ""}
              {state.detail.date && (
                <>
                  Trades for {state.detail.date}
                  {selectedDay && (
                    <>
                      {" · "}Daily change{" "}
                      {formatMoney(selectedDay.pnl, currency)} {currency}
                      {" · "}Running total{" "}
                      {formatMoney(
                        selectedDay.pnl === null
                          ? null
                          : selectedDay.cumulative,
                        currency,
                      )}{" "}
                      {currency}
                    </>
                  )}
                </>
              )}
            </span>
          </div>
          {detail?.success ? (
            <DetailTable query={detail.data} onRefresh={onRefresh} />
          ) : (
            <p role="alert" className="dashboard-warning">
              Invalid detail filters. Return to analysis to reset.
            </p>
          )}
        </>
      ) : section === "premiums" ? (
        <Premiums data={data} refresh={onRefresh} />
      ) : section === "compare" ? (
        <Comparison data={data} state={state} />
      ) : section === "performance" ? (
        <>
          <div className="dashboard-outcomes">
            {(
              [
                ["win", "Wins", data.performance.wins],
                ["loss", "Losses", data.performance.losses],
                ["breakeven", "Breakeven", data.performance.breakeven],
                ["unavailable", "Unavailable P&L", data.performance.missing],
              ] as const
            ).map(([outcome, label, count]) => (
              <Link
                key={outcome}
                to={detailHref(data, { kind: "strategies", outcome })}
              >
                {label} <strong>{count}</strong>
              </Link>
            ))}
          </div>
          <KpiCards data={data} />
          <p className="dashboard-muted dashboard-analysis-pointer">
            Equity curve, monthly results, breakdown tables and recent trades
            for this selection are on the{" "}
            <Link to={dashboardHref("overview", { ...state, detail: {} })}>
              Overview
            </Link>
            .
          </p>
          <div className="dashboard-two-column">
            <AnalyticsChart
              title="Realized drawdown"
              seriesLabel="Drawdown from peak realized P&L"
              currency={currency}
              points={data.daily.map((p) => ({
                key: p.date,
                label: p.date,
                value: p.pnl === null ? null : p.drawdown,
              }))}
              onSelect={(date) =>
                navigate(detailHref(data, { kind: "strategies", date }))
              }
            />
            <article className="dashboard-panel">
              <h3>Largest winners and losers</h3>
              {[...data.best.slice(0, 5), ...data.worst.slice(0, 5)].map(
                (s) => (
                  <p className="dashboard-ranking" key={s.id}>
                    <Link
                      to={`/${data.filters.unit === "strategy" ? "strategies" : "lifecycles"}/${encodeURIComponent(s.id)}?expectedBuildId=${encodeURIComponent(data.buildId ?? "")}`}
                    >
                      {s.description || s.id}
                    </Link>
                    <strong
                      className={
                        s.selectedPnl?.startsWith("-")
                          ? "dashboard-loss"
                          : "dashboard-profit"
                      }
                    >
                      {formatMoney(s.selectedPnl, currency)}
                    </strong>
                  </p>
                ),
              )}
            </article>
          </div>
          <div className="dashboard-two-column">
            <ContributionBars
              title="Strategy contributions"
              rows={data.byStrategyType}
              formatLabel={enumLabel}
              currency={currency}
              onSelect={(group) =>
                navigate(
                  detailHref(data, {
                    kind: "strategies",
                    groupBy: "strategyType",
                    group,
                  }),
                )
              }
            />
            <ContributionBars
              title="Underlying contributions"
              rows={data.byUnderlying}
              currency={currency}
              onSelect={(group) =>
                navigate(
                  detailHref(data, {
                    kind: "strategies",
                    groupBy: "underlying",
                    group,
                  }),
                )
              }
            />
          </div>
          <TagBreakdown
            data={data}
            onFilter={(patch) =>
              navigate(dashboardHref("analysis", changeDashboard(state, patch)))
            }
          />
        </>
      ) : (
        <>
          <p className="dashboard-muted">
            Transactions follow execution dates. Their cashflow can differ from
            P&amp;L attributed to strategy close dates.
          </p>
          <div className="dashboard-secondary-kpis">
            <div>
              <span>Executions</span>
              <strong>{data.transactions.executions}</strong>
            </div>
            <div>
              <span>Traded symbols</span>
              <strong>{data.transactions.tradedSymbols}</strong>
            </div>
            <div>
              <span>Trading cashflow ({currency})</span>
              <strong>
                {formatMoney(data.transactions.netCash, currency)}
              </strong>
            </div>
            <div>
              <span>Charges / credits</span>
              <strong>
                {formatMoney(data.transactions.commissions.value, currency)}
              </strong>
              <span>
                Commission · {data.transactions.commissions.known} /{" "}
                {data.transactions.commissions.total} known
              </span>
              <span>
                Taxes: {formatMoney(data.transactions.taxes.value, currency)} ·{" "}
                {data.transactions.taxes.known} /{" "}
                {data.transactions.taxes.total} known
              </span>
            </div>
          </div>
          <p className="dashboard-muted">
            Charges are signed: negative values are costs, positive values are
            credits. P&amp;L is not adjusted again.
          </p>
          <div className="dashboard-two-column">
            <AnalyticsChart
              title="Monthly executions"
              seriesLabel="Executions"
              currency="executions"
              valueType="count"
              points={chartPoints("executions")}
              variant="bar"
            />
            <AnalyticsChart
              title="Monthly trading cashflow"
              signLabels={["Net inflow", "Net outflow"]}
              currency={currency}
              points={chartPoints("netCash")}
              variant="bar"
            />
          </div>
          <div className="dashboard-two-column">
            {(
              [
                [
                  "assetClass",
                  "Activity by asset class",
                  data.transactions.byAssetClass,
                ],
                ["event", "Activity by event", data.transactions.byEvent],
              ] as const
            ).map(([groupBy, title, rows]) => (
              <AnalyticsChart
                key={groupBy}
                title={title}
                seriesLabel="Executions"
                currency="executions"
                valueType="count"
                pointUnit="categories"
                variant="bar"
                points={rows.map((r) => ({
                  key: r.key,
                  label:
                    groupBy === "assetClass"
                      ? assetClassLabel(r.label)
                      : enumLabel(r.label),
                  value: String(r.count),
                }))}
                onSelect={(group) =>
                  navigate(
                    detailHref(data, { kind: "transactions", groupBy, group }),
                  )
                }
              />
            ))}
          </div>
          <DetailTable
            query={{
              ...data.filters,
              kind: "transactions",
              scope: "closed",
              page: 1,
              pageSize: 25,
              direction: "desc",
              expectedBuildId: data.buildId ?? undefined,
            }}
            onRefresh={onRefresh}
          />
        </>
      )}
    </>
  );
}
