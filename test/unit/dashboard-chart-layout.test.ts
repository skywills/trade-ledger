import { describe, expect, it } from "vitest";
import {
  buildChartModel,
  chartLegend,
  chartPosition,
  indexAtX,
  niceTicks,
} from "../../src/web/dashboard/chartModel.js";
import { compactAmount, tickLabel } from "../../src/web/dashboard/compact.js";

const series = (values: (string | null)[]) =>
  values.map((value, i) => ({ key: String(i), label: `d${i}`, value }));

describe("axis ticks", () => {
  it("returns round ticks that cover the range and include zero", () => {
    expect(niceTicks("0", "120", 4)).toEqual(["0", "50", "100", "150"]);
    expect(niceTicks("-213.76", "100", 4)).toEqual([
      "-300",
      "-200",
      "-100",
      "0",
      "100",
    ]);
    expect(niceTicks("0", "0", 4)).toContain("0");
  });
  it("labels ticks compactly without losing round values", () => {
    expect(tickLabel("0")).toBe("0");
    expect(tickLabel("2500")).toBe("2.5k");
    expect(tickLabel("-12500")).toBe("−12.5k");
    expect(tickLabel("1500000")).toBe("1.5M");
    expect(tickLabel("0.5")).toBe("0.5");
  });
});

describe("compact amounts", () => {
  it.each([
    ["1234.5", "+1.2k"],
    ["-85.4", "−85"],
    ["0", "0"],
    ["-0.001", "−<1"],
    ["999.6", "+1k"],
    ["999950", "+1M"],
    ["2500000", "+2.5M"],
  ])("formats %s as %s", (value, text) => {
    expect(compactAmount(value)).toBe(text);
  });
});

describe("chart layout at real pixel sizes", () => {
  it("keeps every mark and tick inside the measured plot area", () => {
    for (const width of [300, 640, 1340]) {
      const m = buildChartModel(series(["10", "-5", "120", null, "40"]), 1000, {
        width,
        height: 240,
      });
      expect(m.plot.right).toBeLessThanOrEqual(width);
      expect(m.plot.left).toBeGreaterThanOrEqual(40);
      for (const p of m.points) {
        expect(p.x).toBeGreaterThanOrEqual(m.plot.left);
        expect(p.x).toBeLessThanOrEqual(m.plot.right);
        if (p.y !== null) {
          expect(p.y).toBeGreaterThanOrEqual(m.plot.top);
          expect(p.y).toBeLessThanOrEqual(m.plot.bottom);
        }
      }
      expect(m.yTicks.length).toBeGreaterThan(2);
      expect(m.yTicks.some((t) => t.value === "0" && t.y === m.zeroY)).toBe(
        true,
      );
      expect(m.xTicks[0]?.index).toBe(0);
      expect(m.xTicks.at(-1)?.index).toBe(4);
    }
  });
  it("shows more date ticks on wide charts than narrow ones", () => {
    const points = series(Array.from({ length: 375 }, (_, i) => String(i)));
    const narrow = buildChartModel(points, 1000, { width: 300, height: 200 });
    const wide = buildChartModel(points, 1000, { width: 1300, height: 240 });
    expect(narrow.xTicks.length).toBeGreaterThanOrEqual(2);
    expect(wide.xTicks.length).toBeGreaterThan(narrow.xTicks.length);
    expect(wide.xTicks.length).toBeLessThanOrEqual(8);
  });
  it("centres bars in bands so the last bar clears the axis labels", () => {
    const m = buildChartModel(series(["1", "2", "3"]), 1000, {
      width: 640,
      height: 240,
      variant: "bar",
    });
    const last = m.points.at(-1);
    expect(last && last.x + m.band / 2).toBeLessThanOrEqual(m.plot.right);
    expect(m.points[0] && m.points[0].x - m.band / 2).toBeGreaterThanOrEqual(
      m.plot.left,
    );
  });
});

describe("pointer mapping", () => {
  it("maps an x position to the nearest point on a line", () => {
    const points = series(Array.from({ length: 375 }, (_, i) => String(i)));
    const m = buildChartModel(points, 1000, { width: 800, height: 240 });
    expect(indexAtX(m, -50)).toBe(0);
    expect(indexAtX(m, 5000)).toBe(374);
    expect(indexAtX(m, m.plot.left + (m.plot.right - m.plot.left) / 2)).toBe(
      187,
    );
  });
  it("maps an x position to the bar under it", () => {
    const m = buildChartModel(series(["1", "2", "3", "4"]), 1000, {
      width: 452,
      height: 240,
      variant: "bar",
    });
    expect(indexAtX(m, m.plot.left + 1)).toBe(0);
    expect(indexAtX(m, m.plot.left + m.band * 2.5)).toBe(2);
    expect(indexAtX(m, m.plot.right + 30)).toBe(3);
  });
  it("positions points that sampling left out", () => {
    const points = series(Array.from({ length: 6000 }, (_, i) => String(i)));
    const m = buildChartModel(points, 1000, { width: 800, height: 240 });
    const at = chartPosition(m, points, 3001);
    expect(at.x).toBeGreaterThan(m.plot.left);
    expect(at.y).not.toBeNull();
    expect(chartPosition(m, series(["1", null]), 1).y).toBeNull();
  });
});

describe("legend", () => {
  it("names the line series and mentions gaps only when present", () => {
    expect(
      chartLegend(series(["1", "2"]), {
        variant: "line",
        seriesLabel: "Running total",
      }),
    ).toEqual([{ kind: "line", label: "Running total" }]);
    expect(
      chartLegend(series(["1", null]), {
        variant: "line",
        seriesLabel: "Drawdown",
      }).map((e) => e.kind),
    ).toEqual(["line", "gap"]);
  });
  it("lists only the bar signs that occur in the data", () => {
    expect(
      chartLegend(series(["5", "-2"]), {
        variant: "bar",
        seriesLabel: "Monthly P&L",
        signLabels: ["Profit", "Loss"],
      }),
    ).toEqual([
      { kind: "positive", label: "Profit" },
      { kind: "negative", label: "Loss" },
    ]);
    expect(
      chartLegend(series(["5", "0"]), {
        variant: "bar",
        seriesLabel: "Executions",
      }),
    ).toEqual([{ kind: "positive", label: "Executions" }]);
  });
});
