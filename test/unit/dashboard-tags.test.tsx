import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { aggregateAnalytics } from "../../src/server/analytics/aggregate.js";
import type { TaggedSnapshot } from "../../src/server/analytics/tags.js";
import {
  type AnalyticsResponse,
  AnalyticsResponseSchema,
} from "../../src/shared/analytics.js";
import {
  DashboardFilters,
  DashboardScopeChips,
} from "../../src/web/dashboard/DashboardFilters.js";
import { readDashboardQuery } from "../../src/web/dashboard/query.js";
import {
  TagBreakdown,
  tagFilterValue,
} from "../../src/web/dashboard/TagBreakdown.js";
import { snapshot, strategy } from "../fixtures/analytics.js";

function response(
  strategyTags: TaggedSnapshot["strategyTags"],
  unit: "strategy" | "lifecycle" = "strategy",
): AnalyticsResponse {
  const s = snapshot();
  s.projection.strategies = [
    strategy({ id: "a", brokerPnl: "100" }),
    strategy({ id: "b", brokerPnl: "-40" }),
  ];
  const result = AnalyticsResponseSchema.parse(
    aggregateAnalytics(
      { ...s, ...(strategyTags ? { strategyTags } : {}) },
      { currency: "USD", unit: "strategy", basis: "broker" },
    ),
  );
  return { ...result, unit };
}
const tagged = new Map([
  ["a", { setup: "wheel", mistakes: [], tags: ["earnings", "swing"] }],
  ["b", { setup: null, mistakes: ["fomo"], tags: ["earnings"] }],
]);
const state = (search = "") => ({
  ...readDashboardQuery(search, "analysis", "2026-10-16"),
});

describe("performance by tag / setup / mistake", () => {
  it("shows the three breakdowns and says that the groups overlap", () => {
    const html = renderToStaticMarkup(<TagBreakdown data={response(tagged)} />);
    expect(html).toContain("Performance by tag / setup / mistake");
    expect(html).toContain('aria-label="Performance by tag"');
    expect(html).toContain('aria-label="Performance by setup"');
    expect(html).toContain('aria-label="Performance by mistake category"');
    expect(html).toContain("the groups overlap and do not add up to the total");
    expect(html).toContain("No setup");
    expect(html).toContain("No mistake recorded");
    expect(html).not.toContain("component strategies");
  });

  it("explains lifecycle inheritance when counting by lifecycle", () => {
    const html = renderToStaticMarkup(
      <TagBreakdown data={response(tagged, "lifecycle")} />,
    );
    expect(html).toContain(
      "A trade lifecycle carries every setup, mistake category and tag of its component strategies.",
    );
  });

  it("points to the journal when nothing is labelled yet", () => {
    const html = renderToStaticMarkup(
      <TagBreakdown data={response(new Map())} />,
    );
    expect(html).toContain("No closed trade in this selection is labelled yet");
    expect(html).not.toContain("<table");
  });

  it("says unavailable, not untagged, when the build was read without tags", () => {
    const html = renderToStaticMarkup(
      <TagBreakdown data={response(undefined)} />,
    );
    expect(html).toContain("Unavailable");
    expect(html).not.toContain("Untagged");
  });

  it("notes that a stale build does not count later labels", () => {
    const html = renderToStaticMarkup(
      <TagBreakdown data={{ ...response(tagged), stale: true }} />,
    );
    expect(html).toContain("not counted until the journal is rebuilt");
  });

  it("maps a breakdown row to its filter value", () => {
    expect(tagFilterValue("value:earnings")).toBe("earnings");
    expect(tagFilterValue("__untagged__")).toBe("__untagged__");
  });
});

describe("dashboard tag filters", () => {
  it("offers the labels in use and an untagged choice on Analysis", () => {
    const html = renderToStaticMarkup(
      <DashboardFilters
        state={state()}
        view="analysis"
        data={response(tagged)}
      />,
    );
    expect(html).toContain('aria-label="Tag"');
    expect(html).toContain('<option value="earnings">earnings</option>');
    expect(html).toContain('<option value="__untagged__">Untagged</option>');
    expect(html).toContain('aria-label="Setup"');
    expect(html).toContain('aria-label="Mistake category"');
  });

  it("hides the tag filters when no trade is labelled or on other views", () => {
    const none = renderToStaticMarkup(
      <DashboardFilters
        state={state()}
        view="analysis"
        data={response(new Map())}
      />,
    );
    expect(none).not.toContain('aria-label="Tag"');
    const overview = renderToStaticMarkup(
      <DashboardFilters
        state={state()}
        view="overview"
        data={response(tagged)}
      />,
    );
    expect(overview).not.toContain('aria-label="Tag"');
  });

  it("shows an active tag filter as a removable chip", () => {
    const active = {
      ...state(),
      query: { ...state().query, tag: "earnings", mistake: "__untagged__" },
    };
    const html = renderToStaticMarkup(
      <DashboardScopeChips
        state={active}
        view="analysis"
        data={response(tagged)}
      />,
    );
    expect(html).toContain('aria-label="Remove tag filter"');
    expect(html).toContain("Tag: earnings ×");
    expect(html).toContain("Mistake category: none ×");
  });
});
