import { describe, expect, it } from "vitest";
import {
  ALGORITHM_VERSION,
  activeProjection,
  type RebuildInput,
  rebuild,
} from "../../src/server/builds/service.js";
import {
  groupMergeInput,
  rejectionInput,
} from "../../src/server/decisions/schemas.js";
import {
  appendDecision,
  decisionWatermark,
} from "../../src/server/decisions/service.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import { LEDGER_PARSER_VERSION } from "../../src/server/ledger/normalize.js";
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
