import { Decimal } from "decimal.js";
import type {
  AnalyticsResponse,
  ComparisonRow,
} from "../../shared/analytics.js";
import {
  formatMoney,
  formatMoneyDelta,
  UNAVAILABLE,
} from "../../shared/money.js";
import { TableScroll } from "../components.js";
import { enumLabel } from "../labels.js";
import { Link, navigate } from "../navigation.js";
import { rate } from "./KpiCards.js";
import { type DashboardQueryState, dashboardHref } from "./query.js";

const Precise = Decimal.clone({ precision: 80 });
const minimums = [0, 5, 10, 25, 50];
const metrics = [
  ["pnl", "Net P&L"],
  ["averagePnl", "P&L per close"],
  ["winRatePct", "Win rate"],
  ["averageWin", "Average win"],
  ["averageLoss", "Average loss"],
  ["profitFactor", "Profit factor"],
  ["maxDrawdown", "Max drawdown"],
  ["eligible", "Known results"],
  ["wins", "Wins"],
  ["losses", "Losses"],
  ["breakeven", "Breakeven"],
  ["missing", "Missing P&L"],
] as const;
type Metric = (typeof metrics)[number][0];
function value(row: ComparisonRow, key: Metric) {
  const v = row[key];
  return v === null ? null : typeof v === "object" ? v.value : String(v);
}
function format(row: ComparisonRow, key: Metric, currency: string) {
  if (key === "profitFactor" && row.profitFactor.state === "no-losses")
    return "No losses";
  const v = value(row, key);
  if (v === null) return UNAVAILABLE;
  if (key === "winRatePct") return rate(v);
  if (key === "profitFactor") return new Decimal(v).toFixed(2);
  return typeof row[key] === "number" ? v : formatMoney(v, currency);
}
function difference(
  a: ComparisonRow,
  b: ComparisonRow,
  key: Metric,
  currency: string,
) {
  const x = value(a, key),
    y = value(b, key);
  if (x === null || y === null) return "—";
  const delta = new Precise(x).minus(y);
  if (
    key !== "winRatePct" &&
    key !== "profitFactor" &&
    typeof a[key] !== "number"
  )
    return formatMoneyDelta(delta.toFixed(), currency);
  const text =
    key === "winRatePct"
      ? `${delta.toFixed(2)} pp`
      : key === "profitFactor"
        ? delta.toFixed(2)
        : delta.toFixed();
  return delta.toDecimalPlaces(2).gt(0) ? `+${text}` : text;
}

export function Comparison({
  data,
  state,
}: {
  data: AnalyticsResponse;
  state: DashboardQueryState;
}) {
  const settings = state.comparison ?? {};
  const dimension =
    settings.dimension === "underlying" ? "underlying" : "strategyType";
  const groups =
    dimension === "underlying" ? data.byUnderlying : data.byStrategyType;
  const currency = data.filters.currency ?? "";
  const label = (row: ComparisonRow) =>
    dimension === "strategyType" ? enumLabel(row.label) : row.label;
  const minimum = minimums.find((n) => String(n) === settings.minimum) ?? 0;
  const rank = metrics.find(([key]) => key === settings.rank)?.[0] ?? "pnl";
  const columns = metrics.filter(([key], i) => i < 3 || key === rank);
  const rows = groups
    .filter((r) => r.eligible >= minimum)
    .sort((a, b) => {
      const x = value(a, rank),
        y = value(b, rank);
      if (x === null || y === null)
        return x === y ? a.key.localeCompare(b.key) : x === null ? 1 : -1;
      return new Decimal(y).cmp(x) || a.key.localeCompare(b.key);
    });
  const all = { ...data.performance, key: "", label: "All closes" };
  const left = rows.find((r) => r.key === settings.left) ?? rows[0];
  const right =
    rows.find((r) => r.key === settings.right && r.key !== left?.key) ?? all;
  function set(patch: DashboardQueryState["comparison"]) {
    navigate(
      dashboardHref("analysis", {
        ...state,
        comparison: { ...settings, ...patch },
      }),
      { replace: true },
    );
  }
  const details = (row: ComparisonRow) =>
    dashboardHref("analysis", {
      ...state,
      query: data.filters,
      detail: {
        kind: "strategies",
        ...(row.key ? { groupBy: dimension, group: row.key } : {}),
        expectedBuildId: data.buildId ?? "",
      },
    });
  const ordered = [...rows].sort((a, b) => label(a).localeCompare(label(b)));
  const options = (exclude?: string) =>
    ordered
      .filter((r) => r.key !== exclude)
      .map((r) => (
        <option key={r.key} value={r.key}>
          {label(r)}
        </option>
      ));
  return (
    <div className="comparison">
      <article className="dashboard-panel">
        <div className="dashboard-panel-heading">
          <h3>Compare performance</h3>
          <span className="dashboard-unit">{currency}</span>
        </div>
        <div className="dashboard-filter-row">
          <label>
            Group by
            <select
              value={dimension}
              onChange={(e) =>
                set({ dimension: e.target.value, left: "", right: "" })
              }
            >
              <option value="strategyType">Strategy type</option>
              <option value="underlying">Underlying</option>
            </select>
          </label>
          <label>
            Minimum known results
            <select
              value={minimum}
              onChange={(e) => set({ minimum: e.target.value })}
            >
              {minimums.map((n) => (
                <option key={n} value={n}>
                  {n || "Any"}
                </option>
              ))}
            </select>
          </label>
          {left && (
            <>
              <label>
                Compare
                <select
                  value={left.key}
                  onChange={(e) =>
                    set({
                      left: e.target.value,
                      right:
                        e.target.value === right.key ? left.key : right.key,
                    })
                  }
                >
                  {options()}
                </select>
              </label>
              <label>
                Against
                <select
                  value={right.key}
                  onChange={(e) =>
                    set({ left: left.key, right: e.target.value })
                  }
                >
                  <option value="">All closes</option>
                  {options(left.key)}
                </select>
              </label>
            </>
          )}
        </div>
        {!left ? (
          <p role="status">
            {groups.length
              ? "No groups meet this minimum. Lower it to see more results."
              : "No closed trades match these filters."}
          </p>
        ) : (
          <>
            <TableScroll label="Comparison metrics">
              <table aria-label="Side-by-side performance">
                <thead>
                  <tr>
                    <th scope="col">Metric</th>
                    {[left, right].map((row) => (
                      <th scope="col" key={row.key}>
                        <Link to={details(row)}>
                          {row.key ? label(row) : all.label}
                        </Link>
                        <br />
                        {row.eligible} / {row.closed} known
                      </th>
                    ))}
                    <th scope="col">Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.map(([key, title]) => (
                    <tr key={key}>
                      <th scope="row">{title}</th>
                      {[left, right].map((row) => (
                        <td key={row.key}>{format(row, key, currency)}</td>
                      ))}
                      <td>{difference(left, right, key, currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            <p className="dashboard-muted">
              Difference subtracts the right column from the left. Win rates
              differ by percentage points (pp). Lower drawdown means a smaller
              decline.{" "}
              {right === all &&
                "All closes includes the selected group and groups below the minimum."}
            </p>
          </>
        )}
      </article>
      {left && (
        <article className="dashboard-panel">
          <div className="dashboard-panel-heading">
            <h3>
              {dimension === "strategyType" ? "Strategy" : "Underlying"}{" "}
              breakdown
            </h3>
            <label>
              Rank by{" "}
              <select
                value={rank}
                onChange={(e) =>
                  set({
                    rank: e.target.value,
                    left: left.key,
                    right: right.key,
                  })
                }
              >
                {metrics.map(([key, title]) => (
                  <option value={key} key={key}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="dashboard-muted">
            Showing {rows.length} of {groups.length} groups, highest numeric
            values first. Select a group to inspect its closes.
          </p>
          <TableScroll label="Performance rankings">
            <table aria-label="Performance breakdown">
              <thead>
                <tr>
                  <th scope="col">Group</th>
                  <th scope="col">Known / closed</th>
                  {columns.map(([key, title]) => (
                    <th
                      key={key}
                      scope="col"
                      aria-sort={rank === key ? "descending" : undefined}
                    >
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.key}>
                    <td>
                      <Link to={details(row)}>{label(row)}</Link>
                    </td>
                    <td>
                      {row.eligible} / {row.closed}
                    </td>
                    {columns.map(([key]) => (
                      <td
                        key={key}
                        className={
                          key === "pnl" && row.pnl !== null
                            ? row.pnl.startsWith("-")
                              ? "dashboard-loss"
                              : "dashboard-profit"
                            : undefined
                        }
                      >
                        {format(row, key, currency)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </article>
      )}
    </div>
  );
}
