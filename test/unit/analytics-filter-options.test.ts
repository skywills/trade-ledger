import { describe, expect, it } from "vitest";
import { aggregateAnalytics } from "../../src/server/analytics/aggregate.js";
import { AnalyticsResponseSchema } from "../../src/shared/analytics.js";
import { execution, snapshot, strategy } from "../fixtures/analytics.js";

const call = {
  key: "OPT:MSFT:C390",
  assetClass: "OPT",
  symbol: "MSFT  240216C00390000",
  underlying: "MSFT",
  conid: null,
  expiry: "2024-02-16",
  strike: "390",
  putCall: "C" as const,
  multiplier: "100",
};
const stock = (symbol: string) => ({
  ...execution().instrument,
  key: `STK:${symbol}`,
  symbol,
  underlying: symbol,
});

function fixture() {
  const s = snapshot();
  s.projection.strategies = [
    strategy({
      id: "held-call",
      status: "open",
      closeDate: null,
      positions: [{ instrumentKey: call.key, quantity: "-1" }],
    }),
    strategy({
      id: "held-stock",
      status: "partially_closed",
      closeDate: null,
      positions: [
        { instrumentKey: "STK:MSFT", quantity: "100" },
        { instrumentKey: "STK:GONE", quantity: "0" },
      ],
    }),
    strategy({ id: "done", closeDate: "2026-03-14" }),
    strategy({
      id: "eur-open",
      currency: "EUR",
      status: "open",
      closeDate: null,
      positions: [{ instrumentKey: "STK:SAP", quantity: "5" }],
    }),
  ];
  s.ledger.executions = [
    execution({ key: "c", instrument: call, date: "2026-02-01" }),
    execution({ key: "m", instrument: stock("MSFT"), date: "2026-02-02" }),
    execution({ key: "g", instrument: stock("GONE"), date: "2026-04-09" }),
    execution({ key: "old", instrument: stock("OLD"), date: "2025-01-05" }),
    execution({
      key: "s",
      instrument: stock("SAP"),
      currency: "EUR",
      date: "2026-06-30",
    }),
  ];
  return s;
}
const usd = { currency: "USD", unit: "strategy", basis: "broker" } as const;

describe("filter options", () => {
  it("lists only contracts that are currently held, with their parts", () => {
    const { options } = aggregateAnalytics(fixture(), usd);
    expect(options.openHoldings).toEqual([
      {
        symbol: "MSFT",
        underlying: "MSFT",
        expiry: null,
        strike: null,
        putCall: null,
      },
      {
        symbol: "MSFT  240216C00390000",
        underlying: "MSFT",
        expiry: "2024-02-16",
        strike: "390",
        putCall: "C",
      },
    ]);
    expect(options.symbols).toContain("OLD");
  });
  it("keeps the holdings list when a symbol filter is applied", () => {
    const { options } = aggregateAnalytics(fixture(), {
      ...usd,
      symbol: "MSFT",
    });
    expect(options.openHoldings).toHaveLength(2);
  });
  it("reports the latest activity date regardless of the selected period", () => {
    const data = aggregateAnalytics(fixture(), {
      ...usd,
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(data.transactions.executions).toBe(0);
    expect(data.options.latestActivityDate).toBe("2026-04-09");
    expect(
      aggregateAnalytics(fixture(), { ...usd, currency: "EUR" }).options
        .latestActivityDate,
    ).toBe("2026-06-30");
  });
  it("has no latest activity without data", () => {
    expect(
      aggregateAnalytics(snapshot(), { unit: "strategy", basis: "broker" })
        .options.latestActivityDate,
    ).toBeNull();
  });
  it("accepts responses from before these options existed", () => {
    const data = aggregateAnalytics(fixture(), usd);
    const {
      openHoldings: _holdings,
      latestActivityDate: _latest,
      ...options
    } = data.options;
    const parsed = AnalyticsResponseSchema.parse({ ...data, options });
    expect(parsed.options.openHoldings).toEqual([]);
    expect(parsed.options.latestActivityDate).toBeNull();
  });
});
