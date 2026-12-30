import { describe, expect, it } from "vitest";
import { aggregateAnalytics } from "../../src/server/analytics/aggregate.js";
import { resolveScope } from "../../src/server/analytics/scope.js";
import type { TaggedSnapshot } from "../../src/server/analytics/tags.js";
import {
  AnalyticsQuerySchema,
  AnalyticsResponseSchema,
} from "../../src/shared/analytics.js";
import type { Lifecycle } from "../../src/shared/lifecycles.js";
import type { TradeTags } from "../../src/shared/trade-tags.js";
import { execution, snapshot, strategy } from "../fixtures/analytics.js";

const tags = (patch: Partial<TradeTags>): TradeTags => ({
  setup: null,
  mistakes: [],
  tags: [],
  ...patch,
});

/** Four closed strategies, one execution each; `d` is untagged. */
function strategyFixture(): TaggedSnapshot {
  const s = snapshot();
  const pnl = { a: "100", b: "-40", c: "25", d: "7" };
  s.projection.strategies = Object.entries(pnl).map(([id, brokerPnl]) =>
    strategy({ id, brokerPnl }),
  );
  s.ledger.executions = Object.keys(pnl).map((key) =>
    execution({ key, netCash: "1" }),
  );
  s.projection.allocations = Object.keys(pnl).map((id) => ({
    strategyId: id,
    executionKey: id,
    quantity: "1",
    netCash: "1",
    brokerPnl: null,
    pnlEstimated: false,
    role: "close" as const,
  }));
  return {
    ...s,
    strategyTags: new Map([
      ["a", tags({ setup: "wheel", tags: ["earnings", "a+"] })],
      [
        "b",
        tags({ setup: "breakout", mistakes: ["fomo"], tags: ["earnings"] }),
      ],
      ["c", tags({ mistakes: ["fomo", "oversized"] })],
    ]),
  };
}
const byStrategy = {
  currency: "USD",
  unit: "strategy",
  basis: "broker",
} as const;
const row = (rows: { key: string }[] | undefined, key: string) =>
  rows?.find((entry) => entry.key === key);

describe("analytics by tag", () => {
  it("counts a trade in every one of its tag groups and adds an untagged group", () => {
    const result = aggregateAnalytics(strategyFixture(), byStrategy);
    expect(result.byTag?.map((r) => [r.key, r.label, r.closed, r.pnl])).toEqual(
      [
        ["value:a+", "a+", 1, "100"],
        ["value:earnings", "earnings", 2, "60"],
        ["__untagged__", "Untagged", 2, "32"],
      ],
    );
    // The groups overlap: their trade counts exceed the four closed trades.
    const counted = (result.byTag ?? []).reduce((n, r) => n + r.closed, 0);
    expect(counted).toBe(5);
    expect(result.performance.closed).toBe(4);
    expect(result.performance.pnl).toBe("92");
  });

  it("breaks down by setup and by mistake category with their own untagged groups", () => {
    const result = aggregateAnalytics(strategyFixture(), byStrategy);
    expect(
      result.bySetup?.map((r) => [r.key, r.label, r.closed, r.pnl]),
    ).toEqual([
      ["value:wheel", "wheel", 1, "100"],
      ["__untagged__", "No setup", 2, "32"],
      ["value:breakout", "breakout", 1, "-40"],
    ]);
    expect(row(result.byMistake, "value:fomo")).toMatchObject({
      closed: 2,
      pnl: "-15",
      wins: 1,
      losses: 1,
    });
    expect(row(result.byMistake, "value:oversized")).toMatchObject({
      closed: 1,
      pnl: "25",
    });
    expect(row(result.byMistake, "__untagged__")).toMatchObject({
      label: "No mistake recorded",
      closed: 2,
      pnl: "107",
    });
  });

  it("keeps a missing P&L unavailable inside a tag group", () => {
    const s = strategyFixture();
    const first = s.projection?.strategies[0];
    if (first) first.brokerPnl = null;
    const group = row(aggregateAnalytics(s, byStrategy).byTag, "value:a+");
    expect(group).toMatchObject({
      closed: 1,
      eligible: 0,
      missing: 1,
      pnl: null,
    });
  });

  it("filters by tag, setup and mistake, case-insensitively", () => {
    const ids = (patch: object) =>
      resolveScope(strategyFixture(), { ...byStrategy, ...patch })
        .closed.map((s) => s.id)
        .sort();
    expect(ids({ tag: " Earnings " })).toEqual(["a", "b"]);
    expect(ids({ setup: "wheel" })).toEqual(["a"]);
    expect(ids({ mistake: "fomo" })).toEqual(["b", "c"]);
    expect(ids({ tag: "earnings", mistake: "fomo" })).toEqual(["b"]);
    expect(ids({ tag: "__untagged__" })).toEqual(["c", "d"]);
    expect(ids({ mistake: "__untagged__" })).toEqual(["a", "d"]);
    expect(ids({ tag: "unused" })).toEqual([]);
  });

  it("scopes totals and executions to the tag filter", () => {
    const scope = resolveScope(strategyFixture(), {
      ...byStrategy,
      tag: "earnings",
    });
    expect(scope.query.tag).toBe("earnings");
    expect(scope.executions.map((e) => e.key).sort()).toEqual(["a", "b"]);
    const result = aggregateAnalytics(strategyFixture(), {
      ...byStrategy,
      tag: "earnings",
    });
    expect(result.performance).toMatchObject({ closed: 2, pnl: "60" });
    expect(result.filters.tag).toBe("earnings");
  });

  it("lists the labels in use as filter options", () => {
    expect(
      aggregateAnalytics(strategyFixture(), byStrategy).options.tags,
    ).toEqual({
      setups: ["breakout", "wheel"],
      mistakes: ["fomo", "oversized"],
      tags: ["a+", "earnings"],
    });
  });

  it("reports tag analytics as unavailable, not untagged, without a tag index", () => {
    const { strategyTags: _omitted, ...bare } = strategyFixture();
    const result = aggregateAnalytics(bare, byStrategy);
    expect(result.byTag).toBeUndefined();
    expect(result.bySetup).toBeUndefined();
    expect(result.byMistake).toBeUndefined();
    expect(result.options.tags).toBeUndefined();
    expect(() => AnalyticsResponseSchema.parse(result)).not.toThrow();
  });

  it("returns a response the shared schema accepts", () => {
    const result = aggregateAnalytics(strategyFixture(), {
      ...byStrategy,
      tag: "earnings",
    });
    const parsed = AnalyticsResponseSchema.parse(result);
    expect(parsed.byTag).toEqual(result.byTag);
    expect(parsed.options.tags).toEqual(result.options.tags);
  });

  it("validates the tag filters of a query", () => {
    expect(
      AnalyticsQuerySchema.safeParse({ tag: "x".repeat(61) }).success,
    ).toBe(false);
    expect(AnalyticsQuerySchema.parse({ tag: " fomo " }).tag).toBe("fomo");
  });
});

describe("lifecycle tag inheritance", () => {
  function lifecycleFixture(): TaggedSnapshot {
    const s = snapshot();
    const parts = ["put", "stock", "call", "solo"];
    s.projection.strategies = parts.map((id) => strategy({ id }));
    s.ledger.executions = parts.map((key) => execution({ key }));
    s.projection.allocations = parts.map((id) => ({
      strategyId: id,
      executionKey: id,
      quantity: "1",
      netCash: "1",
      brokerPnl: null,
      pnlEstimated: false,
      role: "close" as const,
    }));
    const cycle = (
      id: string,
      componentIds: string[],
      brokerPnl: string,
    ): Lifecycle => ({
      ...strategy({ id, brokerPnl }),
      account: "SIM",
      underlyingKey: "STK:A",
      originStrategyType: "cash_secured_put",
      stage: "closed",
      campaignId: null,
      coveredShares: "0",
      uncoveredShares: "0",
      componentIds,
    });
    s.projection.lifecycles = {
      version: 1,
      lifecycles: [
        cycle("wheel-cycle", ["put", "stock", "call"], "300"),
        cycle("solo-cycle", ["solo"], "-50"),
      ],
      members: parts.map((id) => ({
        lifecycleId: id === "solo" ? "solo-cycle" : "wheel-cycle",
        allocation: { strategyId: id, executionKey: id, role: "close" },
        quantity: "1",
        netCash: "1",
        brokerPnl: null,
        estimated: false,
        sources: [],
      })),
      campaigns: [],
      suggestions: [],
      issues: [],
      valuations: [],
    };
    return {
      ...s,
      strategyTags: new Map([
        ["put", tags({ setup: "wheel", tags: ["earnings"] })],
        [
          "call",
          tags({
            setup: "covered call",
            mistakes: ["fomo"],
            tags: ["earnings", "rolled"],
          }),
        ],
      ]),
    };
  }
  const byLifecycle = { currency: "USD", basis: "broker" } as const;

  it("gives a lifecycle the union of its component strategies' tags", () => {
    const result = aggregateAnalytics(lifecycleFixture(), byLifecycle);
    expect(result.byTag?.map((r) => [r.key, r.closed, r.pnl])).toEqual([
      ["value:earnings", 1, "300"],
      ["value:rolled", 1, "300"],
      ["__untagged__", 1, "-50"],
    ]);
    // One lifecycle can carry more than one setup.
    expect(result.bySetup?.map((r) => r.key).sort()).toEqual([
      "__untagged__",
      "value:covered call",
      "value:wheel",
    ]);
    expect(result.options.tags).toEqual({
      setups: ["covered call", "wheel"],
      mistakes: ["fomo"],
      tags: ["earnings", "rolled"],
    });
  });

  it("filters lifecycles by an inherited tag", () => {
    const scope = resolveScope(lifecycleFixture(), {
      ...byLifecycle,
      tag: "rolled",
    });
    expect(scope.closed.map((s) => s.id)).toEqual(["wheel-cycle"]);
    expect(scope.executions.map((e) => e.key).sort()).toEqual([
      "call",
      "put",
      "stock",
    ]);
    expect(
      resolveScope(lifecycleFixture(), {
        ...byLifecycle,
        tag: "__untagged__",
      }).closed.map((s) => s.id),
    ).toEqual(["solo-cycle"]);
  });
});
