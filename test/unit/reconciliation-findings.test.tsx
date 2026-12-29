import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { reconciliationFindings } from "../../src/server/review/reconciliation.js";
import type { Issue } from "../../src/shared/domain.js";
import { Reconciliation } from "../../src/web/insights/Quality.js";
import { execution } from "../fixtures/analytics.js";

it("groups identical strategy and lifecycle evidence, explains split fills and preserves sub-cent deltas", () => {
  const e = execution({
    quantity: "2",
    sources: [{ importId: "a/b", rowNumber: 5 }],
  });
  const issue = (kind: "strategy" | "lifecycle"): Issue => ({
    code: "PNL_RECONCILIATION",
    key: kind,
    sources: e.sources,
    severity: "warning",
    reconciliation: {
      version: 1,
      owners: [{ id: "a/b", kind }],
      slices: [
        { executionKey: e.key, role: "open", quantity: "1", netCash: "-12.31" },
      ],
      currency: "USD",
      brokerPnl: "100000000000000000000",
      reconstructedPnl: "99999999999999999999.9999",
    },
  });
  const rows = reconciliationFindings(
    [issue("strategy"), issue("lifecycle")],
    [e],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    difference: "-0.0001",
    slices: [{ split: true, role: "open", quantity: "1" }],
  });
  const html = renderToStaticMarkup(
    <Reconciliation items={rows} buildId="b 1" />,
  );
  for (const text of [
    "-0.0001",
    "Split fill",
    "/lifecycles/a%2Fb?expectedBuildId=b%201",
    "/strategies/a%2Fb",
    "row 5",
  ])
    expect(html).toContain(text);
  const legacy = {
    key: "old",
    code: "PNL_RECONCILIATION",
    severity: "warning",
    sources: e.sources,
  } as const;
  const incomplete = reconciliationFindings([legacy, issue("strategy")], []);
  expect(incomplete).toHaveLength(2);
  const missing = renderToStaticMarkup(
    <Reconciliation items={incomplete} buildId="test" />,
  );
  expect(missing).toContain("Execution unavailable");
  expect(missing).toContain("No retained breakdown");
});
