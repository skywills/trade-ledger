import { expect, it } from "vitest";
import {
  ALGORITHM_VERSION,
  activeProjection,
  rebuild,
} from "../../src/server/builds/service.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import {
  buildExecutionTable,
  executionRow,
  fixtures,
} from "../fixtures/scenarios.js";
import { analyticsApp } from "../helpers/analytics-app.js";

it("serves option-seller metrics for imported short puts and counts spreads as excluded", async () => {
  const t = await analyticsApp();
  try {
    // One cash-secured put: sold for 120 gross (119 net) on Tue 2026-09-01,
    // 45 days before expiry, bought back for 40 gross (41 net) ten days later.
    const leg = {
      ClientAccountID: "SIM-S",
      AssetClass: "OPT",
      Symbol: "ZED",
      UnderlyingSymbol: "ZED",
      Conid: "7001",
      CurrencyPrimary: "USD",
      Expiry: "2026-10-16",
      Strike: "50",
      "Put/Call": "P",
      Multiplier: "100",
    };
    const put = buildExecutionTable([
      executionRow({
        ...leg,
        TradeDate: "2026-09-01",
        DateTime: "2026-09-01 10:00:00",
        Quantity: "-1",
        TradePrice: "1.2",
        Proceeds: "120",
        IBCommission: "-1",
        NetCash: "119",
        "Notes/Codes": "O",
        IBExecID: "EXEC-S-1",
        TradeID: "TRADE-S-1",
      }),
      executionRow({
        ...leg,
        TradeDate: "2026-09-11",
        DateTime: "2026-09-11 10:00:00",
        Quantity: "1",
        TradePrice: "0.4",
        Proceeds: "-40",
        IBCommission: "-1",
        NetCash: "-41",
        FifoPnlRealized: "78",
        "Notes/Codes": "C",
        IBExecID: "EXEC-S-2",
        TradeID: "TRADE-S-2",
      }),
    ]);
    for (const [filename, bytes] of [
      ["put.csv", put],
      ["spread.csv", fixtures.spread],
    ] as const) {
      const preview = await previewImport(t.store, {
        filename,
        bytes,
        timezone: "UTC",
      });
      await commitImport(t.store, preview.id);
    }
    await rebuild(t.store, {
      mode: "full",
      parserVersion: "flex-v1",
      algorithmVersion: ALGORITHM_VERSION,
      signal: new AbortController().signal,
    });
    for (const unit of ["strategy", "lifecycle"]) {
      const result = await t.app.inject(
        `/api/analytics/insights?currency=USD&unit=${unit}&expectedBuildId=${activeProjection(t.store).buildId}`,
      );
      expect(result.statusCode).toBe(200);
      const url = `/api/analytics/premiums?currency=USD&unit=${unit}&from=2026-09-11&to=2026-09-11`;
      expect((await t.app.inject(url)).statusCode).toBe(400);
      expect(
        (await t.app.inject(`${url}&expectedBuildId=old`)).statusCode,
      ).toBe(409);
      const premium = await t.app.inject(
        `${url}&expectedBuildId=${activeProjection(t.store).buildId}`,
      );
      expect(premium.json().total).toMatchObject({
        opening: "0",
        buybacks: "-41",
        commission: "-1",
        net: "-41",
        credit: "119",
        kept: "78",
        pnl: "78",
      });
      const { seller } = result.json().options;
      // 119 ÷ (50 × 100), then × 365 ÷ 10 days
      expect(seller.puts).toMatchObject({
        trades: 1,
        premium: "119",
        base: "5000",
        returnPct: "2.38",
        annualisedPct: "86.87",
        sameDay: { trades: 0, returnPct: null },
      });
      expect(seller.calls).toMatchObject({ trades: 0, returnPct: null });
      // (119 - 41) ÷ 119, and fees 2 ÷ gross 120
      expect(seller.capture).toEqual({
        collected: "119",
        kept: "78",
        pct: "65.546218487395",
      });
      expect(seller.feeDrag).toMatchObject({
        fees: "2",
        grossPremium: "120",
        pct: "1.666666666667",
        missing: 0,
      });
      expect(seller.total).toMatchObject({ trades: 1, wins: 1, pnl: "78" });
      const only = (rows: Array<{ label: string; trades: number }>) =>
        rows.filter((r) => r.trades).map((r) => r.label);
      expect(only(seller.outcomes)).toEqual(["Bought back"]);
      expect(only(seller.dte)).toEqual(["22–45"]);
      expect(only(seller.weekdays)).toEqual(["Tuesday"]);
      expect(seller.coverage).toEqual({
        candidates: 2,
        included: 1,
        exclusions: [{ reason: "multi_leg", count: 1 }],
      });
    }
    const filtered = await t.app.inject(
      `/api/analytics/insights?currency=USD&unit=strategy&from=2026-09-12&expectedBuildId=${activeProjection(t.store).buildId}`,
    );
    expect(filtered.json().options.seller.total.trades).toBe(0);
    expect(filtered.json().options.seller.puts.returnPct).toBeNull();
  } finally {
    await t.close();
  }
});
