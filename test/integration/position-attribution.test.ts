import Fastify from "fastify";
import { afterEach, beforeEach, expect, it } from "vitest";
import { registerAnalyticsRoutes } from "../../src/server/http/routes-analytics.js";
import { registerInsightRoutes } from "../../src/server/http/routes-insights.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import {
  importAndBuild,
  optionLeg,
  stockRow,
} from "../helpers/insight-fixtures.js";
import { createTestStore } from "../helpers/store.js";

let t: Awaited<ReturnType<typeof createTestStore>>;
let app: ReturnType<typeof Fastify>;
beforeEach(async () => {
  t = await createTestStore();
  app = Fastify();
  registerInsightRoutes(app, t.store);
  await registerAnalyticsRoutes(app, t.store);
});
afterEach(async () => {
  await app.close();
  await t.dispose();
});
async function statement(...rows: string[]) {
  const csv = [
    "Account ID,Report Date,Currency,Asset Class,Symbol,Conid,Quantity,Level of Detail",
    ...rows,
  ].join("\n");
  const p = await previewImport(t.store, {
    filename: "open.csv",
    timezone: "UTC",
    bytes: Buffer.from(csv),
  });
  const saved = await commitImport(t.store, p.id);
  return saved.importId;
}
it("compares dated summary positions once per source without changing journal quantities", async () => {
  const importId = await statement(
    "SIM-S,20260903,USD,STK,ABC,123,1.00,SUMMARY",
    "SIM-S,20260903,USD,OPT,TEST 100P,771001,-2,SUMMARY",
    "SIM-S,20260903,USD,STK,DEF,,1.25,SUMMARY",
    "SIM-S,20260831,USD,STK,ABC,123,5,SUMMARY",
    "OTHER,20260903,USD,STK,ABC,123,12,SUMMARY",
    "SIM-S,20260903,USD,STK,ABC,123,1,LOT",
    "SIM-S,20260903,USD,STK,ABC,123,1,000,SUMMARY",
  );
  const id = await importAndBuild(t.store, [
    stockRow("a"),
    optionLeg("b"),
    stockRow("c", { Symbol: "XYZ", Conid: "999", IBOrderID: "other" }),
  ]);
  const path = "/api/insights/positions?account=SIM-S&expectedBuildId=";
  expect((await app.inject(`${path}wrong`)).statusCode).toBe(409);
  const r = await app.inject(path + id);
  expect(r.statusCode).toBe(200);
  const { statements, rejected } = r.json();
  expect(rejected).toHaveLength(2);
  expect(statements).toHaveLength(2);
  expect(statements[0]).toMatchObject({ date: "2026-09-03", importId });
  expect(statements[0].rows).toHaveLength(4);
  expect(statements[0].rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        status: "Matched",
        journal: "1",
        broker: "1",
        rowNumber: 2,
      }),
      expect.objectContaining({
        status: "Quantity mismatch",
        journal: "-1",
        broker: "-2",
        difference: "1",
      }),
      expect.objectContaining({
        status: "Statement only",
        broker: "1.25",
        journal: null,
      }),
      expect.objectContaining({
        status: "Journal only",
        journal: "1",
        broker: null,
      }),
    ]),
  );
  expect(statements[1]).toMatchObject({ blocked: true, rows: [] });
  await statement("SIM-S,20260904,USD,STK,ABC,123,2,SUMMARY");
  expect((await app.inject(path + id)).statusCode).toBe(409);
});
it("flags conflicting summaries and uses exact stock symbols when Conid is absent", async () => {
  await statement(
    "SIM-S,20260903,USD,STK,ABC,,1,SUMMARY",
    "SIM-S,20260903,USD,STK,XYZ,992,3,SUMMARY",
    "SIM-S,20260903,USD,STK,XYZ,992,5,SUMMARY",
  );
  const id = await importAndBuild(t.store, [stockRow("a")]);
  const r = await app.inject(`/api/insights/positions?expectedBuildId=${id}`);
  expect(
    r
      .json()
      .statements[0].rows.map((x: { status: string }) => x.status)
      .sort(),
  ).toEqual(["Ambiguous", "Ambiguous", "Matched"]);
});
it.each(["strategy", "lifecycle"])(
  "attributes each %s once across views, respecting scope and basis",
  async (unit) => {
    const id = await importAndBuild(t.store, [
      optionLeg("short"),
      optionLeg("cover", {
        "Notes/Codes": "C",
        Quantity: "1",
        NetCash: "-50",
        FifoPnlRealized: "149",
        TradeDate: "2026-09-10",
        DateTime: "2026-09-10 13:00:00",
      }),
      stockRow("still-open"),
    ]);
    const path = `/api/analytics/attribution?expectedBuildId=${id}&unit=${unit}&currency=USD`;
    const res = await app.inject(path);
    expect(res.statusCode).toBe(200);
    const report = res.json();
    expect(report.premium).toMatchObject({ credit: "200", kept: "150" });
    expect(report.groups).toHaveLength(7);
    expect(report.units).toHaveLength(1);
    for (const g of report.groups) expect(g.rows[0].unitIndexes).toEqual([0]);
    for (const g of report.groups)
      expect(g.rows).toMatchObject([
        { closed: 1, pnl: "149", eligible: 1, missing: 0 },
      ]);
    expect(report.groups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dimension: "Entry DTE",
          rows: [expect.objectContaining({ label: "91+ days" })],
        }),
        expect.objectContaining({
          dimension: "Closing month",
          rows: [expect.objectContaining({ label: "2026-09" })],
        }),
      ]),
    );
    expect(
      (await app.inject(`${path}&basis=reconstructed`)).json().groups[0].rows[0]
        .pnl,
    ).toBe("150");
    expect(
      (await app.inject(`${path}&to=2026-09-09`)).json().groups[0].rows,
    ).toEqual([]);
  },
);
it("shows populated statement sections and dates before committing", async () => {
  const p = await previewImport(t.store, {
    filename: "coverage.csv",
    timezone: "UTC",
    bytes: Buffer.from(
      [
        "ClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,Position,LevelOfDetail",
        "A,20260904,USD,STK,BRK B,1,SUMMARY",
        "ClientAccountID,FromDate,ToDate,StartingValue,EndingValue",
        "A,20260901,20260903,1,1",
      ].join("\n"),
    ),
  });
  expect(p.capabilities).toEqual(
    expect.arrayContaining(["section:OpenPositions", "section:ChangeInNAV"]),
  );
  expect(p.activity).toEqual({ from: "2026-09-01", to: "2026-09-04" });
  expect(p.counts).toMatchObject({ summaries: 2, executions: 0 });
});
it("matches complete option terms across decimal formats and separates conflicting Conids", async () => {
  const p = await previewImport(t.store, {
    filename: "terms.csv",
    timezone: "UTC",
    bytes: Buffer.from(
      [
        "ClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,UnderlyingSymbol,Expiry,Strike,Put/Call,Multiplier,Conid,Quantity,LevelOfDetail",
        "SIM-S,20260904,USD,OPT,TEST 100P,TEST,20261218,100.000,P,100.0,991,-1,SUMMARY",
        "SIM-S,20260904,USD,STK,ABC,,,,,,995,1,SUMMARY",
        "SIM-S,20260904,USD,OPT,TEST 100P,TEST,20261218,100,P,100,,-1,LOT",
      ].join("\n"),
    ),
  });
  await commitImport(t.store, p.id);
  const id = await importAndBuild(t.store, [
    optionLeg("a", { Conid: "", Strike: "100.00", Symbol: "TEST 100P" }),
    stockRow("b"),
  ]);
  const res = await app.inject(`/api/insights/positions?expectedBuildId=${id}`);
  expect(
    res
      .json()
      .statements[0].rows.map((r: { status: string }) => r.status)
      .sort(),
  ).toEqual(["Journal only", "Matched", "Statement only"]);
});
it("compares an OCC option reopened on its close date without a statement multiplier", async () => {
  const p = await previewImport(t.store, {
    filename: "positions.csv",
    timezone: "UTC",
    bytes: Buffer.from(
      [
        "ClientAccountID,CurrencyPrimary,AssetClass,Symbol,Conid,UnderlyingSymbol,Strike,Expiry,Put/Call,ReportDate,Quantity,MarkPrice,PositionValue,FifoPnlUnrealized",
        "SIM-S,USD,OPT,TEST  261218P00100000,551,TEST,100,20261218,P,20260930,-1,1,-100,0",
      ].join("\n"),
    ),
  });
  await commitImport(t.store, p.id);
  const terms = { Conid: "", Symbol: "TEST  261218P00100000" };
  const id = await importAndBuild(t.store, [
    optionLeg("first", terms),
    optionLeg("cover", {
      ...terms,
      DateTime: "2026-09-03 11:00:00",
      Quantity: "1",
      "Notes/Codes": "C",
      NetCash: "-100",
      FifoPnlRealized: "100",
    }),
    optionLeg("second", { ...terms, DateTime: "2026-09-03 12:00:00" }),
  ]);
  const r = await app.inject(`/api/insights/positions?expectedBuildId=${id}`);
  expect(r.json().statements[0].rows).toMatchObject([
    { status: "Matched", broker: "-1", journal: "-1" },
  ]);
});
