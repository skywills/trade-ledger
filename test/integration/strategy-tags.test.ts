import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { ALGORITHM_VERSION, rebuild } from "../../src/server/builds/service.js";
import { readConfig } from "../../src/server/config.js";
import { readStrategyTagIndex } from "../../src/server/decisions/read.js";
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
    ClientAccountID: "SIM-T",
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
const stock = (symbol: string, conid: string): ExecutionFields => ({
  Symbol: symbol,
  UnderlyingSymbol: symbol,
  Conid: conid,
});
const roundTrip = (
  n: number,
  symbol: string,
  conid: string,
  pnl: string,
): ExecutionFields[] => [
  fill(`${n}o`, {
    ...stock(symbol, conid),
    TradeDate: "2026-01-05",
    Quantity: "10",
    TradePrice: "100",
    NetCash: "-1000",
    "Notes/Codes": "O",
  }),
  fill(`${n}c`, {
    ...stock(symbol, conid),
    TradeDate: "2026-02-10",
    Quantity: "-10",
    TradePrice: "110",
    NetCash: String(1000 + Number(pnl)),
    FifoPnlRealized: pnl,
    "Notes/Codes": "C",
  }),
];
const ledgerCsv = buildExecutionTable([
  ...roundTrip(1, "AAPL", "101", "100"),
  ...roundTrip(2, "MSFT", "202", "-40"),
  ...roundTrip(3, "TSLA", "303", "25"),
]);

let app: FastifyInstance;
let dataDir: string;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "ibkr-strategy-tags-"));
  const store = openStore(dataDir);
  try {
    const preview = await previewImport(store, {
      filename: "tags.csv",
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

interface Labels {
  setup: string | null;
  mistakes: string[];
  tags: string[];
}
interface JournalRow {
  id: string;
  description: string;
  underlyings: string[];
  tags: Labels;
}
async function journal(query = "") {
  const response = await app.inject(`/api/journal?pageSize=100${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as {
    items: JournalRow[];
    total: number;
    stale: boolean;
    tagChoices: { setups: string[]; mistakes: string[]; tags: string[] };
  };
}
async function strategyIdOf(underlying: string): Promise<string> {
  const row = (await journal()).items.find((entry) =>
    entry.underlyings.includes(underlying),
  );
  if (row === undefined) throw new Error(`No ${underlying} strategy.`);
  return row.id;
}
const ORIGIN = { origin: "http://localhost:3000" };
let requests = 0;
function tagTrade(
  strategyId: string,
  payload: Record<string, unknown>,
  supersedesId: string | null = null,
) {
  return app.inject({
    method: "POST",
    url: "/api/decisions",
    headers: ORIGIN,
    payload: {
      kind: "strategy_tags",
      clientRequestId: `tags-${++requests}`,
      author: "user",
      sources: [],
      strategyIds: [strategyId],
      supersedesId,
      payload: { strategyId, ...payload },
    },
  });
}
async function tagsOf(strategyId: string) {
  const response = await app.inject(
    `/api/strategies/${encodeURIComponent(strategyId)}/tags`,
  );
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as {
    strategyId: string;
    decisionId: string | null;
    tags: Labels;
    vocabulary: { setups: string[]; mistakes: string[]; tags: string[] };
  };
}

describe("strategy_tags decisions", () => {
  it("starts with no labels on a trade", async () => {
    const aapl = await strategyIdOf("AAPL");
    expect(await tagsOf(aapl)).toEqual({
      strategyId: aapl,
      decisionId: null,
      tags: { setup: null, mistakes: [], tags: [] },
      vocabulary: { setups: [], mistakes: [], tags: [] },
    });
    expect(
      (await journal()).items.every((row) => row.tags.tags.length === 0),
    ).toBe(true);
  });

  it("rejects labels outside the limits without recording anything", async () => {
    const aapl = await strategyIdOf("AAPL");
    for (const payload of [
      { mistakes: [], tags: ["x".repeat(61)] },
      { mistakes: [], tags: Array.from({ length: 21 }, (_, i) => `t${i}`) },
      { mistakes: [" "], tags: [] },
      { setup: "", mistakes: [], tags: [] },
      { tags: ["no-mistakes-list"] },
    ]) {
      const response = await tagTrade(aapl, payload);
      expect(response.statusCode, response.body).toBe(400);
      expect(response.json().code).toBe("INVALID_INPUT");
    }
    expect((await tagsOf(aapl)).decisionId).toBeNull();
  });

  it("stores normalised labels and serves them in the journal and strategy metadata", async () => {
    const aapl = await strategyIdOf("AAPL");
    const response = await tagTrade(aapl, {
      setup: " Breakout ",
      mistakes: ["FOMO", "fomo"],
      tags: ["Earnings", "A+"],
    });
    expect(response.statusCode, response.body).toBe(201);
    const decision = response.json().decision;
    expect(decision.payload).toEqual({
      strategyId: aapl,
      setup: "breakout",
      mistakes: ["fomo"],
      tags: ["earnings", "a+"],
    });

    const labels = {
      setup: "breakout",
      mistakes: ["fomo"],
      tags: ["earnings", "a+"],
    };
    expect(await tagsOf(aapl)).toMatchObject({
      decisionId: decision.id,
      tags: labels,
      vocabulary: {
        setups: ["breakout"],
        mistakes: ["fomo"],
        tags: ["a+", "earnings"],
      },
    });
    const detail = await app.inject(
      `/api/strategies/${encodeURIComponent(aapl)}`,
    );
    expect(detail.json()).toMatchObject({
      metadata: { notes: null, stopLoss: null },
      tags: labels,
    });
    const list = await journal();
    expect(list.items.find((row) => row.id === aapl)?.tags).toEqual(labels);
    expect(list.tagChoices).toEqual({
      setups: ["breakout"],
      mistakes: ["fomo"],
      tags: ["a+", "earnings"],
    });
    // Like a note, a tag decision leaves the active build stale until rebuilt.
    expect(list.stale).toBe(true);
  });

  it("filters the journal by a tag, a mistake category or a setup", async () => {
    const aapl = await strategyIdOf("AAPL");
    const msft = await strategyIdOf("MSFT");
    expect(
      (await tagTrade(msft, { mistakes: [], tags: ["earnings"] })).statusCode,
    ).toBe(201);

    const ids = async (tag: string) =>
      (await journal(`&tag=${encodeURIComponent(tag)}`)).items
        .map((row) => row.id)
        .sort();
    expect(await ids("earnings")).toEqual([aapl, msft].sort());
    expect(await ids("EARNINGS ")).toEqual([aapl, msft].sort());
    expect(await ids("fomo")).toEqual([aapl]);
    expect(await ids("breakout")).toEqual([aapl]);
    expect(await ids("unused")).toEqual([]);
    const filtered = await journal("&tag=fomo");
    expect(filtered.total).toBe(1);
    // The choices describe the whole build, not the filtered page.
    expect(filtered.tagChoices.tags).toEqual(["a+", "earnings"]);
    // The tag filter combines with the existing ones.
    expect(
      (await journal("&tag=earnings&underlying=MSFT")).items.map((r) => r.id),
    ).toEqual([msft]);

    const tooLong = await app.inject(`/api/journal?tag=${"x".repeat(61)}`);
    expect(tooLong.statusCode).toBe(400);
  });

  it("lets a later decision supersede the earlier one, and an empty one clear the labels", async () => {
    const aapl = await strategyIdOf("AAPL");
    const first = (await tagsOf(aapl)).decisionId;
    const replaced = await tagTrade(
      aapl,
      { mistakes: [], tags: ["swing"] },
      first,
    );
    expect(replaced.statusCode, replaced.body).toBe(201);
    expect(await tagsOf(aapl)).toMatchObject({
      decisionId: replaced.json().decision.id,
      tags: { setup: null, mistakes: [], tags: ["swing"] },
    });
    expect((await journal("&tag=fomo")).total).toBe(0);

    // Latest wins even when the save did not name what it replaces.
    const unlinked = await tagTrade(aapl, {
      setup: "wheel",
      mistakes: [],
      tags: [],
    });
    expect((await tagsOf(aapl)).tags).toEqual({
      setup: "wheel",
      mistakes: [],
      tags: [],
    });

    const history = await app.inject(
      `/api/decisions?strategyId=${encodeURIComponent(aapl)}&pageSize=50`,
    );
    const entries = history.json().items as Array<{
      id: string;
      kind: string;
      effective: boolean;
      supersededBy: string | null;
    }>;
    expect(entries.every((entry) => entry.kind === "strategy_tags")).toBe(true);
    expect(entries.find((entry) => entry.id === first)).toMatchObject({
      effective: false,
      supersededBy: replaced.json().decision.id,
    });

    const cleared = await tagTrade(
      aapl,
      { mistakes: [], tags: [] },
      unlinked.json().decision.id,
    );
    expect(cleared.statusCode).toBe(201);
    expect((await tagsOf(aapl)).tags).toEqual({
      setup: null,
      mistakes: [],
      tags: [],
    });
    expect((await journal()).tagChoices).toEqual({
      setups: [],
      mistakes: [],
      tags: ["earnings"],
    });
  });

  it("reads the tags in effect at a decision watermark", async () => {
    const aapl = await strategyIdOf("AAPL");
    const store = openStore(dataDir);
    try {
      const rows = store.db
        .prepare(
          "SELECT sequence FROM decisions WHERE kind = 'strategy_tags' ORDER BY sequence",
        )
        .pluck()
        .all() as number[];
      const first = rows[0] ?? 0;
      expect(readStrategyTagIndex(store, first - 1).size).toBe(0);
      expect(readStrategyTagIndex(store, first).get(aapl)).toMatchObject({
        setup: "breakout",
        mistakes: ["fomo"],
        tags: ["earnings", "a+"],
      });
      // A superseding decision beyond the watermark does not hide the earlier one.
      const beforeReplacement = (rows[2] ?? 0) - 1;
      expect(
        readStrategyTagIndex(store, beforeReplacement).get(aapl)?.setup,
      ).toBe("breakout");
      expect(readStrategyTagIndex(store).get(aapl)).toMatchObject({
        setup: null,
        mistakes: [],
        tags: [],
      });
    } finally {
      await closeStore(store);
    }
  });

  it("returns the first decision again for a repeated client request", async () => {
    const tsla = await strategyIdOf("TSLA");
    const body = {
      kind: "strategy_tags",
      clientRequestId: "tags-retry",
      author: "user",
      sources: [],
      strategyIds: [tsla],
      supersedesId: null,
      payload: { strategyId: tsla, mistakes: [], tags: ["retry"] },
    };
    const send = () =>
      app.inject({
        method: "POST",
        url: "/api/decisions",
        headers: ORIGIN,
        payload: body,
      });
    const first = await send();
    const second = await send();
    expect(second.json().decision.id).toBe(first.json().decision.id);
  });
});
