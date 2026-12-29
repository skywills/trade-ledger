import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { aggregateAnalytics } from "../../src/server/analytics/aggregate.js";
import { Calendar } from "../../src/web/dashboard/Calendar.js";
import { snapshot, strategy } from "../fixtures/analytics.js";

function calendar(pnls: (string | null)[]) {
  const s = snapshot();
  s.projection.strategies = pnls.map((brokerPnl, i) =>
    strategy({
      id: String(i),
      openingDate: "2024-02-01",
      closeDate: `2024-02-${29 - i}`,
      brokerPnl,
    }),
  );
  const data = aggregateAnalytics(s, {
    currency: pnls.length ? "USD" : undefined,
    unit: "strategy",
    basis: "broker",
  });
  return renderToStaticMarkup(<Calendar data={data} />);
}

it("keeps leap days, tiny losses, unknown amounts and flat days distinct in build-pinned links", () => {
  const html = calendar(["10", "-0.001", null, "0"]);
  expect(html).toContain("February 2024");
  expect(html).toContain("2024-02-29");
  expect(html).toContain('class="profit strong"');
  expect(html).toContain('class="loss"');
  expect(html).toContain('class="unknown"');
  expect(html).toContain('class="flat"');
  expect(html).toContain("expectedBuildId=build");
});
it("explains an empty calendar", () =>
  expect(calendar([])).toContain("No closes"));
