import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { aggregateAnalytics } from "../../src/server/analytics/aggregate.js";
import { DataQuality } from "../../src/web/dashboard/DataQuality.js";
import { performanceFixture } from "../fixtures/analytics.js";

const base = aggregateAnalytics(performanceFixture(), {
  currency: "USD",
  basis: "broker",
  unit: "strategy",
});
const render = (quality: Partial<typeof base.quality>, missing = 0) =>
  renderToStaticMarkup(
    <DataQuality
      data={{
        ...base,
        performance: { ...base.performance, missing },
        quality: {
          undatedClosed: 0,
          unresolved: 0,
          estimatedClosed: 0,
          basisReconciledClosed: 0,
          excludedUnallocated: 0,
          ...quality,
        },
      }}
    />,
  );

it("collapses every quality notice into one counted summary line", () => {
  const html = render(
    { undatedClosed: 2, unresolved: 3, estimatedClosed: 4 },
    1,
  );
  expect(html.match(/<details/g)).toHaveLength(1);
  expect(html).not.toContain("<details open");
  expect(html).toMatch(/<summary[^>]*>.*4 data quality issues/s);
  expect(html).toContain("scope=undated-closed");
  expect(html).toContain("3 unresolved strategy components");
});
it("uses the singular and keeps warnings distinct from notes", () => {
  expect(render({ unresolved: 3 })).toContain("1 data quality issue<");
  const note = render({ basisReconciledClosed: 7 });
  expect(note).toContain("1 data note");
  expect(note).not.toContain("dashboard-quality-warning");
  expect(note).toContain("matched to opening costs");
  expect(note).toContain('title="Basis-reconciled');
});
it("renders nothing when the data is clean", () => {
  expect(render({})).toBe("");
});
