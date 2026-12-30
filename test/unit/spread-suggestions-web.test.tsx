import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { request, requestJson } from "../../src/web/api.js";
import { rebuildLifecycles } from "../../src/web/lifecycles/api.js";
import { SpreadSuggestionList } from "../../src/web/review/SpreadSuggestions.js";
import {
  applySpreadDecision,
  dismissDecision,
  fetchSpreadSuggestions,
  groupByUnderlying,
  legLabel,
  mergeDecision,
  parseSpreadSuggestions,
  type SpreadSuggestionView,
  suggestionPage,
} from "../../src/web/review/spread-api.js";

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

function issue(id: string, underlying = "ACME", openingDate = "2026-03-02") {
  return {
    key: `strategy:SPREAD_CANDIDATE:${id}`,
    code: "SPREAD_CANDIDATE",
    severity: "warning",
    sources: [],
    candidateMetadata: {
      shape: "bull_put_spread",
      strategyIds: [`${id}-long`, `${id}-short`],
      executionKeys: [`${id}-e1`, `${id}-e2`],
      account: "U1",
      currency: "USD",
      underlying,
      openingDate,
      expiry: "2026-04-17",
      premium: "1149.5",
      legs: [
        {
          strategyId: `${id}-long`,
          executionKeys: [`${id}-e1`],
          symbol: "ACME P95",
          putCall: "P",
          strike: "95",
          expiry: "2026-04-17",
          quantity: "1",
          netCash: "-100.5",
        },
        {
          strategyId: `${id}-short`,
          executionKeys: [`${id}-e2`],
          symbol: "ACME P100",
          putCall: "P",
          strike: "100",
          expiry: "2026-04-17",
          quantity: "-1",
          netCash: "1250",
        },
      ],
    },
  };
}

function view(id: string, underlying?: string, date?: string) {
  const [parsed] = parseSpreadSuggestions([issue(id, underlying, date)]);
  if (parsed === undefined) throw new Error("fixture did not parse");
  return parsed;
}

describe("spread suggestion client model", () => {
  it("keeps only well-formed spread candidates", () => {
    const parsed = parseSpreadSuggestions([
      issue("a"),
      { ...issue("b"), code: "PNL_RECONCILIATION" },
      { ...issue("c"), candidateMetadata: { shape: "bull_put_spread" } },
      null,
    ]);
    expect(parsed.map((s) => s.key)).toEqual(["strategy:SPREAD_CANDIDATE:a"]);
    expect(parsed[0]?.premium).toBe("1149.5");
  });

  it("orders by underlying then date and pages ten at a time", () => {
    const all = Array.from({ length: 12 }, (_, i) =>
      view(`s${String(i).padStart(2, "0")}`, i % 2 ? "ZED" : "ACME"),
    );
    const first = suggestionPage(all, 1);
    expect(first).toMatchObject({ page: 1, pages: 2, total: 12 });
    expect(first.items).toHaveLength(10);
    expect(groupByUnderlying(first.items).map((g) => g.underlying)).toEqual([
      "ACME",
      "ZED",
    ]);
    expect(groupByUnderlying(first.items)[0]?.suggestions).toHaveLength(6);
    const last = suggestionPage(all, 9);
    expect(last.page).toBe(2);
    expect(last.items.map((s) => s.underlying)).toEqual(["ZED", "ZED"]);
    expect(suggestionPage([], 3)).toMatchObject({ page: 1, pages: 1 });
  });

  it("describes a leg in trading terms", () => {
    const suggestion = view("a");
    expect(suggestion.legs.map(legLabel)).toEqual([
      "Buy 1 · 95 put · exp 2026-04-17",
      "Sell 1 · 100 put · exp 2026-04-17",
    ]);
  });

  it("builds the merge and dismissal decisions the server accepts", () => {
    const suggestion = view("a");
    expect(mergeDecision(suggestion, "req-1")).toEqual({
      kind: "group_merge",
      clientRequestId: "req-1",
      author: "user",
      sources: [],
      strategyIds: ["a-long", "a-short"],
      supersedesId: null,
      payload: {
        chosenStrategyId: "a-long",
        mergedStrategyIds: ["a-short"],
      },
    });
    expect(dismissDecision(suggestion, "req-2")).toEqual({
      kind: "rejection",
      clientRequestId: "req-2",
      author: "user",
      sources: [],
      strategyIds: ["a-long", "a-short"],
      supersedesId: null,
      payload: {
        evidenceHash: "strategy:SPREAD_CANDIDATE:a",
        reason: "Not a spread",
      },
    });
  });

  it("asks the server for spread candidates only, page by page", async () => {
    vi.mocked(request)
      .mockResolvedValueOnce({
        items: [issue("a"), issue("c")],
        page: 1,
        pageSize: 2,
        total: 3,
        buildId: "b1",
        stale: false,
      })
      .mockResolvedValueOnce({
        items: [issue("b")],
        page: 2,
        pageSize: 2,
        total: 3,
        buildId: "b1",
        stale: false,
      });
    const loaded = await fetchSpreadSuggestions();
    expect(loaded.buildId).toBe("b1");
    expect(loaded.suggestions.map((s) => s.key)).toEqual([
      "strategy:SPREAD_CANDIDATE:a",
      "strategy:SPREAD_CANDIDATE:c",
      "strategy:SPREAD_CANDIDATE:b",
    ]);
    expect(vi.mocked(request).mock.calls.map(([path]) => path)).toEqual([
      "/api/review?code=SPREAD_CANDIDATE&pageSize=100&page=1",
      "/api/review?code=SPREAD_CANDIDATE&pageSize=100&page=2",
    ]);
  });

  it("records the decision and then rebuilds", async () => {
    const order: string[] = [];
    vi.mocked(requestJson).mockImplementation(async () => {
      order.push("decision");
      return { decision: { id: "d", sequence: 1, kind: "x", payload: {} } };
    });
    vi.mocked(rebuildLifecycles).mockImplementation(async () => {
      order.push("rebuild");
    });
    const body = mergeDecision(view("a"), "req-1");
    await applySpreadDecision(body);
    expect(order).toEqual(["decision", "rebuild"]);
    expect(vi.mocked(requestJson).mock.calls[0]?.slice(0, 4)).toEqual([
      "/api/decisions",
      expect.anything(),
      "POST",
      body,
    ]);
  });

  it("does not rebuild when the decision is refused", async () => {
    vi.mocked(requestJson).mockRejectedValue(new Error("refused"));
    await expect(
      applySpreadDecision(dismissDecision(view("a"), "req")),
    ).rejects.toThrow("refused");
    expect(rebuildLifecycles).not.toHaveBeenCalled();
  });
});

describe("spread suggestion list", () => {
  const noop = () => {};
  function render(
    suggestions: SpreadSuggestionView[],
    overrides: Partial<Parameters<typeof SpreadSuggestionList>[0]> = {},
  ) {
    return renderToStaticMarkup(
      <SpreadSuggestionList
        suggestions={suggestions}
        page={1}
        confirmingKey={null}
        busyKey={null}
        onPage={noop}
        onAskCombine={noop}
        onCancelCombine={noop}
        onCombine={noop}
        onDismiss={noop}
        {...overrides}
      />,
    );
  }

  it("lists shape, legs, open date and combined premium by underlying", () => {
    const html = render([view("a"), view("b", "ZED")]);
    expect(html).toContain("Bull put spread");
    expect(html).toContain("Sell 1 · 100 put · exp 2026-04-17");
    expect(html).toContain("2026-03-02");
    expect(html).toContain("1,149.50");
    expect(html).toContain("USD");
    expect(html.indexOf("ACME")).toBeLessThan(html.indexOf("ZED"));
    expect(html).toContain("Combine into one trade");
    expect(html).toContain("Not a spread");
    expect(html).not.toContain("Confirm combine");
  });

  it("asks for confirmation before combining", () => {
    const html = render([view("a")], {
      confirmingKey: "strategy:SPREAD_CANDIDATE:a",
    });
    expect(html).toContain("Confirm combine");
    expect(html).toContain("Cancel");
  });

  it("disables every action while one suggestion is being saved", () => {
    const html = render([view("a"), view("b")], {
      busyKey: "strategy:SPREAD_CANDIDATE:a",
    });
    expect(html.match(/disabled=""/g)?.length).toBe(4);
    expect(html).toContain("Saving and rebuilding…");
  });

  it("shows ten per page with paging controls", () => {
    const all = Array.from({ length: 12 }, (_, i) => view(`s${i}`));
    const html = render(all);
    expect(html.match(/>Combine into one trade</g)?.length).toBe(10);
    expect(html).toContain("Page 1 of 2");
    expect(render(all, { page: 2 }).match(/>Not a spread</g)?.length).toBe(2);
  });

  it("renders nothing when there is nothing to suggest", () => {
    expect(render([])).toBe("");
  });
});
