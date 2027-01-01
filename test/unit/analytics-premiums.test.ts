import { expect, it } from "vitest";
import { premiumReport } from "../../src/server/analytics/premiums.js";
import { resolveScope } from "../../src/server/analytics/scope.js";
import { PremiumReportSchema } from "../../src/shared/premiums.js";
import { snapshot } from "../fixtures/analytics.js";
import {
  assigned,
  execution,
  fixture,
  protection,
  put,
} from "../fixtures/lifecycles.js";

function report(
  f: ReturnType<typeof fixture>,
  query: Record<string, string> = {},
) {
  return PremiumReportSchema.parse(
    premiumReport(
      resolveScope(snapshot(f), {
        unit: "strategy",
        currency: "USD",
        basis: "broker",
        ...query,
      }),
    ),
  );
}
it("separates roll cash, historical retention, open credits and trailing windows", () => {
  const f = fixture([
    ["old", execution("open", put, "-1", "120", 1, "open")],
    [
      "old",
      { ...execution("buy", put, "1", "-30", 5, "close"), commission: "-1" },
    ],
    ["new", execution("sell", protection, "-2", "240", 5, "open")],
    ["new", execution("partial", protection, "1", "-18", 6, "close")],
    ["long", execution("hedge", put, "1", "-50", 7, "open")],
    [
      "foreign",
      { ...execution("foreign", put, "-1", "77", 7, "open"), currency: "CAD" },
    ],
  ]);
  const r = report(f, { from: "2026-10-05", to: "2027-09-30" });
  expect(r.total).toMatchObject({
    opening: "240",
    buybacks: "-48",
    net: "192",
    credit: "120",
    kept: "90",
    pct: "75",
    commission: "-1",
    feesKnown: 1,
    fills: 3,
  });
  expect(r.days[0]).toMatchObject({ key: "2026-10-05", net: "210" });
  expect(r.open).toMatchObject([
    { contracts: "1", credit: "120", week: "2026-10-12" },
  ]);
  expect(r.months).toHaveLength(12);
  expect(r.months[1]?.avg3).toBeNull();
  expect(r.months[2]?.avg3).toBe("64");
  expect(r.months[5]?.avg6).toBe("32");
  expect(r.months[11]?.avg12).toBe("16");
  expect(r.years.map((y) => y.net)).toEqual(["192", "0"]);
  expect(r.average).toBe("16");
  expect(r.breakeven).toBe(1);
  expect(report(f, { basis: "reconstructed" }).profitable).toBe(1);
});
it("keeps long protection in vertical retention and excludes it from short cash", () => {
  const r = report(
    fixture([
      ["v", execution("short", put, "-1", "300", 1, "open")],
      ["v", execution("hedge", protection, "1", "-100", 1, "open")],
      ["v", execution("buy", put, "1", "-400", 3, "close")],
      ["v", execution("exit", protection, "-1", "50", 4, "close")],
    ]),
  );
  expect(r.total).toMatchObject({
    net: "-100",
    trades: 1,
    credit: "200",
    kept: "-150",
    pct: "-75",
  });
  expect(r.strategies[0]?.kind).toBe("Bull put");
  expect(r.days.at(-1)).toMatchObject({
    key: "2026-10-04",
    net: "0",
    kept: "-150",
  });
  expect(r.negative).toBe(1);
});
it("counts assignment separately from stock purchases and expiries", () => {
  const r = report(assigned());
  expect(r.total).toMatchObject({
    assignments: 1,
    expiries: 0,
    net: "200",
    kept: "200",
  });
  const expiry = report(
    fixture([
      ["x", execution("sell", put, "-1", "100", 1, "open")],
      ["x", execution("expire", put, "1", "0", 16, "close", "expiry")],
    ]),
  );
  expect(expiry.days.at(-1)).toMatchObject({
    expiries: 1,
    net: "0",
    pct: "100",
  });
});

it("keeps a missing realized result out of profitable and losing month counts", () => {
  const f = fixture([
    ["p", execution("write", put, "-1", "60", 1, "open")],
    [
      "p",
      { ...execution("buy", put, "1", "-120", 2, "close"), brokerPnl: null },
    ],
  ]);
  expect(report(f)).toMatchObject({
    negative: 1,
    losing: 0,
    incomplete: 1,
    total: { pnl: null, pct: "-100" },
  });
  expect(report(f, { basis: "reconstructed" })).toMatchObject({
    losing: 1,
    incomplete: 0,
    total: { pnl: "-60" },
  });
});
