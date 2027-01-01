import { describe, expect, it } from "vitest";
import { serializeAnalyticsCsv } from "../../src/server/analytics/csv.js";
import { parseExportQuery } from "../../src/server/analytics/query.js";
import { readAnalyticsSnapshot } from "../../src/server/analytics/snapshot.js";
import {
  ALGORITHM_VERSION,
  activeProjection,
  type RebuildInput,
  rebuild,
} from "../../src/server/builds/service.js";
import {
  groupMergeInput,
  notesInput,
  rejectionInput,
} from "../../src/server/decisions/schemas.js";
import {
  appendDecision,
  decisionWatermark,
  readDecisions,
} from "../../src/server/decisions/service.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import { LEDGER_PARSER_VERSION } from "../../src/server/ledger/normalize.js";
import { previewSpreads } from "../../src/server/review/spread-preview.js";
import type { Store } from "../../src/server/storage/database.js";
import { SPREAD_CANDIDATE } from "../../src/server/strategies/spread-suggestions.js";
import type { Issue, Projection } from "../../src/shared/domain.js";
import {
  buildExecutionTable,
  type ExecutionFields,
  executionRow,
} from "../fixtures/scenarios.js";
import { createTestStore } from "../helpers/store.js";

function leg(order: string, fields: Partial<ExecutionFields>): ExecutionFields {
  const strike = fields.Strike ?? "100";
  const putCall = fields["Put/Call"] ?? "P";
  return executionRow({
    ClientAccountID: "SIM-S",
    AssetClass: "OPT",
    Symbol: `TEST ${strike}${putCall}`,
    UnderlyingSymbol: "TEST",
    Conid: `77${strike}${putCall === "P" ? "1" : "2"}`,
    CurrencyPrimary: "USD",
    TradeDate: "2026-09-03",
    DateTime: "2026-09-03 10:00:00",
    Quantity: "-1",
    TradePrice: "2",
    NetCash: "200",
    "Notes/Codes": "O",
    IBOrderID: order,
    BrokerageOrderID: order,
    IBExecID: `EXEC-${order}`,
    TradeID: `TRADE-${order}`,
    Expiry: "2026-12-18",
    Strike: strike,
    "Put/Call": putCall,
    Multiplier: "100",
    ...fields,
  });
}

/** A short put and a long put entered the same day as two broker orders. */
const separateOrders = buildExecutionTable([
  leg("ORDER-SHORT", { Strike: "100", Quantity: "-1", NetCash: "250" }),
  leg("ORDER-LONG", {
    Strike: "95",
    Quantity: "+1",
    NetCash: "-100",
    DateTime: "2026-09-03 10:00:30",
  }),
]);

function buildInput(mode: RebuildInput["mode"]): RebuildInput {
  return {
    mode,
    parserVersion: LEDGER_PARSER_VERSION,
    algorithmVersion: ALGORITHM_VERSION,
    signal: new AbortController().signal,
  };
}

async function builtProjection(
  store: Store,
  mode: RebuildInput["mode"],
): Promise<Projection> {
  const result = await rebuild(store, buildInput(mode));
  expect(result.status).toBe("active");
  const { projection } = activeProjection(store);
  if (projection === null) throw new Error("no active projection");
  return projection;
}

async function withSeparateOrders(
  run: (store: Store, projection: Projection) => Promise<void>,
): Promise<void> {
  const { store, dispose } = await createTestStore();
  try {
    const preview = await previewImport(store, {
      filename: "separate-orders.csv",
      bytes: separateOrders,
      timezone: "UTC",
    });
    await commitImport(store, preview.id);
    await run(store, await builtProjection(store, "full"));
  } finally {
    await dispose();
  }
}

const suggestionsIn = (projection: Projection): Issue[] =>
  projection.issues.filter((issue) => issue.code === SPREAD_CANDIDATE);

const typesIn = (projection: Projection): string[] =>
  projection.strategies.map((strategy) => strategy.type).sort();

function strategyIdsOf(issue: Issue | undefined): string[] {
  const ids = issue?.candidateMetadata?.strategyIds;
  if (!Array.isArray(ids)) throw new Error("suggestion has no strategy ids");
  return ids.map(String);
}

describe("spread suggestions through a projection build", () => {
  it("suggests combining separately ordered legs without changing them", () =>
    withSeparateOrders(async (_store, projection) => {
      expect(typesIn(projection)).toEqual(["long_put", "short_put"]);
      const [suggestion, ...rest] = suggestionsIn(projection);
      expect(rest).toEqual([]);
      expect(suggestion).toMatchObject({
        severity: "warning",
        candidateMetadata: {
          shape: "bull_put_spread",
          underlying: "TEST",
          openingDate: "2026-09-03",
          premium: "150",
        },
      });
      expect(suggestion?.sources).toEqual([]);
      expect([...strategyIdsOf(suggestion)].sort()).toEqual(
        projection.strategies.map((strategy) => strategy.id).sort(),
      );
      for (const strategy of projection.strategies) {
        expect(strategy.complete).toBe(true);
        expect(strategy.status).toBe("open");
        expect(strategy.reasons).toEqual([]);
      }
    }));

  it("becomes one spread once the merge is approved and rebuilt", () =>
    withSeparateOrders(async (store, projection) => {
      const [chosenStrategyId, ...mergedStrategyIds] = strategyIdsOf(
        suggestionsIn(projection)[0],
      );
      if (chosenStrategyId === undefined) throw new Error("no survivor");
      await appendDecision(
        store,
        groupMergeInput({ chosenStrategyId, mergedStrategyIds }),
        decisionWatermark(store),
      );

      const merged = await builtProjection(store, "projection");
      expect(typesIn(merged)).toEqual(["bull_put_spread"]);
      expect(merged.strategies[0]?.id).toBe(chosenStrategyId);
      expect(suggestionsIn(merged)).toEqual([]);
      expect(merged.allocations).toHaveLength(projection.allocations.length);
    }));

  it("stays two trades once the suggestion is dismissed and rebuilt", () =>
    withSeparateOrders(async (store, projection) => {
      const suggestion = suggestionsIn(projection)[0];
      if (suggestion === undefined) throw new Error("no suggestion");
      await appendDecision(
        store,
        rejectionInput({
          evidenceHash: suggestion.key,
          reason: "Not a spread",
        }),
        decisionWatermark(store),
      );

      const rebuilt = await builtProjection(store, "projection");
      expect(suggestionsIn(rebuilt)).toEqual([]);
      expect(rebuilt.strategies).toEqual(projection.strategies);
      expect(rebuilt.allocations).toEqual(projection.allocations);
    }));
});

it("previews cross-month closed results and agrees with the rebuilt summary", async () => {
  const { store, dispose } = await createTestStore();
  try {
    const bytes = buildExecutionTable([
      leg("SHORT", { NetCash: "250", DateTime: "2026-09-03 10:00:01" }),
      leg("LONG", { NetCash: "-100", Strike: "95", Quantity: "1" }),
      leg("BUY", {
        TradeDate: "2026-09-30",
        DateTime: "2026-09-30 10:00:00",
        Quantity: "1",
        NetCash: "-50",
        "Notes/Codes": "C",
        FifoPnlRealized: "200",
      }),
      leg("SELL", {
        TradeDate: "2026-10-01",
        DateTime: "2026-10-01 10:00:00",
        Strike: "95",
        Quantity: "-1",
        NetCash: "20",
        "Notes/Codes": "C",
        FifoPnlRealized: "-80",
      }),
    ]);
    const imported = await previewImport(store, {
      filename: "closed.csv",
      bytes,
      timezone: "UTC",
    });
    await commitImport(store, imported.id);
    const initial = await builtProjection(store, "full");
    const [chosenStrategyId, ...mergedStrategyIds] = strategyIdsOf(
      suggestionsIn(initial)[0],
    );
    if (!chosenStrategyId) throw new Error("Missing suggestion");
    const merge = { chosenStrategyId, mergedStrategyIds };
    const input = {
      expectedBuildId: activeProjection(store).buildId,
      expectedWatermark: 0,
      merges: [merge],
    };
    const impact = await previewSpreads(store, input);
    expect(impact).toMatchObject([
      {
        account: "SIM-S",
        currency: "USD",
        before: { closed: 2, broker: "120", reconstructed: "120", singles: 1 },
        after: {
          closed: 1,
          broker: "120",
          reconstructed: "120",
          verticals: 1,
          singles: 0,
        },
        months: [{ month: "2026-09" }, { month: "2026-10" }],
      },
    ]);
    expect(decisionWatermark(store)).toBe(0);
    expect(activeProjection(store).buildId).toBe(input.expectedBuildId);
    await appendDecision(store, groupMergeInput(merge), 0);
    await expect(previewSpreads(store, input)).rejects.toMatchObject({
      code: "STALE_INPUT",
    });
    const merged = await builtProjection(store, "projection");
    expect(merged.strategies[0]?.brokerPnl).toBe(impact[0]?.after.broker);
    const snapshot = readAnalyticsSnapshot(store);
    const { csv } = serializeAnalyticsCsv(
      snapshot,
      parseExportQuery({
        unit: "strategy",
        basis: "broker",
        currency: "USD",
        dataset: "summary",
        expectedBuildId: snapshot.buildId,
      }),
    );
    expect(csv).toContain('"seller","verticals","pnl","120"');
    expect(csv).toContain('"seller","verticals","capital","350"');
  } finally {
    await dispose();
  }
});

it("commits carried text and merge together and retries once", () =>
  withSeparateOrders(async (store, projection) => {
    const [chosenStrategyId, ...mergedStrategyIds] = strategyIdsOf(
      suggestionsIn(projection)[0],
    );
    if (!chosenStrategyId) throw Error("missing survivor");
    const body = {
      ...groupMergeInput({ chosenStrategyId, mergedStrategyIds }),
      carriedNoteText: "carried",
    };
    await expect(
      appendDecision(store, { ...body, supersedesId: "missing" }, 0),
    ).rejects.toMatchObject({ code: "STALE_INPUT" });
    expect(decisionWatermark(store)).toBe(0);
    const saved = await appendDecision(store, body, 0);
    expect(await appendDecision(store, body, 0)).toEqual(saved);
    expect(saved.sequence).toBe(2);
    await expect(
      appendDecision(store, { ...body, carriedNoteText: "different" }, 2),
    ).rejects.toMatchObject({ code: "STALE_INPUT" });
    expect(readDecisions(store, 2)).toMatchObject([
      {
        kind: "notes",
        payload: { strategyId: chosenStrategyId, text: "carried" },
      },
      { kind: "group_merge" },
    ]);
    expect(decisionWatermark(store)).toBe(2);
  }));

it("permits pending annotations but blocks pending grouping changes", () =>
  withSeparateOrders(async (store, projection) => {
    const [chosenStrategyId, ...mergedStrategyIds] = strategyIdsOf(
      suggestionsIn(projection)[0],
    );
    if (!chosenStrategyId) throw Error("missing survivor");
    const merge = { chosenStrategyId, mergedStrategyIds };
    const input = {
      expectedBuildId: activeProjection(store).buildId,
      merges: [merge],
    };
    await appendDecision(
      store,
      notesInput({ strategyId: chosenStrategyId, text: "before" }),
      0,
    );
    await expect(
      previewSpreads(store, { ...input, expectedWatermark: 1 }),
    ).resolves.toHaveLength(1);
    await appendDecision(store, groupMergeInput(merge), 1);
    await expect(
      previewSpreads(store, { ...input, expectedWatermark: 2 }),
    ).rejects.toMatchObject({ code: "STALE_INPUT" });
  }));

it("rolls back carried notes and grouping if imports changed since preview", () =>
  withSeparateOrders(async (store, projection) => {
    const [chosenStrategyId, ...mergedStrategyIds] = strategyIdsOf(
      suggestionsIn(projection)[0],
    );
    if (!chosenStrategyId) throw Error("missing survivor");
    const merge = { chosenStrategyId, mergedStrategyIds };
    const expectedBuildId = activeProjection(store).buildId;
    await previewSpreads(store, {
      expectedBuildId,
      expectedWatermark: 0,
      merges: [merge],
    });
    const imported = await previewImport(store, {
      filename: "additional.csv",
      bytes: buildExecutionTable([leg("EXTRA", { Strike: "90" })]),
      timezone: "UTC",
    });
    await commitImport(store, imported.id);
    await expect(
      appendDecision(
        store,
        {
          ...groupMergeInput(merge),
          expectedBuildId,
          carriedNoteText: "carried",
        },
        0,
      ),
    ).rejects.toMatchObject({ code: "STALE_INPUT" });
    expect(decisionWatermark(store)).toBe(0);
  }));
it("requires a retained decision to combine synchronized call orders into a split-strike backspread", async () => {
  const { store, dispose } = await createTestStore();
  try {
    const bytes = buildExecutionTable(
      ["14.5", "20", "23"].map((Strike, i) =>
        leg(`vix${i}`, {
          Strike,
          Conid: String(700 + i),
          "Put/Call": "C",
          Quantity: i ? "1" : "-1",
          NetCash: i ? "-30" : "100",
        }),
      ),
    );
    const preview = await previewImport(store, {
      filename: "orders.csv",
      timezone: "UTC",
      bytes,
    });
    await commitImport(store, preview.id);
    const split = await builtProjection(store, "full");
    expect(split.strategies).toHaveLength(3);
    const [suggestion] = suggestionsIn(split);
    expect(suggestion?.candidateMetadata?.shape).toBe(
      "split_strike_call_backspread",
    );
    const [chosenStrategyId, ...mergedStrategyIds] = strategyIdsOf(suggestion);
    if (!chosenStrategyId) throw Error("no candidate");
    await appendDecision(
      store,
      groupMergeInput({ chosenStrategyId, mergedStrategyIds }),
      decisionWatermark(store),
    );
    const combined = await builtProjection(store, "projection");
    expect(typesIn(combined)).toEqual(["split_strike_call_backspread"]);
    expect(combined.allocations).toHaveLength(3);
  } finally {
    await dispose();
  }
});
