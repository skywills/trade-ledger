import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { aggregateAnalytics } from "../../src/server/analytics/aggregate.js";
import {
  DashboardFilters,
  ScopeWarning,
} from "../../src/web/dashboard/DashboardFilters.js";
import { readDashboardQuery } from "../../src/web/dashboard/query.js";
import { execution, snapshot } from "../fixtures/analytics.js";

it("shows the explicit currency and explains a mismatch without removing the selected account", () => {
  const s = snapshot();
  s.ledger.executions = [
    execution({ account: "A" }),
    execution({ key: "b", account: "B", currency: "EUR" }),
  ];
  const state = readDashboardQuery(
    "?unit=strategy&account=A&currency=EUR&preset=all",
    "overview",
    "2026-01-01",
  );
  const props = {
    view: "overview" as const,
    data: aggregateAnalytics(s, state.query),
    state,
  };
  const html = renderToStaticMarkup(<DashboardFilters {...props} />);
  const warning = renderToStaticMarkup(<ScopeWarning {...props} />);
  expect(html).toContain("All accounts");
  expect(warning).toContain("Account A has no EUR activity");
  expect(html).toContain(">EUR</option>");
  expect(html).toContain(">USD</option>");
});

it.each([
  ["today", "2027-01-01", "2027-01-01"],
  ["this-week", "2026-12-28", "2027-01-03"],
  ["last-week", "2026-12-21", "2026-12-27"],
])("resolves %s review dates across the year boundary", (preset, from, to) => {
  const state = readDashboardQuery(
    `?preset=${preset}`,
    "reports",
    "2027-01-01",
  );
  expect(state).toMatchObject({ error: null, query: { from, to } });
});
