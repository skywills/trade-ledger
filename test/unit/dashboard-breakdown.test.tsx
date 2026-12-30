import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { GroupRow } from "../../src/shared/analytics.js";
import {
  BreakdownTable,
  headlineKeys,
} from "../../src/web/dashboard/BreakdownTable.js";

function rows(count: number): GroupRow[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `value:U${i}`,
    label: `U${i}`,
    closed: 1,
    eligible: 1,
    missing: 0,
    wins: 1,
    losses: 0,
    breakeven: 0,
    pnl: i === 3 ? null : String(i - 50),
    winRatePct: "100",
  }));
}

describe("breakdown capping", () => {
  it("keeps every row when the table is short", () => {
    expect(headlineKeys(rows(20), 10)).toBeNull();
    expect(headlineKeys(rows(5), 10)).toBeNull();
  });
  it("keeps the ten best and ten worst rows by P&L", () => {
    const keys = headlineKeys(rows(105), 10);
    expect(keys?.size).toBe(20);
    expect(keys?.has("value:U104")).toBe(true);
    expect(keys?.has("value:U95")).toBe(true);
    expect(keys?.has("value:U0")).toBe(true);
    expect(keys?.has("value:U10")).toBe(true);
    expect(keys?.has("value:U50")).toBe(false);
    expect(keys?.has("value:U3")).toBe(false);
  });
  it("renders a collapsed table with an accessible show-all toggle", () => {
    const html = renderToStaticMarkup(
      <BreakdownTable
        title="Performance by underlying"
        rows={rows(105)}
        currency="USD"
      />,
    );
    expect(html.match(/<tr/g)?.length).toBe(21);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Show all 105");
    expect(html).toContain("10 best and 10 worst of 105");
  });
  it("offers no toggle for short tables", () => {
    const html = renderToStaticMarkup(
      <BreakdownTable title="By strategy" rows={rows(4)} currency="USD" />,
    );
    expect(html).not.toContain("Show all");
    expect(html.match(/<tr/g)?.length).toBe(5);
  });
});
