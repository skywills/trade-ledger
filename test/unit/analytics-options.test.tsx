import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { optionAnalytics } from "../../src/server/analytics/options.js";
import { parseAnalyticsQuery } from "../../src/server/analytics/query.js";
import { resolveScope } from "../../src/server/analytics/scope.js";
import { accountLifecycles } from "../../src/server/lifecycles/accounting.js";
import { projectLifecycles } from "../../src/server/lifecycles/project.js";
import { OptionsSchema } from "../../src/shared/options.js";
import { OptionsPanel } from "../../src/web/dashboard/OptionsPanel.js";
import { snapshot } from "../fixtures/analytics.js";
import {
  assigned,
  call,
  execution,
  fixture,
  put,
} from "../fixtures/lifecycles.js";

function report(
  f: ReturnType<typeof assigned>,
  query: Record<string, string> = {},
) {
  const scope = resolveScope(
    snapshot(f),
    parseAnalyticsQuery({ currency: "USD", ...query }),
  );
  return OptionsSchema.parse(optionAnalytics(scope));
}

it("counts only short opening and buyback trade cash in scope, with exact cents and separate accounts", () => {
  const sell = execution("sell", put, "-2", "9007199254740993.13", 1, "open");
  const f = fixture([
    ["p", sell],
    ["p", execution("buy", put, "1", "-1.01", 2, "close")],
    ["long", execution("protect", put, "1", "-80", 1, "open")],
    ["long", execution("exit", put, "-1", "85", 2, "close")],
    ["other", { ...sell, key: "other", account: "B" }],
    ["fx", { ...sell, key: "fx", currency: "CAD" }],
    ["mixed", { ...sell, key: "ambiguous", action: "mixed" }],
  ]);
  const data = report(f, { unit: "strategy", to: "2026-10-02" });
  expect(data.premiums).toHaveLength(2);
  expect(data.premiums[0]).toMatchObject({
    account: "A",
    underlying: "XYZ",
    right: "P",
    openingCash: "9007199254740993.13",
    buybackCash: "-1.01",
    netCash: "9007199254740992.12",
    contractsSold: "2",
  });
  expect(data.ambiguousTrades).toBe(1);
  expect(data.wheels).toBeNull();
  expect(
    report(f, { unit: "strategy", account: "A", from: "2026-10-02" }).premiums,
  ).toMatchObject([{ netCash: "-1.01", contractsSold: "0" }]);
});

function wheel(attached = true) {
  const f = assigned(true);
  const calls = fixture([
    ["call", execution("write", call, "-1", "100", 3, "open")],
    ["call", execution("buyback", call, "1", "-10", 6, "close")],
  ]);
  f.ledger.executions.push(...calls.ledger.executions);
  f.projection.strategies.push(...calls.projection.strategies);
  f.projection.allocations.push(...calls.projection.allocations);
  const projection = projectLifecycles(
    f.ledger,
    f.projection,
    attached
      ? [
          {
            id: "__validate__",
            sequence: 1,
            kind: "lifecycle_attachment",
            sources: [],
            strategyIds: [],
            supersedesId: null,
            payload: {
              opening: {
                strategyId: "call",
                executionKey: "write",
                role: "open",
              },
              targets: [{ lifecycleId: "p-open", quantity: "-1" }],
            },
          },
        ]
      : [],
    ({ openingExecutionKey }) => openingExecutionKey,
  );
  f.projection.lifecycles = accountLifecycles(
    f.ledger,
    f.projection,
    projection,
  );
  return f;
}

it("counts the assigned contract once, and requires attached coverage to detect an unnamed Wheel", () => {
  const data = report(wheel(), { basis: "reconstructed", from: "2026-10-02" });
  expect(data.assignments).toMatchObject([
    { date: "2026-10-02", contracts: "1", strike: "100", right: "P" },
  ]);
  expect(data.wheels).toMatchObject([
    {
      campaign: null,
      underlying: "XYZ",
      closed: 1,
      pnl: "-60",
      winRatePct: "0",
    },
  ]);
  expect(report(wheel(false)).wheels).toEqual([]);
  expect(report(wheel(), { to: "2026-10-06" }).wheels).toEqual([]);
  const html = renderToStaticMarkup(
    <OptionsPanel data={data} currency="USD" />,
  );
  expect(html).toContain("-60.00");
  expect(html).toContain("2026-10-02");
  expect(html).toContain("XYZ");
});

it("uses each named campaign once, with missing P&L excluded from the win rate", () => {
  const f = wheel();
  const p = f.projection.lifecycles;
  const cycle = p?.lifecycles[0];
  if (!p || !cycle) throw Error("Missing lifecycle");
  cycle.campaignId = "wheel";
  cycle.complete = false;
  p.campaigns.push({
    id: "wheel",
    name: "Rotation",
    underlyingKey: cycle.underlyingKey,
    account: "A",
    currency: "USD",
    lifecycleIds: [cycle.id],
  });
  expect(report(f, { campaignId: "wheel" }).wheels).toMatchObject([
    {
      campaign: "Rotation",
      closed: 1,
      eligible: 0,
      winRatePct: null,
      pnl: null,
    },
  ]);
});

it("retains only selected strategy slices of a shared buyback and assignment", () => {
  const f = fixture([
    ["put-origin", execution("buy", put, "2", "-20", 4, "close")],
    [
      "put-origin",
      execution("assigned", put, "2", "0", 5, "close", "assignment"),
    ],
    ["other", execution("other-leg", call, "1", "-30", 1, "open")],
  ]);
  for (const a of f.projection.allocations.slice(0, 2)) {
    a.quantity = "1";
    if (a.executionKey === "buy") a.netCash = "-10";
    f.projection.allocations.push({ ...a, strategyId: "other" });
  }
  const data = report(f, { unit: "strategy", strategyType: "short_put" });
  expect(data.premiums).toMatchObject([{ netCash: "-10" }]);
  expect(data.assignments).toMatchObject([{ contracts: "1" }]);
});

it("pages assignments and links each visible event to import evidence", () => {
  const f = assigned();
  for (let i = 0; i < 25; i++)
    f.ledger.executions.push(
      execution(`assigned${i}`, put, "1", "0", 3, "close", "assignment"),
    );
  const data = report(f, { unit: "strategy" });
  const html = renderToStaticMarkup(
    <OptionsPanel data={data} currency="USD" />,
  );
  expect(html).toContain("/imports?import=imp&amp;row=3");
  expect(html).not.toContain("/imports?import=imp&amp;row=2");
  expect(html).toContain("Page 1 of 2");
});
