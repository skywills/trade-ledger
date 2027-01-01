import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";
import { aggregateAnalytics } from "../../src/server/analytics/aggregate.js";
import { serializeAnalyticsCsv } from "../../src/server/analytics/csv.js";
import { dailySeries } from "../../src/server/analytics/performance.js";
import { parseExportQuery } from "../../src/server/analytics/query.js";
import { resolveScope } from "../../src/server/analytics/scope.js";
import { AnalyticsResponseSchema } from "../../src/shared/analytics.js";
import {
  performanceFixture,
  snapshot,
  strategy,
} from "../fixtures/analytics.js";

function run(
  values: (string | null)[],
  basis: "broker" | "reconstructed" = "broker",
) {
  const s = snapshot();
  s.projection.strategies = values.map((brokerPnl, i) =>
    strategy({
      id: `s${i}`,
      brokerPnl,
      reconstructedPnl: null,
      closeDate: `2026-09-${String(20 + i).padStart(2, "0")}`,
    }),
  );
  return aggregateAnalytics(s, { unit: "strategy", currency: "USD", basis });
}
describe("performance analytics", () => {
  it("rejects monthly spans above 100 years instead of expanding an unbounded calendar", () => {
    for (const range of [
      { from: "0001-01-01", to: "9999-12-31" },
      { from: "1900-01-01", to: "2000-01-01" },
      { from: "0001-01-01" },
      { to: "9999-12-31" },
    ]) {
      expect(() =>
        aggregateAnalytics(performanceFixture(), {
          unit: "strategy",
          currency: "USD",
          basis: "broker",
          ...range,
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "INVALID_ANALYTICS_QUERY",
          statusCode: 400,
        }),
      );
    }
  });
  it("bounds monthly expansion when widely separated endpoints come from evidence", () => {
    const s = snapshot();
    s.projection.strategies = [
      strategy({ id: "early", closeDate: "0001-01-01" }),
      strategy({ id: "late", closeDate: "9999-12-31" }),
    ];
    expect(() =>
      aggregateAnalytics(s, {
        unit: "strategy",
        currency: "USD",
        basis: "broker",
      }),
    ).toThrowError(
      expect.objectContaining({ code: "INVALID_ANALYTICS_QUERY" }),
    );
  });
  it("terminates monthly expansion at the last supported calendar year", () => {
    const result = aggregateAnalytics(snapshot(), {
      unit: "strategy",
      basis: "broker",
      from: "9999-12-01",
      to: "9999-12-31",
    });
    expect(result.monthly).toHaveLength(1);
    expect(result.monthly[0]).toMatchObject({
      month: "9999-12",
      pnl: "0",
      executions: 0,
    });
  });
  it("retains zero-filled months through the supported calendar boundary", () => {
    const result = aggregateAnalytics(performanceFixture(), {
      unit: "strategy",
      currency: "USD",
      basis: "broker",
      from: "1900-01-01",
      to: "1999-12-31",
    });
    expect(result.monthly).toHaveLength(1200);
    expect(result.monthly[0]).toMatchObject({
      month: "1900-01",
      pnl: "0",
      executions: 0,
    });
    expect(result.monthly.at(-1)).toMatchObject({
      month: "1999-12",
      pnl: "0",
      executions: 0,
    });
  });
  it("reconciles all 679 trades and 19 current opens", () => {
    const r = aggregateAnalytics(performanceFixture(), {
      unit: "strategy",
      currency: "USD",
      basis: "broker",
    });
    expect(r.performance).toMatchObject({
      closed: 679,
      eligible: 679,
      wins: 481,
      losses: 198,
      pnl: "10456.24",
      open: 19,
      partiallyClosed: 0,
    });
    expect(new Decimal(r.performance.winRatePct ?? "0").toFixed(2)).toBe(
      "70.84",
    );
    expect(r.recent).toHaveLength(10);
    expect(AnalyticsResponseSchema.safeParse(r).success).toBe(true);
  });
  it("adds exact decimals and classifies before rounding", () => {
    expect(run(["0.1", "0.2"]).performance.pnl).toBe("0.3");
    expect(run(["0.001", "0", null]).performance).toMatchObject({
      wins: 1,
      breakeven: 1,
      missing: 1,
      winRatePct: "50",
    });
  });
  it("does not substitute basis or turn missing into zero", () => {
    expect(run(["5"], "reconstructed").performance.pnl).toBeNull();
    const r = run([null, null]);
    expect(r.performance.pnl).toBeNull();
    expect(r.daily.every((x) => x.cumulative === null)).toBe(true);
    expect(r.byUnderlying[0]?.pnl).toBeNull();
  });
  it("calculates factor and realized drawdown from an initial zero peak", () => {
    expect(run(["10", "-4"]).performance.profitFactor).toEqual({
      state: "finite",
      value: "2.5",
    });
    expect(run(["-5", "8", "-7"]).performance.maxDrawdown).toBe("7");
    expect(run(["10"]).performance.profitFactor.state).toBe("no-losses");
    expect(run(["0"]).performance.profitFactor.state).toBe("unavailable");
  });
  it("excludes currencies and undated records and reconciles exclusive groups", () => {
    const s = snapshot();
    s.projection.strategies = [
      strategy({ id: "a", type: "spread", brokerPnl: "3" }),
      strategy({ id: "b", type: "stock", brokerPnl: "-1" }),
      strategy({ id: "eur", currency: "EUR", brokerPnl: "99" }),
      strategy({ id: "undated", closeDate: null, brokerPnl: "100" }),
    ];
    const r = aggregateAnalytics(s, {
      unit: "strategy",
      currency: "USD",
      basis: "broker",
    });
    expect(r.performance.pnl).toBe("2");
    expect(r.quality.undatedClosed).toBe(1);
    expect(r.byStrategyType.map((x) => x.pnl)).toEqual(["3", "-1"]);
    expect(r.byUnderlying).toHaveLength(1);
    expect(r.daily).toHaveLength(1);
  });
  it("returns explicit no-build and missing-only month states", () => {
    const s = snapshot({
      buildId: null,
      ledgerId: null,
      projection: null,
      ledger: null,
    });
    expect(
      aggregateAnalytics(s, { unit: "strategy", basis: "broker" }).performance
        .pnl,
    ).toBeNull();
    const r = run([null]);
    expect(r.monthly[0]).toMatchObject({ pnl: null, eligible: 0, missing: 1 });
  });
});

describe("allocation attribution and estimates", () => {
  it("counts a multi-underlying strategy once and discloses only contributing estimates", async () => {
    const { execution } = await import("../fixtures/analytics.js");
    const s = snapshot();
    s.projection.strategies = [
      strategy({ id: "spread", brokerPnl: "5", reconstructedPnl: "4" }),
    ];
    s.ledger.executions = [
      execution({ key: "a" }),
      execution({
        key: "b",
        instrument: { ...execution().instrument, symbol: "B", underlying: "B" },
      }),
    ];
    s.projection.allocations = ["a", "b"].map((executionKey) => ({
      strategyId: "spread",
      executionKey,
      quantity: "1",
      netCash: "0",
      brokerPnl: "2.5",
      pnlEstimated: true,
      role: "close" as const,
    }));
    const broker = aggregateAnalytics(s, {
      unit: "strategy",
      basis: "broker",
      currency: "USD",
    });
    expect(broker.byUnderlying).toEqual([
      expect.objectContaining({ key: "__multi__", pnl: "5", closed: 1 }),
    ]);
    expect(broker.quality.estimatedClosed).toBe(1);
    const reconstructed = aggregateAnalytics(s, {
      unit: "strategy",
      basis: "reconstructed",
      currency: "USD",
    });
    expect(reconstructed.performance.pnl).toBe("4");
    expect(reconstructed.quality.estimatedClosed).toBe(0);
  });
});

it("groups sparse dates once while retaining missing values and drawdown", () => {
  const s = snapshot();
  const query = { unit: "strategy", basis: "broker" } as const;
  let reads = 0;
  s.projection.strategies = ["-0.03", null, "0.01", "0.02", null].map(
    (brokerPnl, i) => {
      const closeDate =
        ["2026-03-01", "2026-01-01", "2026-02-01", "2026-02-01", "2026-03-01"][
          i
        ] ?? null;
      return {
        ...strategy({ id: String(i), brokerPnl }),
        get closeDate() {
          reads++;
          return closeDate;
        },
      };
    },
  );
  const scope = resolveScope(s, query);
  reads = 0;
  expect(dailySeries(scope)).toEqual([
    {
      date: "2026-01-01",
      pnl: null,
      cumulative: null,
      drawdown: null,
      eligible: 0,
      missing: 1,
    },
    {
      date: "2026-02-01",
      pnl: "0.03",
      cumulative: "0.03",
      drawdown: "0",
      eligible: 2,
      missing: 0,
    },
    {
      date: "2026-03-01",
      pnl: "-0.03",
      cumulative: "0",
      drawdown: "0.03",
      eligible: 1,
      missing: 1,
    },
  ]);
  expect(reads).toBeLessThanOrEqual(scope.closed.length);
});

it("compares each group on its own daily curve with incomplete and zero results", () => {
  const s = snapshot();
  s.projection.strategies = [
    strategy({ id: "a", brokerPnl: "20", closeDate: "2026-09-01" }),
    strategy({ id: "b", brokerPnl: "-12", closeDate: "2026-09-02" }),
    strategy({ id: "c", brokerPnl: "3", closeDate: "2026-09-02" }),
    strategy({ id: "d", brokerPnl: "0", closeDate: "2026-09-03" }),
    strategy({ id: "e", brokerPnl: null, closeDate: "2026-09-04" }),
    strategy({
      id: "f",
      type: "short_put",
      brokerPnl: "100",
      closeDate: "2026-09-02",
    }),
    strategy({
      id: "g",
      type: "long_put",
      brokerPnl: null,
      closeDate: "2026-09-03",
    }),
  ];
  const result = AnalyticsResponseSchema.parse(
    aggregateAnalytics(s, {
      unit: "strategy",
      currency: "USD",
      basis: "broker",
    }),
  );
  expect(result.byStrategyType).toMatchObject([
    {
      label: "short_put",
      profitFactor: { state: "no-losses" },
      maxDrawdown: "0",
    },
    {
      label: "stock",
      closed: 5,
      eligible: 4,
      missing: 1,
      averagePnl: "2.75",
      averageLoss: "-12",
      averageWin: "11.5",
      winRatePct: "50",
      profitFactor: { state: "finite", value: "1.916666666667" },
      maxDrawdown: "9",
    },
    {
      label: "long_put",
      averagePnl: null,
      profitFactor: { state: "unavailable" },
      maxDrawdown: null,
    },
  ]);
  const { csv } = serializeAnalyticsCsv(
    s,
    parseExportQuery({
      unit: "strategy",
      basis: "broker",
      currency: "USD",
      dataset: "summary",
      expectedBuildId: "build",
    }),
  );
  expect(csv).toContain('"strategyType","value:stock","averagePnl","2.75"');
  expect(csv).toContain(
    '"strategyType","value:short_put","profitFactor","no-losses"',
  );
  expect(csv).toContain('"underlying","__unknown__","maxDrawdown","0"');
  expect(result.byUnderlying[0]).toMatchObject({
    closed: 7,
    eligible: 5,
    maxDrawdown: "0",
    averagePnl: "22.2",
  });
});
