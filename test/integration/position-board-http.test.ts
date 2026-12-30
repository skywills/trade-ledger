import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerPositionRoutes } from "../../src/server/http/routes-positions.js";
import type { AppError } from "../../src/shared/errors.js";
import { PositionBoardResponseSchema } from "../../src/shared/positions.js";
import { buildExecutionTable, executionRow } from "../fixtures/scenarios.js";
import { seedLedger } from "../helpers/chat.js";
import { createTestStore, type TestStore } from "../helpers/store.js";

const open: Array<{ app: FastifyInstance; t: TestStore }> = [];
afterEach(async () => {
  for (const { app, t } of open.splice(0)) {
    await app.close();
    await t.dispose();
  }
});

async function emptyApp() {
  const t = await createTestStore();
  const app = Fastify();
  app.setErrorHandler((e, _req, reply) => {
    const error = e as AppError;
    reply
      .code(error.statusCode ?? 500)
      .send({ code: error.code, message: error.message });
  });
  await registerPositionRoutes(app, t.store);
  open.push({ app, t });
  return { app, t };
}

const put = {
  AssetClass: "OPT",
  Symbol: "XYZ",
  UnderlyingSymbol: "XYZ",
  Conid: "7001",
  CurrencyPrimary: "USD",
  Expiry: "2026-10-23",
  Strike: "100",
  "Put/Call": "P",
  Multiplier: "100",
};
/** Short 3 puts in SIM-A (1 bought back), short 1 in SIM-B, EUR stock in SIM-A. */
const holdings = buildExecutionTable([
  executionRow({
    ...put,
    ClientAccountID: "SIM-A",
    TradeDate: "2026-10-01",
    DateTime: "2026-10-01 10:00:00",
    Quantity: "-3",
    TradePrice: "1.5",
    NetCash: "450",
    "Notes/Codes": "O",
    IBOrderID: "O-A",
    IBExecID: "E-A-1",
    TradeID: "T-A-1",
  }),
  executionRow({
    ...put,
    ClientAccountID: "SIM-A",
    TradeDate: "2026-10-08",
    DateTime: "2026-10-08 10:00:00",
    Quantity: "1",
    TradePrice: "0.4",
    NetCash: "-40",
    FifoPnlRealized: "110",
    "Notes/Codes": "C",
    IBOrderID: "C-A",
    IBExecID: "E-A-2",
    TradeID: "T-A-2",
  }),
  executionRow({
    ...put,
    ClientAccountID: "SIM-B",
    TradeDate: "2026-10-02",
    DateTime: "2026-10-02 10:00:00",
    Quantity: "-1",
    TradePrice: "0.9",
    NetCash: "90",
    "Notes/Codes": "O",
    IBOrderID: "O-B",
    IBExecID: "E-B-1",
    TradeID: "T-B-1",
  }),
  executionRow({
    ClientAccountID: "SIM-A",
    AssetClass: "STK",
    Symbol: "ABC",
    UnderlyingSymbol: "ABC",
    Conid: "7002",
    CurrencyPrimary: "EUR",
    TradeDate: "2026-10-05",
    DateTime: "2026-10-05 10:00:00",
    Quantity: "10",
    TradePrice: "20",
    NetCash: "-201",
    "Notes/Codes": "O",
    IBOrderID: "O-S",
    IBExecID: "E-S-1",
    TradeID: "T-S-1",
    Multiplier: "1",
  }),
]);

describe("GET /api/positions/board", () => {
  it("reports one row per account and contract from an imported build", async () => {
    const { app, t } = await emptyApp();
    const { buildId } = await seedLedger(t.store, holdings);
    const r = await app.inject(
      `/api/positions/board?asOf=2026-10-20&expectedBuildId=${buildId}`,
    );
    expect(r.statusCode).toBe(200);
    const board = PositionBoardResponseSchema.parse(r.json());
    expect(board.buildId).toBe(buildId);
    expect(board.unresolvedCount).toBe(0);
    expect(
      board.rows.map((x) => [
        x.account,
        x.currency,
        x.instrument.symbol,
        x.netQuantity,
      ]),
    ).toEqual([
      ["SIM-A", "USD", "XYZ", "-2"],
      ["SIM-B", "USD", "XYZ", "-1"],
      ["SIM-A", "EUR", "ABC", "10"],
    ]);
    expect(board.rows[0]).toMatchObject({
      premiumReceived: "300",
      breakeven: "98.5",
      cashSecuredNotional: "20000",
      daysToExpiry: 3,
      expired: false,
      expiringSoon: true,
      expiryWeek: "2026-10-19",
    });
    expect(board.rows[0]?.strategies).toHaveLength(1);
    expect(board.rows[2]).toMatchObject({
      costBasis: "201",
      premiumReceived: null,
      expiryWeek: "none",
    });
    expect(board.groups.map((g) => [g.key, g.positions])).toEqual([
      ["2026-10-19", 2],
      ["none", 1],
    ]);
    expect(board.groups[0]?.totals).toEqual([
      expect.objectContaining({
        currency: "USD",
        premiumReceived: "390",
        cashSecuredNotional: "30000",
      }),
    ]);

    const late = await app.inject("/api/positions/board?asOf=2026-10-24");
    expect(late.json()).toMatchObject({ expiredCount: 2 });
    // Past expiry with no closing event: still held, never liquidated by date.
    expect(late.json().rows[0]).toMatchObject({
      expired: true,
      netQuantity: "-2",
    });
  });

  it("honours account, currency and contract filters", async () => {
    const { app, t } = await emptyApp();
    await seedLedger(t.store, holdings);
    const rows = async (query: string) =>
      PositionBoardResponseSchema.parse(
        (
          await app.inject(`/api/positions/board?asOf=2026-10-20&${query}`)
        ).json(),
      ).rows.map((x) => `${x.account} ${x.currency} ${x.instrument.symbol}`);
    expect(await rows("account=SIM-B")).toEqual(["SIM-B USD XYZ"]);
    expect(await rows("currency=EUR")).toEqual(["SIM-A EUR ABC"]);
    expect(await rows("currency=USD&account=SIM-A")).toEqual(["SIM-A USD XYZ"]);
    expect(await rows("assetClass=STK")).toEqual(["SIM-A EUR ABC"]);
    expect(await rows("underlying=value%3AXYZ")).toHaveLength(2);
    expect(await rows("symbol=ABC")).toEqual(["SIM-A EUR ABC"]);
    expect(await rows("account=NOBODY")).toEqual([]);
  });

  it("refuses a stale expectedBuildId like neighbouring analytics routes", async () => {
    const { app, t } = await emptyApp();
    await seedLedger(t.store, holdings);
    const r = await app.inject("/api/positions/board?expectedBuildId=old");
    expect(r.statusCode).toBe(409);
    expect(r.json().code).toBe("ANALYTICS_BUILD_CHANGED");
  });

  it("serves an empty board when there is no active build", async () => {
    const { app } = await emptyApp();
    const r = await app.inject("/api/positions/board?asOf=2026-10-20");
    expect(r.statusCode).toBe(200);
    expect(PositionBoardResponseSchema.parse(r.json())).toMatchObject({
      buildId: null,
      asOf: "2026-10-20",
      rows: [],
      groups: [],
    });
    const today = await app.inject("/api/positions/board");
    expect(today.json().asOf).toBe(new Date().toISOString().slice(0, 10));
  });

  it("rejects malformed days and unknown parameters", async () => {
    const { app } = await emptyApp();
    for (const query of [
      "asOf=2026-02-30",
      "asOf=20261020",
      "asOf=",
      "account=",
      "unit=strategy",
    ]) {
      const r = await app.inject(`/api/positions/board?${query}`);
      expect(r.statusCode, query).toBe(400);
      expect(r.json().code).toBe("INVALID_ANALYTICS_QUERY");
    }
  });
});
