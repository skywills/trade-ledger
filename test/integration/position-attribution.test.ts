import Fastify from "fastify";
import { afterEach, beforeEach, expect, it } from "vitest";
import { performanceAttribution } from "../../src/server/analytics/attribution.js";
import { parseAnalyticsQuery } from "../../src/server/analytics/query.js";
import { resolveScope } from "../../src/server/analytics/scope.js";
import { readAnalyticsSnapshot } from "../../src/server/analytics/snapshot.js";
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
      optionLeg("short", { IBCommission: "-1" }),
      optionLeg("cover", {
        IBCommission: "-0.5",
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
    expect(report.quality).toMatchObject({
      fills: 2,
      commission: "-1.5",
      taxes: null,
      commissionKnown: 2,
      days: 7,
      perDay: "21.285714285714",
      exits: [{ label: "Bought back before expiry", trades: 1, pct: "75" }],
    });
    expect(report.groups.pop()).toEqual({
      dimension: "Recurring mistakes",
      rows: [],
    });
    expect(report.groups).toHaveLength(8);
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
it("keeps dated signed valuations apart from current quantities and suppresses incomplete totals", async () => {
  const p = await previewImport(t.store, {
    filename: "marks.csv",
    timezone: "UTC",
    bytes: Buffer.from(
      [
        "ClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,Conid,Quantity,MarkPrice,PositionValue,FifoPnlUnrealized",
        "SIM-S,20260901,USD,STK,ABC,123,2,11.25,22.5,2.5",
        "SIM-S,20260901,USD,OPT,XYZ,321,-1,0.1,-10,-1.25",
        "SIM-S,20260901,EUR,STK,ABC,124,1,11,bad,0",
        "SIM-S,20260902,USD,STK,ABC,123,1,11,11,1",
        "SIM-S,20260902,USD,STK,ABC,123,1,11,11,1",
      ].join("\n"),
    ),
  });
  await commitImport(t.store, p.id);
  const id = await importAndBuild(t.store, [stockRow("later")]);
  const r = (
    await app.inject(`/api/insights/positions?expectedBuildId=${id}`)
  ).json();
  expect(r.statements).toMatchObject([
    { blocked: true, net: null, gross: null, unrealized: null },
    { currency: "EUR", net: null, gross: null, unrealized: "0" },
    {
      blocked: true,
      net: "12.5",
      gross: "32.5",
      unrealized: "1.25",
      marks: [{ mark: "11.25" }, { value: "-10" }],
    },
  ]);
});
it("isolates rejected summaries from other dated books, ignoring lot detail", async () => {
  const p = await previewImport(t.store, {
    filename: "history.csv",
    timezone: "UTC",
    bytes: Buffer.from(
      [
        "ClientAccountID,ReportDate,CurrencyPrimary,AssetClass,Symbol,Conid,Quantity,Mark Price,Position Value,FIFO P/L Unrealized,LevelOfDetail",
        "SIM-S,20260901,USD,STK,ABC,123,2,11,22,2,SUMMARY",
        "SIM-S,20260901,USD,STK,ABC,123,2,11,22,2,LOT",
        "OTHER,20260901,USD,STK,ABC,123,bad,11,22,2,SUMMARY",
        "SIM-S,20260902,USD,STK,ABC,123,1,11,11,1,SUMMARY",
        "SIM-S,20260902,USD,STK,DEF,124,bad,11,11,1,SUMMARY",
      ].join("\n"),
    ),
  });
  await commitImport(t.store, p.id);
  const id = await importAndBuild(t.store, [stockRow("a")]);
  const result = (
    await app.inject(`/api/insights/positions?expectedBuildId=${id}`)
  ).json();
  expect(result.statements).toMatchObject([
    { net: null, incomplete: true },
    { net: "22", unrealized: "2", incomplete: false },
  ]);
});
it("counts recurring tags once per close, splits common fees and keeps same-day trades out of holding efficiency", async () => {
  await importAndBuild(t.store, [
    optionLeg("a", { IBCommission: "-1" }),
    optionLeg("b", { IBCommission: "-1", DateTime: "2026-09-03 11:00:00" }),
    optionLeg("both", {
      "Notes/Codes": "C",
      Quantity: "2",
      IBCommission: "-3",
      NetCash: "-100",
      FifoPnlRealized: "300",
      DateTime: "2026-09-03 13:00:00",
    }),
  ]);
  const snapshot = readAnalyticsSnapshot(t.store);
  const strategyTags = new Map(
    snapshot.projection?.strategies.map((s, i) => [
      s.id,
      {
        setup: null,
        tags: [],
        mistakes: i ? ["late", "size"] : ["late", "size", "once"],
      },
    ]),
  );
  const scope = resolveScope(
    { ...snapshot, strategyTags },
    parseAnalyticsQuery({
      unit: "strategy",
      currency: "USD",
      basis: "reconstructed",
    }),
  );
  const report = performanceAttribution(scope);
  expect(report.quality).toMatchObject({
    fills: 3,
    commission: "-5",
    sameDay: 2,
    days: 0,
    perDay: null,
  });
  expect(
    report.groups.find((g) => g.dimension === "Recurring mistakes")?.rows,
  ).toMatchObject([
    { label: "late", closed: 2, pnl: "300" },
    { label: "size", closed: 2, pnl: "300" },
  ]);
  expect(
    performanceAttribution({ ...scope, closed: scope.closed.slice(0, 1) })
      .quality,
  ).toMatchObject({ fills: 2, commission: "-2.5" });
});
