import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aggregateAnalytics } from "../../src/server/analytics/aggregate.js";
import { readAnalyticsSnapshot } from "../../src/server/analytics/snapshot.js";
import { createApp } from "../../src/server/app.js";
import { ALGORITHM_VERSION, rebuild } from "../../src/server/builds/service.js";
import { readConfig } from "../../src/server/config.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import { LEDGER_PARSER_VERSION } from "../../src/server/ledger/normalize.js";
import { closeStore, openStore } from "../../src/server/storage/database.js";
import { AnalyticsQuerySchema } from "../../src/shared/analytics.js";
import {
  buildExecutionTable,
  type ExecutionFields,
  executionRow,
} from "../fixtures/scenarios.js";

function fill(id: string, fields: ExecutionFields): ExecutionFields {
  const date = fields.TradeDate ?? "2026-01-05";
  return executionRow({
    ClientAccountID: "SIM-M",
    CurrencyPrimary: "USD",
    DateTime: `${date} 10:00:00`,
    IBOrderID: `ORDER-${id}`,
    BrokerageOrderID: `ORDER-${id}`,
    IBExecID: `EXEC-${id}`,
    TradeID: `TRADE-${id}`,
    Multiplier: "1",
    AssetClass: "STK",
    ...fields,
    TradeDate: date,
  });
}
const roundTrip = (symbol: string, conid: string): ExecutionFields[] => [
  fill(`${symbol}o`, {
    Symbol: symbol,
    UnderlyingSymbol: symbol,
    Conid: conid,
    TradeDate: "2026-01-05",
    Quantity: "10",
    TradePrice: "100",
    NetCash: "-1000",
    "Notes/Codes": "O",
  }),
  fill(`${symbol}c`, {
    Symbol: symbol,
    UnderlyingSymbol: symbol,
    Conid: conid,
    TradeDate: "2026-02-10",
    Quantity: "-10",
    TradePrice: "110",
    NetCash: "1100",
    FifoPnlRealized: "100",
    "Notes/Codes": "C",
  }),
];
const ledgerCsv = buildExecutionTable([
  ...roundTrip("AAPL", "101"),
  ...roundTrip("MSFT", "202"),
  ...roundTrip("TSLA", "303"),
]);

let app: FastifyInstance;
let dataDir: string;

async function withStore<T>(
  run: (store: ReturnType<typeof openStore>) => Promise<T> | T,
): Promise<T> {
  const store = openStore(dataDir);
  try {
    return await run(store);
  } finally {
    await closeStore(store);
  }
}
const fullRebuild = () =>
  withStore(async (store) => {
    const result = await rebuild(store, {
      mode: "full",
      parserVersion: LEDGER_PARSER_VERSION,
      algorithmVersion: ALGORITHM_VERSION,
      signal: new AbortController().signal,
    });
    expect(result.status).toBe("active");
  });

let requests = 0;
async function decide(
  kind: string,
  strategyIds: string[],
  payload: Record<string, unknown>,
  supersedesId: string | null = null,
) {
  const response = await app.inject({
    method: "POST",
    url: "/api/decisions",
    headers: { origin: "http://localhost:3000" },
    payload: {
      kind,
      clientRequestId: `merged-${++requests}`,
      author: "user",
      sources: [],
      strategyIds,
      supersedesId,
      payload,
    },
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json().decision.id as string;
}
const get = async (url: string) => {
  const response = await app.inject(url);
  expect(response.statusCode, response.body).toBe(200);
  return response.json();
};
const ids: Record<string, string> = {};
const id = (symbol: string) => ids[symbol] as string;
const detail = (symbol: string) => get(`/api/strategies/${id(symbol)}`);
const tags = (symbol: string) => get(`/api/strategies/${id(symbol)}/tags`);
const merge = (chosen: string, merged: string) =>
  decide("group_merge", [id(chosen), id(merged)], {
    chosenStrategyId: id(chosen),
    mergedStrategyIds: [id(merged)],
  });

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "ibkr-merged-metadata-"));
  await withStore(async (store) => {
    const preview = await previewImport(store, {
      filename: "merged.csv",
      bytes: ledgerCsv,
      timezone: "UTC",
    });
    await commitImport(store, preview.id);
  });
  await fullRebuild();
  app = await createApp(
    readConfig({ DATA_DIR: dataDir, ALLOWED_ORIGIN: "http://localhost:3000" }),
    {},
  );
  for (const row of (await get("/api/journal?pageSize=100")).items)
    ids[row.underlyings[0]] = row.id;
});

afterAll(async () => {
  await app.close();
  await rm(dataDir, { recursive: true, force: true });
});

describe("metadata of a strategy combined into another", () => {
  it("is carried by the surviving strategy after the rebuild", async () => {
    await decide("notes", [id("AAPL")], {
      strategyId: id("AAPL"),
      text: "survivor note",
    });
    await decide("notes", [id("MSFT")], {
      strategyId: id("MSFT"),
      text: "merged note",
    });
    await decide("stop_loss", [id("MSFT")], {
      strategyId: id("MSFT"),
      price: "91.5",
    });
    await decide("strategy_tags", [id("AAPL")], {
      strategyId: id("AAPL"),
      mistakes: [],
      tags: ["earnings"],
    });
    await decide("strategy_tags", [id("MSFT")], {
      strategyId: id("MSFT"),
      setup: "breakout",
      mistakes: ["fomo"],
      tags: ["swing"],
    });
    await merge("AAPL", "MSFT");

    // Until the rebuild the two are still separate trades.
    expect((await detail("AAPL")).mergedEntries).toBeUndefined();
    expect((await tags("AAPL")).tags.tags).toEqual(["earnings"]);

    await fullRebuild();

    const survivor = await detail("AAPL");
    expect(survivor.metadata).toEqual({
      notes: "survivor note",
      stopLoss: null,
    });
    expect(survivor.mergedEntries).toEqual([
      {
        strategyId: id("MSFT"),
        notes: "merged note",
        stopLoss: "91.5",
        tags: { setup: "breakout", mistakes: ["fomo"], tags: ["swing"] },
      },
    ]);
    const union = {
      setup: "breakout",
      mistakes: ["fomo"],
      tags: ["earnings", "swing"],
    };
    expect(survivor.tags).toEqual(union);
    const editor = await tags("AAPL");
    expect(editor.tags).toEqual(union);
    expect(editor.absorbedStrategyIds).toEqual([id("MSFT")]);
    const list = await get("/api/journal?pageSize=100&tag=swing");
    expect(list.items.map((row: { id: string }) => row.id)).toEqual([
      id("AAPL"),
    ]);
  });

  it("feeds the union into tag analytics", async () => {
    const byTag = await withStore(
      (store) =>
        aggregateAnalytics(
          readAnalyticsSnapshot(store),
          AnalyticsQuerySchema.parse({ unit: "strategy", currency: "USD" }),
        ).byTag,
    );
    expect(byTag?.map((row) => [row.label, row.closed]).sort()).toEqual([
      ["Untagged", 1],
      ["earnings", 1],
      ["swing", 1],
    ]);
  });

  it("lets a save on the survivor replace the labels it was seeded with", async () => {
    const editor = await tags("AAPL");
    await decide(
      "strategy_tags",
      [id("AAPL")],
      {
        strategyId: id("AAPL"),
        mistakes: [],
        tags: ["earnings"],
        absorbedStrategyIds: editor.absorbedStrategyIds,
      },
      editor.decisionId,
    );
    expect((await tags("AAPL")).tags).toEqual({
      setup: null,
      mistakes: [],
      tags: ["earnings"],
    });
    // The combined trade's own labels and note are still listed.
    expect((await detail("AAPL")).mergedEntries[0].tags.tags).toEqual([
      "swing",
    ]);
  });

  it("follows a chain of combinations", async () => {
    await merge("TSLA", "AAPL");
    await fullRebuild();
    const survivor = await detail("TSLA");
    expect(
      survivor.mergedEntries
        .map((entry: { notes: string }) => entry.notes)
        .sort(),
    ).toEqual(["merged note", "survivor note"]);
    // AAPL's later save already replaced MSFT's labels.
    expect(survivor.tags.tags).toEqual(["earnings"]);
    expect(survivor.tags.mistakes).toEqual([]);
  });
});
