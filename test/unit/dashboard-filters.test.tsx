import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { aggregateAnalytics } from "../../src/server/analytics/aggregate.js";
import {
  DashboardFilters,
  ScopeWarning,
} from "../../src/web/dashboard/DashboardFilters.js";
import { readDashboardQuery } from "../../src/web/dashboard/query.js";
import { execution, snapshot, strategy } from "../fixtures/analytics.js";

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

it("offers only open holdings on Open Positions and a searchable symbol elsewhere", () => {
  const s = snapshot();
  const call = {
    ...execution().instrument,
    key: "OPT:MSFT",
    assetClass: "OPT",
    symbol: "MSFT  240216C00390000",
    underlying: "MSFT",
    expiry: "2024-02-16",
    strike: "390",
    putCall: "C" as const,
  };
  s.ledger.executions = [
    execution({ key: "held", instrument: call }),
    ...Array.from({ length: 120 }, (_, i) =>
      execution({
        key: `old-${i}`,
        instrument: {
          ...execution().instrument,
          key: `STK:OLD${i}`,
          symbol: `OLD${i}`,
          underlying: `OLD${i}`,
        },
      }),
    ),
  ];
  s.projection.strategies = [
    strategy({
      id: "open",
      status: "open",
      closeDate: null,
      positions: [{ instrumentKey: "OPT:MSFT", quantity: "-1" }],
    }),
  ];
  const render = (view: "open-positions" | "analysis", search: string) => {
    const state = readDashboardQuery(search, view, "2026-01-01");
    return renderToStaticMarkup(
      <DashboardFilters
        view={view}
        state={state}
        data={aggregateAnalytics(s, { ...state.query, symbol: undefined })}
      />,
    );
  };
  const positions = render(
    "open-positions",
    "?unit=strategy&currency=USD&symbol=OLD3",
  );
  expect(positions).toContain('<optgroup label="MSFT">');
  expect(positions).toContain(">MSFT 16 Feb 2024 390 C</option>");
  expect(positions).toContain("OLD3 (not held)");
  expect(positions).not.toContain("OLD4");
  expect(positions).toContain('<option value="value:MSFT">MSFT</option>');
  const analysis = render("analysis", "?unit=strategy&currency=USD");
  expect(analysis).toContain('type="search"');
  expect(analysis).toContain("<datalist");
  expect(analysis.match(/<option value="OLD/g)?.length).toBeLessThanOrEqual(50);
  expect(analysis).not.toMatch(/<select aria-label="Symbol"/);
});
