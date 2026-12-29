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

it("separates a closing-row basis residual from opening cash precision without changing the broker result", () => {
  const close = execution({
    key: "close",
    instrument: { ...execution().instrument, assetClass: "OPT" },
    event: "trade",
    action: "close",
    quantity: "1",
    netCash: "-20.03",
    basis: "75.01",
    brokerPnl: "54.90",
  });
  const issue: Issue = {
    key: "gap",
    code: "PNL_RECONCILIATION",
    severity: "warning",
    sources: [],
    reconciliation: {
      version: 1,
      currency: "USD",
      owners: [{ kind: "strategy", id: "s" }],
      slices: [
        {
          executionKey: close.key,
          role: "close",
          quantity: "1",
          netCash: close.netCash,
        },
      ],
      brokerPnl: "54.90",
      reconstructedPnl: "54.981",
    },
  };
  const findings = (patch: Partial<typeof close>) =>
    reconciliationFindings([issue], [{ ...close, ...patch }]);
  expect(findings({})[0]).toMatchObject({
    difference: "0.081",
    brokerPnl: "54.90",
    slices: [
      { basisCheck: { basis: "75.01", reported: "54.90", residual: "0.08" } },
    ],
  });
  expect(
    renderToStaticMarkup(
      <Reconciliation items={findings({})} buildId="active" />,
    ),
  ).toContain("0.08 USD");
  for (const patch of [
    { quantity: "2" },
    { basis: null },
    { brokerPnl: null },
    { event: "assignment" as const },
    { netCash: "-20.04" },
    { currency: "EUR" },
  ])
    expect(findings(patch)[0]?.slices[0]?.basisCheck).toBeNull();
});
