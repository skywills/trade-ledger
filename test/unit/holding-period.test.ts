import { expect, it } from "vitest";
import { outcomes } from "../../src/server/analytics/insights.js";
import { strategy } from "../fixtures/analytics.js";

it("includes breakevens and excludes unknown amounts, independent of holding date coverage", () => {
  const dates = [
    "2024-03-01",
    "2024-02-29",
    "2024-02-23",
    "2024-02-22",
    "2023-01-01",
    "2024-03-02",
    null,
  ];
  const pnl = ["6", "-2", "0", null, "-1", "3", null];
  const closed = dates.map((openingDate, i) =>
    strategy({
      openingDate,
      closeDate: "2024-03-01",
      brokerPnl: pnl[i] ?? null,
    }),
  );
  const r = outcomes({ closed, query: { unit: "strategy", basis: "broker" } });
  expect(r.expectancy).toBe("1.2");
  expect(r.payoffRatio).toBe("3");
  expect(r.duration.undated).toBe(2);
  expect(r.duration.buckets.map((x) => x.closed)).toEqual([1, 2, 1, 0, 1]);
  expect(r.duration.buckets[2]?.pnl).toBeNull();
});
it("retains sub-cent losses and withholds payoff ratios without both outcomes", () => {
  const query = { unit: "strategy", basis: "reconstructed" } as const;
  const win = strategy({ reconstructedPnl: "0.00000000000002" });
  const loss = strategy({ reconstructedPnl: "-0.00000000000001" });
  expect(outcomes({ query, closed: [win, loss] }).payoffRatio).toBe("2");
  expect(outcomes({ query, closed: [win] }).payoffRatio).toBeNull();
});
