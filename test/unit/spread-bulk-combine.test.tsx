import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  bulkOutcomeMessage,
  MergeNotice,
  SpreadBulkConfirm,
} from "../../src/web/review/SpreadBulkCombine.js";
import { SpreadSuggestionList } from "../../src/web/review/SpreadSuggestions.js";
import {
  parseSpreadSuggestions,
  type SpreadSuggestionView,
} from "../../src/web/review/spread-api.js";
import {
  type MergePlan,
  planMerge,
} from "../../src/web/review/spread-merge-plan.js";

function view(id: string, underlying = "ACME"): SpreadSuggestionView {
  const leg = (suffix: string, strike: string, quantity: string) => ({
    strategyId: `${id}-${suffix}`,
    executionKeys: [],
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
        shape: "bull_put_spread",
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

function annotatedPlan(suggestion: SpreadSuggestionView): MergePlan {
  const [first = "", second = ""] = suggestion.strategyIds;
  return planMerge(
    suggestion,
    new Map([
      [first, { strategyId: first, notes: "keep me", stopLoss: "0.40" }],
      [second, { strategyId: second, notes: "<b>income</b>", stopLoss: "3" }],
    ]),
  );
}

const noop = () => {};

describe("merge notice", () => {
  it("renders nothing when no note or stop price moves", () => {
    expect(renderToStaticMarkup(<MergeNotice plan={null} />)).toBe("");
    expect(
      renderToStaticMarkup(
        <MergeNotice plan={planMerge(view("a"), new Map())} />,
      ),
    ).toBe("");
  });

  it("lists every note and stop price that moves, as text", () => {
    const html = renderToStaticMarkup(
      <MergeNotice plan={annotatedPlan(view("a"))} />,
    );
    expect(html).toContain("Sell 1 · 100 put · exp 2026-04-17");
    expect(html).toContain("&lt;b&gt;income&lt;/b&gt;");
    expect(html).toContain("Stop price 3 on");
    expect(html).not.toContain("keep me");
  });

  it("appears in the single-suggestion confirmation", () => {
    const suggestion = view("a");
    const html = renderToStaticMarkup(
      <SpreadSuggestionList
        suggestions={[suggestion]}
        page={1}
        confirmingKey={suggestion.key}
        confirmingPlan={annotatedPlan(suggestion)}
        busyKey={null}
        onPage={noop}
        onAskCombine={noop}
        onCancelCombine={noop}
        onCombine={noop}
        onDismiss={noop}
      />,
    );
    expect(html).toContain("Confirm combine");
    expect(html).toContain("Stop price 3 on");
  });
});

describe("combine all confirmation", () => {
  it("counts suggestions by underlying and shape and names moved notes", () => {
    const all = [view("a"), view("b"), view("c", "ZED")];
    const html = renderToStaticMarkup(
      <SpreadBulkConfirm
        suggestions={all}
        plans={new Map([[all[2]?.key ?? "", annotatedPlan(view("c", "ZED"))]])}
        busy={false}
        onConfirm={noop}
        onCancel={noop}
      />,
    );
    expect(html).toContain("Combine all 3 suggested spreads");
    expect(html).toContain("ACME · Bull put spread × 2");
    expect(html).toContain("ZED · Bull put spread × 1");
    expect(html).toContain("rebuilt once");
    expect(html).toContain("ZED Bull put spread, opened 2026-03-02");
    expect(html).toContain("Confirm combine all 3");
    expect(html).not.toContain('disabled=""');
  });

  it("disables both buttons while saving", () => {
    const html = renderToStaticMarkup(
      <SpreadBulkConfirm
        suggestions={[view("a"), view("b")]}
        plans={new Map()}
        busy
        onConfirm={noop}
        onCancel={noop}
      />,
    );
    expect(html.match(/disabled=""/g)?.length).toBe(2);
  });
});

describe("bulk outcome message", () => {
  const ok = { applied: 3, total: 3, failure: null, rebuildFailure: null };

  it("says nothing when everything was combined and rebuilt", () => {
    expect(bulkOutcomeMessage(ok)).toBeNull();
  });

  it("reports how many were applied before the first failure", () => {
    expect(
      bulkOutcomeMessage({
        ...ok,
        applied: 2,
        total: 5,
        failure: new Error("Strategies cannot be merged."),
      }),
    ).toBe(
      "Combined 2 of 5 suggestions, then stopped: Strategies cannot be merged. The remaining 3 were not combined.",
    );
  });

  it("reports saved decisions whose rebuild did not finish", () => {
    expect(
      bulkOutcomeMessage({ ...ok, rebuildFailure: new Error("Build failed.") }),
    ).toMatch(
      /^3 decisions were saved, but the journal rebuild did not finish/,
    );
  });
});
