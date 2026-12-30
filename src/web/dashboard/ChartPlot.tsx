import { type KeyboardEvent, type ReactNode, useState } from "react";
import {
  type ChartModel,
  type ChartPoint,
  chartPosition,
  indexAtX,
} from "./chartModel.js";
import { tickLabel } from "./compact.js";

const BAR_GAP = 0.3;
const MAX_BAR_WIDTH = 48;

function linePath(model: ChartModel): string {
  let path = "";
  let connected = false;
  for (const p of model.points) {
    if (p.y === null) {
      connected = false;
      continue;
    }
    path += `${connected && !p.breakBefore ? "L" : "M"}${p.x},${p.y} `;
    connected = true;
  }
  return path;
}

function Axes({
  model,
  points,
}: {
  model: ChartModel;
  points: readonly ChartPoint[];
}) {
  const { plot } = model;
  return (
    <>
      {model.yTicks.map((tick) => (
        <line
          key={tick.value}
          x1={plot.left}
          x2={plot.right}
          y1={tick.y}
          y2={tick.y}
          className={tick.value === "0" ? "chart-zero" : "chart-grid"}
        />
      ))}
      <g className="chart-scale" textAnchor="end">
        {model.yTicks.map((tick) => (
          <text key={tick.value} x={plot.left - 8} y={tick.y + 4}>
            {tickLabel(tick.value)}
          </text>
        ))}
      </g>
      <g className="chart-categories">
        {model.xTicks.map((tick) => (
          <text
            key={tick.index}
            x={tick.x}
            y={plot.bottom + 18}
            textAnchor={tick.anchor}
          >
            {points[tick.index]?.label}
          </text>
        ))}
      </g>
    </>
  );
}

function Marks({
  model,
  points,
}: {
  model: ChartModel;
  points: readonly ChartPoint[];
}) {
  if (model.variant === "line") {
    const only = model.points.length === 1 ? model.points[0] : undefined;
    return (
      <>
        <path d={linePath(model)} fill="none" className="chart-line" />
        {only && only.y !== null && (
          <circle cx={only.x} cy={only.y} r="4" className="chart-dot" />
        )}
      </>
    );
  }
  const width = Math.max(
    1,
    Math.min(MAX_BAR_WIDTH, model.band * (1 - BAR_GAP)),
  );
  return (
    <>
      {model.points.map((p) =>
        p.y === null ? null : (
          <rect
            key={p.index}
            x={p.x - width / 2}
            y={Math.min(p.y, model.zeroY)}
            width={width}
            height={Math.max(1, Math.abs(p.y - model.zeroY))}
            rx={Math.min(3, width / 2)}
            className={
              points[p.index]?.value?.startsWith("-")
                ? "chart-bar-negative"
                : "chart-bar-positive"
            }
          />
        ),
      )}
    </>
  );
}

const KEY_STEPS: Record<string, (index: number, count: number) => number> = {
  ArrowLeft: (i) => i - 1,
  ArrowDown: (i) => i - 1,
  ArrowRight: (i) => i + 1,
  ArrowUp: (i) => i + 1,
  PageDown: (i, n) => i - Math.max(1, Math.round(n / 10)),
  PageUp: (i, n) => i + Math.max(1, Math.round(n / 10)),
  Home: () => 0,
  End: (_, n) => n - 1,
};

/**
 * The drawn chart plus its reader: hovering, tapping or focusing and using
 * the arrow keys shows the date and value of the nearest point. The reader
 * is exposed to assistive technology as a slider over the data points.
 */
export function ChartPlot({
  titleId,
  title,
  model,
  points,
  active,
  onActive,
  describe,
  readout,
}: {
  titleId: string;
  title: string;
  model: ChartModel;
  points: readonly ChartPoint[];
  active: number;
  onActive: (index: number) => void;
  /** Plain-text reading of a point, for the slider's value text. */
  describe: (index: number) => string;
  /** Tooltip body for a point. */
  readout: (index: number) => ReactNode;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const last = Math.max(0, points.length - 1);
  const shown = hover ?? (focused ? active : null);
  const marker = chartPosition(model, points, shown ?? active);
  const flip = marker.x > (model.plot.left + model.plot.right) / 2;
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = KEY_STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    setHover(null);
    onActive(Math.min(last, Math.max(0, step(active, points.length))));
  }
  return (
    <div className="dashboard-chart-plot">
      <svg
        width={model.width}
        height={model.height}
        viewBox={`0 0 ${model.width} ${model.height}`}
        role="img"
        aria-labelledby={titleId}
        className="dashboard-svg"
      >
        <title>
          {title}. Hover, or focus the chart and use the arrow keys, to read
          values; the data table lists them all.
        </title>
        <Axes model={model} points={points} />
        <Marks model={model} points={points} />
        {shown !== null && (
          <line
            x1={marker.x}
            x2={marker.x}
            y1={model.plot.top}
            y2={model.plot.bottom}
            className="chart-cursor"
          />
        )}
        {marker.y !== null && model.variant === "line" && (
          <circle cx={marker.x} cy={marker.y} r="5" className="chart-dot" />
        )}
      </svg>
      <div
        className="dashboard-chart-reader"
        role="slider"
        tabIndex={0}
        aria-label={`${title} value reader`}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={active}
        aria-valuetext={describe(active)}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPointerMove={(event) =>
          setHover(
            indexAtX(
              model,
              event.clientX - event.currentTarget.getBoundingClientRect().left,
            ),
          )
        }
        onPointerLeave={() => setHover(null)}
        onClick={(event) =>
          onActive(
            indexAtX(
              model,
              event.clientX - event.currentTarget.getBoundingClientRect().left,
            ),
          )
        }
      />
      {shown !== null && (
        <div
          className={`dashboard-chart-tooltip${flip ? " flip" : ""}`}
          style={{ left: marker.x, top: model.plot.top }}
          data-testid="chart-tooltip"
        >
          <strong>{points[shown]?.label}</strong>
          {readout(shown)}
        </div>
      )}
    </div>
  );
}
