import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { ALGORITHM_VERSION, rebuild } from "../../src/server/builds/service.js";
import { readConfig } from "../../src/server/config.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import { LEDGER_PARSER_VERSION } from "../../src/server/ledger/normalize.js";
import { closeStore, openStore } from "../../src/server/storage/database.js";
import {
  buildExecutionTable,
  type ExecutionFields,
  executionRow,
} from "../fixtures/scenarios.js";

function fill(id: string, fields: ExecutionFields): ExecutionFields {
  const date = fields.TradeDate ?? "2026-01-05";
  return executionRow({
    ClientAccountID: "SIM-F",
    CurrencyPrimary: "USD",
    DateTime: `${date} 10:00:00`,
    IBOrderID: `ORDER-${id}`,
    BrokerageOrderID: `ORDER-${id}`,
    IBExecID: `EXEC-${id}`,
    TradeID: `TRADE-${id}`,
    Multiplier: "1",
    ...fields,
    TradeDate: date,
  });
}

const stock = (symbol: string, conid: string): ExecutionFields => ({
  AssetClass: "STK",
  Symbol: symbol,
  UnderlyingSymbol: symbol,
  Conid: conid,
});

const ledgerCsv = buildExecutionTable([
  fill("1", {
    ...stock("AAPL", "101"),
    TradeDate: "2026-01-05",
    Quantity: "100",
    TradePrice: "150",
    IBCommission: "-1",
    NetCash: "-15001",
    "Notes/Codes": "O",
  }),
  fill("2", {
    ...stock("AAPL", "101"),
    TradeDate: "2026-02-10",
    Quantity: "-100",
    TradePrice: "160",
    IBCommission: "-1.5",
    NetCash: "15998.5",
    FifoPnlRealized: "997.5",
    "Notes/Codes": "C",
  }),
  fill("3", {
    AssetClass: "OPT",
    Symbol: "MSFT  260417P00400000",
    UnderlyingSymbol: "MSFT",
    Conid: "202",
    Expiry: "2026-04-17",
    Strike: "400",
    "Put/Call": "P",
    Multiplier: "100",
    TradeDate: "2026-03-02",
    Quantity: "-1",
    TradePrice: "5",
    IBCommission: "-0.65",
    NetCash: "499.35",
    "Notes/Codes": "O",
  }),
  fill("4", {
    ...stock("TSLA", "303"),
    TradeDate: "2026-04-01",
    Quantity: "10",
    TradePrice: "200",
    IBCommission: "-0.35",
    NetCash: "-2000.35",
    "Notes/Codes": "O",
  }),
  // A close with no opening anywhere in the imports.
  fill("5", {
    ...stock("ORPH", "404"),
    TradeDate: "2026-04-02",
    Quantity: "-5",
    TradePrice: "10",
    IBCommission: "-0.1",
    NetCash: "49.9",
    "Notes/Codes": "C",
  }),
]);

let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "ibkr-journal-filters-"));
  const store = openStore(dataDir);
  try {
    const preview = await previewImport(store, {
      filename: "filters.csv",
      bytes: ledgerCsv,
      timezone: "UTC",
    });
    await commitImport(store, preview.id);
    const result = await rebuild(store, {
      mode: "full",
      parserVersion: LEDGER_PARSER_VERSION,
      algorithmVersion: ALGORITHM_VERSION,
      signal: new AbortController().signal,
    });
    expect(result.status).toBe("active");
  } finally {
    await closeStore(store);
  }
  app = await createApp(
    readConfig({ DATA_DIR: dataDir, ALLOWED_ORIGIN: "http://localhost:3000" }),
    {},
  );
});

afterAll(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

interface Row {
  instrument: { symbol: string };
  date: string;
  quantity: string;
  commission: string | null;
  sources: unknown[];
}
async function transactions(query = "") {
  const response = await app.inject(`/api/transactions?pageSize=100${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as {
    items: Row[];
    total: number;
    assetClasses: string[];
  };
}
const symbols = (rows: Row[]) =>
  rows.map((row) => row.instrument.symbol.slice(0, 4));

describe("GET /api/transactions", () => {
  it("keeps oldest-first as the API default and sorts newest first on request", async () => {
    expect(symbols((await transactions()).items)).toEqual([
      "AAPL",
      "AAPL",
      "MSFT",
      "TSLA",
      "ORPH",
    ]);
    const newest = await transactions("&sort=date&order=desc");
    expect(newest.items.map((row) => row.date)).toEqual([
      "2026-04-02",
      "2026-04-01",
      "2026-03-02",
      "2026-02-10",
      "2026-01-05",
    ]);
    expect(newest.total).toBe(5);
    expect(newest.assetClasses).toEqual(["OPT", "STK"]);
  });

  it("returns commission and one source reference per execution", async () => {
    const { items } = await transactions("&sort=date&order=asc");
    expect(items.map((row) => row.commission)).toEqual([
      "-1",
      "-1.5",
      "-0.65",
      "-0.35",
      "-0.1",
    ]);
    for (const row of items) expect(row.sources).toHaveLength(1);
  });

  it("searches symbol and underlying without treating wildcards as patterns", async () => {
    expect((await transactions("&q=aapl")).total).toBe(2);
    expect(symbols((await transactions("&q=msft")).items)).toEqual(["MSFT"]);
    expect((await transactions("&q=%25")).total).toBe(0);
    expect((await transactions("&q=_SLA")).total).toBe(0);
    expect((await transactions("&q=")).total).toBe(5);
  });

  it("filters by date range, asset class, side and action", async () => {
    expect(
      symbols((await transactions("&from=2026-02-10&to=2026-03-02")).items),
    ).toEqual(["AAPL", "MSFT"]);
    expect(symbols((await transactions("&assetClass=OPT")).items)).toEqual([
      "MSFT",
    ]);
    expect(symbols((await transactions("&side=sell")).items)).toEqual([
      "AAPL",
      "MSFT",
      "ORPH",
    ]);
    expect(symbols((await transactions("&side=buy")).items)).toEqual([
      "AAPL",
      "TSLA",
    ]);
    const closes = await transactions("&action=close&assetClass=STK");
    expect(closes.total).toBe(closes.items.length);
    expect(symbols(closes.items)).toContain("AAPL");
    expect(symbols(closes.items)).not.toContain("TSLA");
  });

  it("sorts numerically across pages for quantity, amount and commission", async () => {
    const page = async (query: string) =>
      (
        (await app.inject(`/api/transactions?pageSize=2&${query}`)).json() as {
          items: Row[];
        }
      ).items;
    expect(
      [
        ...(await page("sort=quantity&order=desc&page=1")),
        ...(await page("sort=quantity&order=desc&page=2")),
        ...(await page("sort=quantity&order=desc&page=3")),
      ].map((row) => row.quantity),
    ).toEqual(["100", "10", "-1", "-5", "-100"]);
    expect(symbols(await page("sort=amount&order=asc"))).toEqual([
      "AAPL",
      "TSLA",
    ]);
    expect(
      (await page("sort=commission&order=asc")).map((row) => row.commission),
    ).toEqual(["-1.5", "-1"]);
    expect(symbols(await page("sort=symbol&order=desc"))).toEqual([
      "TSLA",
      "ORPH",
    ]);
  });

  it("rejects malformed filters with a uniform 400", async () => {
    for (const query of [
      "from=yesterday",
      "to=2026-13-40x",
      "side=short",
      "action=hold",
      "sort=price",
      `q=${"x".repeat(200)}`,
    ]) {
      const response = await app.inject(`/api/transactions?${query}`);
      expect(response.statusCode, query).toBe(400);
      expect(response.json()).toMatchObject({ code: "INVALID_INPUT" });
    }
  });
});

interface JournalRow {
  id: string;
  type: string;
  status: string;
  description: string;
  openingDate: string | null;
  underlyings: string[];
  reviewReason: string | null;
}
async function journal(query = "") {
  const response = await app.inject(`/api/journal?pageSize=100${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as {
    items: JournalRow[];
    total: number;
    types: string[];
    underlyings: string[];
    unresolved: number;
  };
}

describe("GET /api/journal", () => {
  it("lists the filter choices and each row's underlying", async () => {
    const all = await journal();
    expect(all.underlyings).toEqual(["AAPL", "MSFT", "ORPH", "TSLA"]);
    expect(all.types).toEqual(
      [...new Set(all.items.map((row) => row.type))].sort(),
    );
    expect(
      all.items.find((row) => row.description.startsWith("MSFT"))?.underlyings,
    ).toEqual(["MSFT"]);
  });

  it("filters by strategy type, underlying and opening date range", async () => {
    const all = await journal();
    const type = all.items.find((row) =>
      row.underlyings.includes("MSFT"),
    )?.type;
    const typed = await journal(`&type=${type}`);
    expect(typed.items.length).toBeGreaterThan(0);
    expect(typed.items.every((row) => row.type === type)).toBe(true);
    expect(typed.total).toBe(typed.items.length);

    const aapl = await journal("&underlying=aapl");
    expect(aapl.items.length).toBeGreaterThan(0);
    expect(aapl.items.every((row) => row.underlyings.includes("AAPL"))).toBe(
      true,
    );

    const ranged = await journal("&from=2026-03-01&to=2026-03-31");
    expect(ranged.items.map((row) => row.openingDate)).toEqual(["2026-03-02"]);
    // The unfiltered choices stay available while a filter is applied.
    expect(ranged.underlyings).toEqual(all.underlyings);
  });

  it("orders newest first with undated rows last", async () => {
    const dates = (await journal("&sort=openingDate&order=desc")).items.map(
      (row) => row.openingDate,
    );
    const dated = dates.filter((date): date is string => date !== null);
    expect(dated).toEqual([...dated].sort().reverse());
    expect(dates.slice(dated.length).every((date) => date === null)).toBe(true);
  });

  it("names unresolved rows after their contract and says why", async () => {
    const all = await journal();
    const unresolved = all.items.filter((row) => row.status === "unresolved");
    expect(all.unresolved).toBe(unresolved.length);
    for (const row of unresolved) {
      expect(row.description).not.toBe("Unresolved");
      expect(row.reviewReason).toEqual(expect.any(String));
    }
    for (const row of all.items.filter((r) => r.status !== "unresolved"))
      expect(row.reviewReason).toBeNull();
  });

  it("rejects malformed filters with a uniform 400", async () => {
    for (const query of ["from=03/01/2026", "to=soon", "type=a&type=b"]) {
      const response = await app.inject(`/api/journal?${query}`);
      expect(response.statusCode, query).toBe(400);
      expect(response.json()).toMatchObject({ code: "INVALID_INPUT" });
    }
  });
});
