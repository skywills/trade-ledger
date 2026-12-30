import { useId, useState } from "react";
import {
  formatCount,
  formatMoney,
  formatMoneyDelta,
  UNAVAILABLE,
} from "../../shared/money.js";
import { ChartDataTable } from "./ChartDataTable.js";
import { ChartPlot } from "./ChartPlot.js";
import { buildChartModel, type ChartPoint, chartLegend } from "./chartModel.js";
import { useElementWidth } from "./useElementWidth.js";

const DEFAULT_WIDTH = 640;
const NARROW_WIDTH = 420;

export function AnalyticsChart({
  title,
  currency,
  points,
  variant = "line",
  onSelect,
  valueType = "money",
  pointUnit = "periods",
  seriesLabel,
  signLabels,
}: {
  title: string;
  currency: string;
  points: readonly ChartPoint[];
  variant?: "line" | "bar";
  valueType?: "money" | "count";
  pointUnit?: "periods" | "categories";
  /** Legend name for the series; defaults to the chart title. */
  seriesLabel?: string | undefined;
  /** Legend names for positive and negative bars, e.g. Profit / Loss. */
  signLabels?: readonly [string, string] | undefined;
  onSelect?: ((key: string) => void) | undefined;
}) {
  const id = useId();
  const [table, setTable] = useState(false);
  // `null` follows the latest point, so the reader starts where the series
  // ends and stays there when new data arrives.
  const [picked, setPicked] = useState<number | null>(null);
  const [frame, width] = useElementWidth<HTMLDivElement>(DEFAULT_WIDTH);
  const last = Math.max(0, points.length - 1);
  const active = Math.min(picked ?? last, last);
  const model = buildChartModel(points, 1000, {
    width,
    height: width < NARROW_WIDTH ? 200 : 240,
    variant,
  });
  const chosen = points[active];
  const display = (v: string | null) =>
    valueType === "count"
      ? v === null
        ? UNAVAILABLE
        : formatCount(v)
      : formatMoney(v, currency);
  const cumulative = points.some((point) => point.dailyChange !== undefined);
  const selectLabel = cumulative ? "View this day’s trades" : "View trades";
  const known = points.filter((p) => p.value !== null).length;
  const legend = chartLegend(points, {
    variant,
    seriesLabel: seriesLabel ?? (cumulative ? "Running total" : title),
    signLabels,
  });
  const describe = (index: number) => {
    const point = points[index];
    if (!point) return "";
    const value = `${display(point.value)} ${currency}`;
    return cumulative
      ? `${point.label}: running total ${value}, daily change ${formatMoneyDelta(point.dailyChange ?? null, currency)} ${currency}`
      : `${point.label}: ${value}`;
  };
  const readout = (index: number) => {
    const point = points[index];
    if (!point) return null;
    return cumulative ? (
      <>
        <span>
          Running total {display(point.value)} {currency}
        </span>
        <span>
          Daily change {formatMoneyDelta(point.dailyChange ?? null, currency)}{" "}
          {currency}
        </span>
      </>
    ) : (
      <span>
        {display(point.value)} {currency}
      </span>
    );
  };
  return (
    <article className="dashboard-panel dashboard-chart">
      <div className="dashboard-panel-heading">
        <h3 id={id}>{title}</h3>
        <span className="dashboard-unit">{currency}</span>
      </div>
      <p className="dashboard-chart-summary">
        {points.length
          ? `${known} of ${points.length} ${pointUnit} with available values`
          : `No activity in this period`}
      </p>
      <div ref={frame} className="dashboard-chart-frame">
        {points.length && known ? (
          <ChartPlot
            titleId={id}
            title={title}
            model={model}
            points={points}
            active={active}
            onActive={setPicked}
            describe={describe}
            readout={readout}
          />
        ) : (
          <div className="dashboard-chart-empty">
            {points.length
              ? "P&L is unavailable for this series."
              : "No data for this period."}
          </div>
        )}
      </div>
      {points.length > 0 && known > 0 && (
        <>
          <ul className="dashboard-chart-legend" aria-label={`${title} legend`}>
            {legend.map((entry) => (
              <li key={entry.kind}>
                <span
                  className={`chart-legend-swatch chart-legend-${entry.kind}`}
                  aria-hidden="true"
                />
                {entry.label}
              </li>
            ))}
          </ul>
          <fieldset
            className="dashboard-chart-navigator"
            aria-label={`${title} data navigator`}
          >
            <button
              type="button"
              aria-label={`Previous point in ${title}`}
              disabled={active === 0}
              onClick={() => setPicked(Math.max(0, active - 1))}
            >
              ←
            </button>
            <output aria-live="polite">
              {chosen?.label} · {cumulative && "Running total: "}
              <strong>{display(chosen?.value ?? null)}</strong> {currency}
              {cumulative && (
                <>
                  {" "}
                  · Daily change:{" "}
                  <strong>{display(chosen?.dailyChange ?? null)}</strong>{" "}
                  {currency}
                </>
              )}
            </output>
            <button
              type="button"
              aria-label={`Next point in ${title}`}
              disabled={active >= last}
              onClick={() => setPicked(Math.min(last, active + 1))}
            >
              →
            </button>
            {onSelect && chosen && (
              <button type="button" onClick={() => onSelect(chosen.key)}>
                {selectLabel}
              </button>
            )}
          </fieldset>
        </>
      )}
      <button
        type="button"
        className="dashboard-text-button"
        aria-expanded={table}
        onClick={() => setTable((t) => !t)}
      >
        {table ? "Hide" : "Show"} data table for {title}
      </button>
      {table && (
        <ChartDataTable
          title={title}
          currency={currency}
          points={points}
          categories={pointUnit === "categories"}
          cumulative={cumulative}
          selectLabel={selectLabel}
          onSelect={onSelect}
        />
      )}
    </article>
  );
}
