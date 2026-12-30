import {
  MODEL_MAX_BYTES,
  MODEL_MAX_LINE_CHARS,
  MODEL_MAX_LINES,
} from "@nathapp/nax-agent";
import { afterEach, describe, expect, it } from "vitest";
import { PROPOSAL_KINDS } from "../../src/server/ai/proposals.js";
import { performanceInsights } from "../../src/server/analytics/insights.js";
import { journalQuality } from "../../src/server/analytics/quality.js";
import { saveReview } from "../../src/server/analytics/reviews.js";
import { resolveScope } from "../../src/server/analytics/scope.js";
import { readAnalyticsSnapshot } from "../../src/server/analytics/snapshot.js";
import { CHAT_INSTRUCTIONS } from "../../src/server/chat/instructions.js";
import { createChatTools } from "../../src/server/chat/tools/index.js";
import {
  boundSeries,
  splitForModel,
} from "../../src/server/chat/tools/insights.js";
import { buildExecutionTable, executionRow } from "../fixtures/scenarios.js";
import { seedLedger } from "../helpers/chat.js";
import { callTool, toolContext, toolJson } from "../helpers/chat-tools.js";
import {
  importAndBuild,
  spreadLegs,
  stockRow,
} from "../helpers/insight-fixtures.js";
import { createTestStore, type TestStore } from "../helpers/store.js";

const stores: TestStore[] = [];
afterEach(async () => {
  await Promise.all(stores.splice(0).map((s) => s.dispose()));
});
async function setup() {
  const t = await createTestStore();
  stores.push(t);
  const ctx = toolContext(t.store);
  return { ...t, ctx, tools: createChatTools(ctx) };
}

it("capabilities_match_registered_tools_and_proposals and reflect guard behavior", async () => {
  const { store, tools } = await setup();
  const result = await toolJson(tools, "get_capabilities");
  expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual(
    tools.map((t) => t.name).sort(),
  );
  expect(result.proposalKinds).toEqual(PROPOSAL_KINDS);
  expect(
    result.tools.find((t: { name: string }) => t.name === "commit_import")
      .approval,
  ).toBe("always");
  expect(
    result.tools.find(
      (t: { name: string }) => t.name === "get_analytics_summary",
    ).approval,
  ).toBe("never");
  expect(result).toMatchObject({
    buildId: null,
    ledgerId: null,
    limits: {
      maxListRows: 50,
      maxProposalsPerTurn: 20,
      maxReadCallsPerTool: 30,
      maxIdenticalReadCalls: 2,
    },
  });
  expect(result.unsupported).toContain("live_quotes");
  expect(result.unsupported).toContain("multiplier_corrections");
  expect(result.analytics).toEqual({
    units: ["lifecycle", "strategy"],
    bases: ["broker", "reconstructed"],
    defaultUnit: "lifecycle",
    defaultBasis: "broker",
  });
  expect(await callTool(tools, "get_capabilities")).not.toMatchObject({
    isError: true,
  });
  expect(await callTool(tools, "get_capabilities")).toMatchObject({
    isError: true,
  });
  await seedLedger(store);
  const freshTools = createChatTools(toolContext(store));
  const populated = await toolJson(freshTools, "get_capabilities");
  expect(populated.buildId).toBeTypeOf("string");
  expect(populated.ledgerId).toBeTypeOf("string");
});

it("underlying_filter_includes_options_and_stock and filters_intersect_by_account_and_instrument", async () => {
  const { store, tools } = await setup();
  const rows = [
    { account: "A", asset: "STK", symbol: "XYZ", conid: "1" },
    { account: "A", asset: "OPT", symbol: "XYZ CALL", conid: "2" },
    { account: "B", asset: "STK", symbol: "XYZ", conid: "1" },
    { account: "A", asset: "STK", symbol: "OTHER", conid: "3" },
  ];
  await seedLedger(
    store,
    buildExecutionTable(
      rows.map((r, i) =>
        executionRow({
          ClientAccountID: r.account,
          AssetClass: r.asset,
          Symbol: r.symbol,
          UnderlyingSymbol: r.symbol === "OTHER" ? "OTHER" : "XYZ",
          Conid: r.conid,
          CurrencyPrimary: "USD",
          TradeDate: "2026-10-01",
          DateTime: "2026-10-01 12:00:00",
          Quantity: r.asset === "OPT" ? "-1" : "100",
          TradePrice: "1",
          NetCash: r.asset === "OPT" ? "100" : "-100",
          Multiplier: r.asset === "OPT" ? "100" : "1",
          Expiry: r.asset === "OPT" ? "2026-11-20" : "",
          Strike: r.asset === "OPT" ? "105" : "",
          "Put/Call": r.asset === "OPT" ? "C" : "",
          "Notes/Codes": "O",
          IBExecID: `e-${i}`,
          IBOrderID: `o-${i}`,
        }),
      ),
    ),
  );
  const underlying = await toolJson(tools, "list_transactions", {
    underlying: "xyz",
  });
  expect(underlying.total).toBe(3);
  const selected = await toolJson(tools, "list_transactions", {
    underlying: "XYZ",
    account: "A",
    assetClass: "STK",
    instrumentKey: "conid:1",
  });
  expect(selected.total).toBe(1);
  expect(selected.items[0].symbol).toBe("XYZ");
  expect(
    (
      await toolJson(tools, "list_transactions", {
        executionKey: selected.items[0].key,
        account: "B",
      })
    ).total,
  ).toBe(0);
  const strategies = await toolJson(tools, "list_strategies", {
    underlying: "XYZ",
    account: "A",
    assetClass: "OPT",
  });
  expect(strategies.total).toBe(1);
  expect(
    (await toolJson(tools, "list_strategies", { symbol: "OTHER" })).total,
  ).toBe(1);
});

function expectFitsModel(content: string) {
  const lines = content.split("\n");
  expect(Buffer.byteLength(content)).toBeLessThan(MODEL_MAX_BYTES);
  expect(lines.length).toBeLessThanOrEqual(MODEL_MAX_LINES);
  expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(
    MODEL_MAX_LINE_CHARS,
  );
}

describe("journal-loop tools", () => {
  it("registers the insight tools as reads and the review save as approval-gated", async () => {
    const { tools } = await setup();
    const result = await toolJson(tools, "get_capabilities");
    const approval = (name: string) =>
      result.tools.find((t: { name: string }) => t.name === name)?.approval;
    for (const name of [
      "get_performance_insights",
      "get_journal_quality",
      "list_saved_reviews",
      "get_saved_review",
      "get_build_comparison",
    ])
      expect(approval(name)).toBe("never");
    expect(approval("save_period_review")).toBe("always");
    for (const phrase of [
      "get_performance_insights",
      "get_journal_quality",
      "list_saved_reviews",
      "get_build_comparison",
      "save_period_review",
      "SPREAD_CANDIDATE",
      "group_merge",
    ])
      expect(CHAT_INSTRUCTIONS).toContain(phrase);
  });

  it("get_performance_insights returns the dashboard's insights for the resolved scope", async () => {
    const { store, tools } = await setup();
    const { buildId } = await seedLedger(store);
    const raw = await callTool(tools, "get_performance_insights", {
      unit: "strategy",
      expectedBuildId: buildId,
    });
    expectFitsModel(raw.content);
    const result = JSON.parse(raw.content);
    const snapshot = readAnalyticsSnapshot(store);
    const scope = resolveScope(snapshot, { unit: "strategy", basis: "broker" });
    const direct = JSON.parse(
      JSON.stringify(performanceInsights(store, scope)),
    );
    expect(result).toMatchObject({ ...direct, stale: false });
    expect(result.filters).toEqual(JSON.parse(JSON.stringify(scope.query)));
    expect(
      await callTool(tools, "get_performance_insights", {
        expectedBuildId: "old",
      }),
    ).toMatchObject({ isError: true });
    expect(
      await callTool(tools, "get_performance_insights", { nope: 1 }),
    ).toMatchObject({ isError: true });
  });

  it("passes unknown insight blocks through and bounds long series", () => {
    const bounded = boundSeries(
      {
        expectancy: "1.5",
        seller: { assigned: 2, rows: Array.from({ length: 40 }, (_, i) => i) },
        reviews: { mistakes: Array.from({ length: 5 }, (_, i) => i) },
      },
      10,
    );
    expect(bounded.value).toEqual({
      expectancy: "1.5",
      seller: { assigned: 2, rows: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] },
      reviews: { mistakes: [0, 1, 2, 3, 4] },
    });
    expect(bounded.truncated).toEqual([
      { path: "seller.rows", shown: 10, total: 40 },
    ]);
  });

  it("get_journal_quality summarises first and pages one section at a time", async () => {
    const { store, tools } = await setup();
    const rows = Array.from({ length: 60 }, (_, i) =>
      stockRow(`m-${i}`, { FifoPnlRealized: "", Conid: `9${i}` }),
    );
    const buildId = await importAndBuild(store, [...rows, ...spreadLegs]);
    const quality = journalQuality(readAnalyticsSnapshot(store));
    const summary = await toolJson(tools, "get_journal_quality");
    expect(summary).toMatchObject({
      buildId,
      stale: false,
      counts: {
        reconciliations: quality.reconciliations.length,
        missing: 62,
        overlap: quality.overlap.length,
        issues: quality.issues.length,
        allocations: quality.allocations.length,
      },
      suggestionCount: 1,
    });
    expect(summary).not.toHaveProperty("items");
    expect(summary).not.toHaveProperty("missing");
    expect(
      summary.issueCodes.some(
        (c: { code: string }) => c.code === "SPREAD_CANDIDATE",
      ),
    ).toBe(false);
    const raw = await callTool(tools, "get_journal_quality", {
      section: "missing",
      expectedBuildId: buildId,
    });
    expectFitsModel(raw.content);
    const page = JSON.parse(raw.content);
    expect(page).toMatchObject({ section: "missing", total: 62 });
    expect(page.items.length).toBeLessThanOrEqual(50);
    expect(page.nextOffset).toBe(page.items.length);
    const rest = await toolJson(tools, "get_journal_quality", {
      section: "missing",
      offset: page.nextOffset,
    });
    expect(page.items.length + rest.items.length).toBe(62);
    expect(rest.nextOffset).toBeNull();
    expect(
      await callTool(tools, "get_journal_quality", {
        section: "missing",
        limit: 51,
      }),
    ).toMatchObject({ isError: true });
  });

  it("lists saved reviews as excerpts and reads one in model-sized chunks", async () => {
    const { store, tools } = await setup();
    const buildId = await importAndBuild(store, [stockRow("one")]);
    const long = `${'A long line with "quotes" and detail. '.repeat(240)}\nTail`;
    const saved = [];
    for (const notes of ["first", long.trim()])
      saved.push(
        (
          await saveReview(store, {
            buildId,
            filters: { currency: "USD" },
            notes,
            mistake: "chased",
            discipline: "missed",
            tags: ["fomo"],
          })
        ).item,
      );
    const raw = await callTool(tools, "list_saved_reviews", { limit: 1 });
    expectFitsModel(raw.content);
    const listed = JSON.parse(raw.content);
    expect(listed).toMatchObject({ total: 2, nextOffset: 1 });
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({
      id: saved[1]?.id,
      discipline: "missed",
      tags: ["fomo"],
      notesLength: long.trim().length,
    });
    expect(listed.items[0].notesExcerpt.length).toBeLessThanOrEqual(201);
    expect(listed.items[0]).not.toHaveProperty("notes");
    const one = await callTool(tools, "get_saved_review", { id: saved[1]?.id });
    expectFitsModel(one.content);
    const review = JSON.parse(one.content);
    expect(review.notes.join("")).toBe(long.trim());
    expect(review.mistake.join("")).toBe("chased");
    expect(review).toMatchObject({ id: saved[1]?.id, discipline: "missed" });
    expect(
      await callTool(tools, "get_saved_review", { id: "missing" }),
    ).toMatchObject({ isError: true });
    expect(splitForModel("").join("")).toBe("");
    expect(splitForModel("a\n\nb")).toEqual(["a\n", "\n", "b"]);
  });

  it("get_build_comparison summarises against the previous build and pages changes", async () => {
    const { store, tools } = await setup();
    const before = await importAndBuild(store, [stockRow("one")]);
    expect(await callTool(tools, "get_build_comparison")).toMatchObject({
      isError: true,
      content: expect.stringContaining("NO_BASELINE"),
    });
    const after = await importAndBuild(
      store,
      Array.from({ length: 70 }, (_, i) =>
        stockRow(`n-${i}`, { Conid: `8${i}` }),
      ),
    );
    const fresh = createChatTools(toolContext(store));
    const summary = await toolJson(fresh, "get_build_comparison");
    expect(summary).toMatchObject({
      buildId: after,
      baselineBuildId: before,
      stale: false,
      changedExecutions: 70,
      breakdown: { added: 70 },
      before: { id: before },
      after: { id: after },
    });
    expect(summary).not.toHaveProperty("changes");
    const raw = await callTool(fresh, "get_build_comparison", {
      baselineBuildId: before,
      view: "changes",
      kind: "added",
    });
    expectFitsModel(raw.content);
    const page = JSON.parse(raw.content);
    expect(page.total).toBe(70);
    expect(page.items.length).toBeLessThanOrEqual(50);
    expect(page.items[0]).toMatchObject({ kind: "added", before: null });
    expect(page.nextOffset).toBe(page.items.length);
    expect(
      (
        await toolJson(fresh, "get_build_comparison", {
          view: "changes",
          kind: "removed",
        })
      ).total,
    ).toBe(0);
    expect(
      await callTool(fresh, "get_build_comparison", {
        baselineBuildId: "missing",
      }),
    ).toMatchObject({ isError: true });
  });
});
