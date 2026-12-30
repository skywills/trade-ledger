import { Decimal } from "decimal.js";
export interface ChartPoint {
  key: string;
  label: string;
  value: string | null;
  dailyChange?: string | null;
}
export type ChartVariant = "line" | "bar";
export interface ChartLayout {
  /** Drawing size in CSS pixels; text is never scaled. */
  width?: number;
  height?: number;
  variant?: ChartVariant;
}
export interface ChartModel {
  points: {
    index: number;
    x: number;
    y: number | null;
    breakBefore: boolean;
  }[];
  zeroY: number;
  min: string;
  max: string;
  width: number;
  height: number;
  variant: ChartVariant;
  count: number;
  /** Horizontal space per data point; bars are centred in their band. */
  band: number;
  plot: { left: number; right: number; top: number; bottom: number };
  /** Value range drawn on the y axis: the outermost ticks. */
  domain: { min: string; max: string };
  yTicks: { value: string; y: number }[];
  xTicks: { index: number; x: number; anchor: "start" | "middle" | "end" }[];
}
const D = Decimal.clone({ precision: 80 });
const MARGIN = { left: 52, right: 12, top: 12, bottom: 28 };
const NICE_STEPS = [1, 2, 2.5, 5, 10];
const X_LABEL_WIDTH = 110;
const MAX_X_TICKS = 8;

/** Round tick values covering `[min, max]` in roughly `target` steps. */
export function niceTicks(min: string, max: string, target = 4): string[] {
  const low = new D(min),
    high = new D(max);
  const range = high.minus(low).isZero() ? new D(1) : high.minus(low);
  const raw = range.div(Math.max(1, target));
  const magnitude = new D(10).pow(raw.log(10).floor());
  const factor = NICE_STEPS.find((step) => raw.div(magnitude).lte(step)) ?? 10;
  const step = magnitude.times(factor);
  const first = low.div(step).floor().times(step);
  const last = high.div(step).ceil().times(step);
  const count = last.minus(first).div(step).round().toNumber();
  return Array.from({ length: count + 1 }, (_, i) =>
    first.plus(step.times(i)).toFixed(),
  );
}

function sampleIndices(points: readonly ChartPoint[], maxPoints: number) {
  const indices = new Set<number>();
  const step = Math.max(
    1,
    Math.ceil(points.length / Math.max(1, Math.floor(maxPoints / 5))),
  );
  for (let i = 0; i < points.length; i += step) {
    const end = Math.min(i + step, points.length);
    indices.add(i);
    indices.add(end - 1);
    let low = i,
      high = i;
    let gap = false;
    for (let j = i; j < end; j++) {
      const point = points[j];
      if (!point) continue;
      if (point.value === null) {
        if (!gap) {
          indices.add(j);
          gap = true;
        }
        continue;
      }
      const lowValue = points[low]?.value,
        highValue = points[high]?.value;
      if (
        lowValue === null ||
        lowValue === undefined ||
        new D(point.value).lt(lowValue)
      )
        low = j;
      if (
        highValue === null ||
        highValue === undefined ||
        new D(point.value).gt(highValue)
      )
        high = j;
    }
    indices.add(low);
    indices.add(high);
  }
  return [...indices].sort((a, b) => a - b);
}

function xTickIndices(count: number, plotWidth: number): number[] {
  if (count <= 1) return count ? [0] : [];
  const fit = Math.min(
    MAX_X_TICKS,
    Math.max(2, Math.floor(plotWidth / X_LABEL_WIDTH)),
  );
  if (count <= fit) return Array.from({ length: count }, (_, i) => i);
  return [
    ...new Set(
      Array.from({ length: fit }, (_, i) =>
        Math.round((i / (fit - 1)) * (count - 1)),
      ),
    ),
  ];
}

type Frame = Pick<ChartModel, "plot" | "count" | "band" | "variant" | "domain">;

function xAt(frame: Frame, index: number): number {
  const { left, right } = frame.plot;
  if (frame.variant === "bar") return left + (index + 0.5) * frame.band;
  return frame.count <= 1
    ? (left + right) / 2
    : left + (index / (frame.count - 1)) * (right - left);
}

function yAt(frame: Frame, value: string): number {
  const min = new D(frame.domain.min);
  const range = new D(frame.domain.max).minus(min);
  const { top, bottom } = frame.plot;
  return (
    bottom -
    new D(value)
      .minus(min)
      .div(range.isZero() ? 1 : range)
      .times(bottom - top)
      .toNumber()
  );
}

/** Pixel position of any data point, including ones sampling left out. */
export function chartPosition(
  model: ChartModel,
  points: readonly ChartPoint[],
  index: number,
): { x: number; y: number | null } {
  const value = points[index]?.value ?? null;
  return {
    x: xAt(model, index),
    y: value === null ? null : yAt(model, value),
  };
}

/** Index of the data point nearest a horizontal pixel position. */
export function indexAtX(model: ChartModel, x: number): number {
  const { left, right } = model.plot;
  const last = Math.max(0, model.count - 1);
  const raw =
    model.variant === "bar"
      ? Math.floor((x - left) / (model.band || 1))
      : Math.round(((x - left) / (right - left || 1)) * last);
  return Math.min(last, Math.max(0, raw));
}

export function buildChartModel(
  points: readonly ChartPoint[],
  maxPoints = 1000,
  layout: ChartLayout = {},
): ChartModel {
  const width = layout.width ?? 640,
    height = layout.height ?? 240,
    variant = layout.variant ?? "line";
  const values = points.flatMap((p) =>
    p.value === null ? [] : [new D(p.value)],
  );
  const min = D.min(0, ...values),
    max = D.max(0, ...values);
  const ticks = niceTicks(min.toFixed(), max.toFixed(), height < 220 ? 3 : 4);
  const plot = {
    left: MARGIN.left,
    right: Math.max(MARGIN.left + 1, width - MARGIN.right),
    top: MARGIN.top,
    bottom: Math.max(MARGIN.top + 1, height - MARGIN.bottom),
  };
  const frame: Frame = {
    plot,
    variant,
    count: points.length,
    band: (plot.right - plot.left) / Math.max(1, points.length),
    domain: { min: ticks[0] ?? "0", max: ticks.at(-1) ?? "1" },
  };
  const selectedIndices = sampleIndices(points, maxPoints);
  const missingPrefix = [0];
  for (const point of points)
    missingPrefix.push(
      (missingPrefix.at(-1) ?? 0) + (point.value === null ? 1 : 0),
    );
  const edge = (x: number) =>
    x - plot.left < 36 ? "start" : plot.right - x < 36 ? "end" : "middle";
  return {
    ...frame,
    width,
    height,
    points: selectedIndices.map((index, selectedIndex) => ({
      breakBefore:
        (missingPrefix[index] ?? 0) >
        (missingPrefix[(selectedIndices[selectedIndex - 1] ?? -1) + 1] ?? 0),
      index,
      ...chartPosition(frame as ChartModel, points, index),
    })),
    zeroY: yAt(frame, "0"),
    min: min.toFixed(),
    max: max.toFixed(),
    yTicks: ticks.map((value) => ({ value, y: yAt(frame, value) })),
    xTicks: xTickIndices(points.length, plot.right - plot.left).map((index) => {
      const x = xAt(frame, index);
      return { index, x, anchor: edge(x) };
    }),
  };
}

export interface LegendEntry {
  kind: "line" | "positive" | "negative" | "gap";
  label: string;
}
/** Legend entries for the marks this series actually draws. */
export function chartLegend(
  points: readonly ChartPoint[],
  options: {
    variant: ChartVariant;
    seriesLabel: string;
    signLabels?: readonly [string, string] | undefined;
  },
): LegendEntry[] {
  const known = points.flatMap((p) => (p.value === null ? [] : [p.value]));
  const gap: LegendEntry[] =
    known.length < points.length
      ? [{ kind: "gap", label: "Gap: value unavailable" }]
      : [];
  if (options.variant === "line")
    return [{ kind: "line", label: options.seriesLabel }, ...gap];
  const negative = known.some((value) => value.startsWith("-"));
  const positive = known.some(
    (value) => !value.startsWith("-") && /[1-9]/.test(value),
  );
  const [up, down] = options.signLabels ?? [
    negative ? `${options.seriesLabel}: positive` : options.seriesLabel,
    `${options.seriesLabel}: negative`,
  ];
  return [
    ...(positive || !negative
      ? [{ kind: "positive" as const, label: up }]
      : []),
    ...(negative ? [{ kind: "negative" as const, label: down }] : []),
  ];
}
