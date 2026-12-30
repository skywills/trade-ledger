import { parse } from "csv-parse/sync";
import { describe, expect, it } from "vitest";
import { serializeAnalyticsCsv } from "../../src/server/analytics/csv.js";
import { selectAnalyticsDetails } from "../../src/server/analytics/details.js";
import {
  parseAnalyticsQuery,
  parseDetailQuery,
  parseExportQuery,
} from "../../src/server/analytics/query.js";
import { resolveScope } from "../../src/server/analytics/scope.js";
import {
  execution,
  performanceFixture,
  snapshot,
} from "../fixtures/analytics.js";

describe("analytics CSV", () => {
  it("escapes text, neutralizes formulas, and retains signed exact decimals", () => {
    const s = snapshot();
    s.ledger.executions = [
      execution({
        key: "e",
        instrument: { ...execution().instrument, symbol: ' =HYPERLINK("x")' },
        netCash: "-140.60",
        rawDateTime: 'a,"b"\r\nc',
      }),
    ];
    const out = serializeAnalyticsCsv(
      s,
      parseExportQuery({
        unit: "strategy",
        currency: "USD",
        dataset: "transactions",
      }),
    );
    const rows = parse(out.csv, { columns: true }) as Record<string, string>[];
    expect(rows[0]?.symbol).toBe('\' =HYPERLINK("x")');
    expect(rows[0]?.netCash).toBe("-140.60");
    expect(rows[0]?.rawDateTime).toBe('a,"b"\r\nc');
    expect(rows[0]?.buildId).toBe("build");
    expect(rows[0]?.basis).toBe("broker");
  });
  it("exports every selected strategy and rectangular summary with coverage", () => {
    const s = performanceFixture();
    const rows = parse(
      serializeAnalyticsCsv(
        s,
        parseExportQuery({
          unit: "strategy",
          currency: "USD",
          dataset: "strategies",
          outcome: "win",
        }),
      ).csv,
      { columns: true },
    );
    expect(rows).toHaveLength(481);
    const all = parse(
      serializeAnalyticsCsv(
        s,
        parseExportQuery({
          unit: "strategy",
          currency: "USD",
          dataset: "summary",
        }),
      ).csv,
    );
    expect(all[0]).toEqual([
      "section",
      "key",
      "metric",
      "value",
      "unit",
      "campaignId",
      "account",
      "currency",
      "from",
      "to",
      "basis",
      "buildId",
      "ledgerId",
      "generatedAt",
      "filterAccount",
      "filterSymbol",
      "filterUnderlying",
      "filterAssetClass",
      "filterStrategyType",
      "filterTag",
      "filterSetup",
      "filterMistake",
      "scope",
      "outcome",
      "groupBy",
      "group",
      "filterDate",
      "coverageKnown",
      "coverageTotal",
    ]);
    expect(all.every((r: string[]) => r.length === 29)).toBe(true);
    expect(
      all.some((r: string[]) => r[2] === "pnl" && r[3] === "10456.24"),
    ).toBe(true);
  });
  it("keeps headers for empty exports and rejects stale provenance", () => {
    expect(
      parse(
        serializeAnalyticsCsv(
          snapshot(),
          parseExportQuery({ unit: "strategy", dataset: "strategies" }),
        ).csv,
      ),
    ).toHaveLength(1);
    expect(() =>
      serializeAnalyticsCsv(
        performanceFixture(),
        parseExportQuery({
          unit: "strategy",
          dataset: "summary",
          expectedBuildId: "old",
        }),
      ),
    ).toThrow();
  });
});

describe.each(["strategy", "lifecycle"] as const)(
  "account scope in %s mode",
  (unit) => {
    function fixture() {
      const s = snapshot();
      s.projection.lifecycles = {
        version: 1,
        lifecycles: [],
        members: [],
        issues: [],
        suggestions: [],
        campaigns: [],
        valuations: [],
      };
      s.ledger.executions = ["B", "A", "C", ""].map((account, i) =>
        execution({
          account,
          key: String(i),
          currency: account === "C" ? "EUR" : "USD",
        }),
      );
      return s;
    }
    it("defaults within account independently of dates and keeps explicit snapshot currencies", () => {
      const s = fixture();
      const resolve = (patch: Record<string, string>) =>
        resolveScope(s, parseAnalyticsQuery({ unit, account: "A", ...patch }));
      expect(resolve({}).options).toMatchObject({
        accounts: ["A", "B", "C"],
        currencies: ["USD"],
      });
      expect(resolve({}).executions.map((e) => e.key)).toEqual(["1"]);
      expect(resolve({ from: "2027-01-01" }).query.currency).toBe("USD");
      expect(resolve({ currency: "EUR" }).executions).toEqual([]);
      expect(resolve({ currency: "EUR" }).query.currency).toBe("EUR");
    });
    it.each([
      { currency: "USD" },
      { account: "A" },
      { account: "A", currency: "USD" },
    ])("retains execution accounts and detail ordering for %o", (patch) => {
      const s = fixture();
      const filters = { unit, ...patch };
      const details = selectAnalyticsDetails(
        s,
        parseDetailQuery({ ...filters, kind: "transactions" }),
      );
      if (details.kind !== "transactions") throw Error("Wrong dataset");
      const rows = parse(
        serializeAnalyticsCsv(
          s,
          parseExportQuery({ ...filters, dataset: "transactions" }),
        ).csv,
        { columns: true },
      ) as Record<string, string>[];
      expect(rows.map((r) => [r.key, r.account, r.filterAccount])).toEqual(
        details.items.map((e) => [e.key, e.account, patch.account ?? ""]),
      );
      expect(rows.map((r) => r.account)).toEqual(
        patch.account ? ["A"] : ["B", "A", ""],
      );
    });
  },
);
it("includes normalized scope in summary metadata", () => {
  const rows = parse(
    serializeAnalyticsCsv(
      snapshot(),
      parseExportQuery({
        dataset: "summary",
        unit: "strategy",
        symbol: "BRK B",
        underlying: "value:BRK-B",
        strategyType: "stock",
        assetClass: "STK",
      }),
    ).csv,
    { columns: true },
  );
  expect(rows[0]).toMatchObject({
    filterSymbol: "BRK.B",
    filterUnderlying: "value:BRK.B",
    filterStrategyType: "stock",
    filterAssetClass: "STK",
    scope: "closed",
  });
});

it("exports transaction details without evaluating unrelated closed performance", () => {
  const s = performanceFixture();
  let reads = 0;
  for (const row of s.projection.strategies) {
    const pnl = row.brokerPnl;
    Object.defineProperty(row, "brokerPnl", {
      get() {
        reads++;
        return pnl;
      },
    });
  }
  s.ledger.executions = [execution()];
  const rows = parse(
    serializeAnalyticsCsv(
      s,
      parseExportQuery({
        unit: "strategy",
        dataset: "transactions",
        date: "2026-09-20",
        groupBy: "event",
        group: "trade",
      }),
    ).csv,
    { columns: true },
  );
  expect(reads).toBe(0);
  expect(rows[0]).toMatchObject({
    filterDate: "2026-09-20",
    groupBy: "event",
    group: "trade",
    scope: "closed",
  });
});

describe("analytics CSV tag filters", () => {
  const tagged = () => {
    const s = performanceFixture();
    const first = s.projection.strategies[0]?.id ?? "";
    return {
      ...s,
      strategyTags: new Map([
        [first, { setup: "wheel", mistakes: ["fomo"], tags: ["earnings"] }],
      ]),
    };
  };
  const summary = (filters: Record<string, string>) =>
    parse(
      serializeAnalyticsCsv(
        tagged(),
        parseExportQuery({
          unit: "strategy",
          currency: "USD",
          dataset: "summary",
          ...filters,
        }),
      ).csv,
      { columns: true },
    ) as Record<string, string>[];

  it("breaks the summary down by setup, mistake category and tag", () => {
    const rows = summary({});
    for (const [section, key] of [
      ["byTag", "value:earnings"],
      ["bySetup", "value:wheel"],
      ["byMistake", "value:fomo"],
    ])
      expect(
        rows.filter((r) => r.section === section && r.key === key),
      ).not.toHaveLength(0);
  });

  it("applies the tag filters and records them", () => {
    const rows = summary({ tag: "earnings", setup: "wheel", mistake: "fomo" });
    expect(rows[0]).toMatchObject({
      filterTag: "earnings",
      filterSetup: "wheel",
      filterMistake: "fomo",
    });
    expect(
      rows.find((r) => r.section === "performance" && r.metric === "closed")
        ?.value,
    ).toBe("1");
  });
});
