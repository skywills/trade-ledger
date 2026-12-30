import { beforeEach, describe, expect, it, vi } from "vitest";
import { request, requestJson } from "../../src/web/api.js";
import { rebuildLifecycles } from "../../src/web/lifecycles/api.js";
import {
  applySpreadDecisions,
  mergeDecision,
  parseSpreadSuggestions,
  type SpreadSuggestionView,
} from "../../src/web/review/spread-api.js";
import {
  countByShape,
  fetchLegMetadata,
  fetchSuggestionMetadata,
  type LegMetadata,
  mergeDecisions,
  planMerge,
  planNeedsNotice,
} from "../../src/web/review/spread-merge-plan.js";

vi.mock("../../src/web/api.js", async (original) => ({
  ...(await original<object>()),
  request: vi.fn(),
  requestJson: vi.fn(),
}));
vi.mock("../../src/web/lifecycles/api.js", async (original) => ({
  ...(await original<object>()),
  rebuildLifecycles: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
});

function view(
  id: string,
  underlying = "ACME",
  shape = "bull_put_spread",
): SpreadSuggestionView {
  const leg = (suffix: string, strike: string, quantity: string) => ({
    strategyId: `${id}-${suffix}`,
    executionKeys: [`${id}-${suffix}-e`],
    symbol: `${underlying} P${strike}`,
    putCall: "P",
    strike,
    expiry: "2026-04-17",
    quantity,
    netCash: "0",
  });
  const [parsed] = parseSpreadSuggestions([
    {
      key: `strategy:SPREAD_CANDIDATE:${id}`,
      code: "SPREAD_CANDIDATE",
      candidateMetadata: {
        shape,
        strategyIds: [`${id}-long`, `${id}-short`],
        executionKeys: [],
        account: "U1",
        currency: "USD",
        underlying,
        openingDate: "2026-03-02",
        expiry: "2026-04-17",
        premium: "150",
        legs: [leg("long", "95", "1"), leg("short", "100", "-1")],
      },
    },
  ]);
  if (parsed === undefined) throw new Error("fixture did not parse");
  return parsed;
}

function metadata(...entries: LegMetadata[]): Map<string, LegMetadata> {
  return new Map(entries.map((entry) => [entry.strategyId, entry]));
}

// The mocked `request` skips schema parsing, so apply its default here.
const page = (items: object[], total = items.length, pageNo = 1) => ({
  items: items.map((item) => ({ strategyIds: [], ...item })),
  page: pageNo,
  pageSize: 100,
  total,
  buildId: null,
  stale: false,
});

describe("leg metadata", () => {
  it("reads the newest effective note and stop price for one strategy", async () => {
    vi.mocked(request).mockResolvedValueOnce(
      page([
        {
          kind: "notes",
          effective: false,
          payload: { strategyId: "s", text: "superseded" },
        },
        {
          kind: "notes",
          effective: true,
          payload: { strategyId: "s", text: "newest" },
        },
        {
          kind: "notes",
          effective: true,
          payload: { strategyId: "s", text: "older" },
        },
        {
          kind: "stop_loss",
          effective: true,
          payload: { strategyId: "other", price: "9" },
        },
        {
          kind: "stop_loss",
          effective: true,
          payload: { strategyId: "s", price: "1.50" },
        },
        {
          kind: "group_merge",
          effective: true,
          payload: { chosenStrategyId: "s", mergedStrategyIds: ["t"] },
        },
      ]),
    );
    expect(await fetchLegMetadata("s")).toEqual({
      strategyId: "s",
      notes: "newest",
      stopLoss: "1.50",
    });
    expect(vi.mocked(request).mock.calls[0]?.[0]).toBe(
      "/api/decisions?strategyId=s&pageSize=100&page=1",
    );
  });

  it("reports nothing recorded as null and follows later pages", async () => {
    vi.mocked(request)
      .mockResolvedValueOnce(
        page(
          [{ kind: "manual_allocation", effective: true, payload: {} }],
          2,
          1,
        ),
      )
      .mockResolvedValueOnce(page([], 2, 2));
    expect(await fetchLegMetadata("s")).toEqual({
      strategyId: "s",
      notes: null,
      stopLoss: null,
    });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("looks up every leg of every suggestion once", async () => {
    vi.mocked(request).mockResolvedValue(page([]));
    const found = await fetchSuggestionMetadata([view("a"), view("a")]);
    expect([...found.keys()]).toEqual(["a-long", "a-short"]);
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe("merge plan", () => {
  it("keeps the first leg when no leg carries a note or stop", () => {
    const plan = planMerge(view("a"), metadata());
    expect(plan).toMatchObject({
      survivorId: "a-long",
      carriedNotes: [],
      droppedStops: [],
      noteText: null,
    });
    expect(planNeedsNotice(plan)).toBe(false);
    expect(mergeDecisions(view("a"), plan, "req")).toEqual([
      mergeDecision(view("a"), "req"),
    ]);
  });

  it("makes the only annotated leg the survivor so nothing moves", () => {
    const plan = planMerge(
      view("a"),
      metadata({ strategyId: "a-short", notes: "my thesis", stopLoss: null }),
    );
    expect(plan.survivorId).toBe("a-short");
    expect(plan.noteText).toBeNull();
    const [merge, ...rest] = mergeDecisions(view("a"), plan, "req");
    expect(rest).toEqual([]);
    expect(merge?.payload).toEqual({
      chosenStrategyId: "a-short",
      mergedStrategyIds: ["a-long"],
    });
  });

  it("copies the other legs' notes and stop prices onto the survivor", () => {
    const suggestion = view("a");
    const plan = planMerge(
      suggestion,
      metadata(
        { strategyId: "a-long", notes: "hedge leg", stopLoss: "0.40" },
        { strategyId: "a-short", notes: "income leg", stopLoss: "3.10" },
      ),
    );
    expect(plan.survivorId).toBe("a-long");
    expect(plan.carriedNotes).toEqual([
      { leg: "Sell 1 · 100 put · exp 2026-04-17", value: "income leg" },
    ]);
    expect(plan.droppedStops).toEqual([
      { leg: "Sell 1 · 100 put · exp 2026-04-17", value: "3.10" },
    ]);
    expect(plan.noteText).toBe(
      [
        "hedge leg",
        "From Sell 1 · 100 put · exp 2026-04-17: income leg",
        "Stop price before combining (Sell 1 · 100 put · exp 2026-04-17): 3.10",
      ].join("\n\n"),
    );
    expect(planNeedsNotice(plan)).toBe(true);
    const bodies = mergeDecisions(suggestion, plan, "req");
    expect(bodies.map((body) => body.kind)).toEqual(["notes", "group_merge"]);
    expect(bodies[0]).toMatchObject({
      clientRequestId: "req:note",
      strategyIds: ["a-long"],
      payload: { strategyId: "a-long", text: plan.noteText },
    });
  });

  it("prefers the leg with a stop price over a leg with only a note", () => {
    const plan = planMerge(
      view("a"),
      metadata(
        { strategyId: "a-long", notes: "note only", stopLoss: null },
        { strategyId: "a-short", notes: null, stopLoss: "2" },
      ),
    );
    expect(plan.survivorId).toBe("a-short");
    expect(plan.droppedStops).toEqual([]);
    expect(plan.noteText).toBe(
      "From Buy 1 · 95 put · exp 2026-04-17: note only",
    );
  });

  it("counts suggestions by underlying and shape", () => {
    expect(
      countByShape([
        view("a", "ZED"),
        view("b", "ACME", "iron_condor"),
        view("c", "ACME"),
        view("d", "ACME"),
      ]),
    ).toEqual([
      { underlying: "ACME", shape: "bull_put_spread", count: 2 },
      { underlying: "ACME", shape: "iron_condor", count: 1 },
      { underlying: "ZED", shape: "bull_put_spread", count: 1 },
    ]);
  });
});

describe("bulk apply", () => {
  const groups = ["a", "b", "c"].map((id) => [
    mergeDecision(view(id), `req-${id}`),
  ]);

  it("records every decision in order and rebuilds once", async () => {
    const order: string[] = [];
    vi.mocked(requestJson).mockImplementation(
      async (_path, _schema, _m, body) => {
        order.push((body as { clientRequestId: string }).clientRequestId);
        return { decision: { id: "d", sequence: 1, kind: "x", payload: {} } };
      },
    );
    vi.mocked(rebuildLifecycles).mockImplementation(async () => {
      order.push("rebuild");
    });
    expect(await applySpreadDecisions(groups)).toEqual({
      applied: 3,
      total: 3,
      failure: null,
      rebuildFailure: null,
    });
    expect(order).toEqual(["req-a", "req-b", "req-c", "rebuild"]);
  });

  it("stops at the first refusal, reports the count and still rebuilds once", async () => {
    const refused = new Error("refused");
    vi.mocked(requestJson)
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(refused);
    const outcome = await applySpreadDecisions(groups);
    expect(outcome).toEqual({
      applied: 1,
      total: 3,
      failure: refused,
      rebuildFailure: null,
    });
    expect(requestJson).toHaveBeenCalledTimes(2);
    expect(rebuildLifecycles).toHaveBeenCalledTimes(1);
  });

  it("does not rebuild when nothing was recorded", async () => {
    vi.mocked(requestJson).mockRejectedValue(new Error("refused"));
    expect((await applySpreadDecisions(groups)).applied).toBe(0);
    expect(rebuildLifecycles).not.toHaveBeenCalled();
  });

  it("reports a failed rebuild without losing the applied count", async () => {
    const failed = new Error("build failed");
    vi.mocked(requestJson).mockResolvedValue({});
    vi.mocked(rebuildLifecycles).mockRejectedValue(failed);
    expect(await applySpreadDecisions(groups)).toEqual({
      applied: 3,
      total: 3,
      failure: null,
      rebuildFailure: failed,
    });
  });
});
