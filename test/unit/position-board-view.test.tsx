import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildPositionBoard } from "../../src/server/analytics/position-board.js";
import {
  PositionBoardResponseSchema,
  sortPositionRows,
} from "../../src/shared/positions.js";
import { PositionBoardView } from "../../src/web/dashboard/PositionBoard.js";
import {
  boardSnapshot,
  optionContract,
  stockContract,
} from "../fixtures/position-board.js";

const EXPIRED_FLAG = "Expired — no closing or expiry event imported";
function board(asOf = "2026-10-20") {
  const s = boardSnapshot([
    {
      id: "old",
      instrument: optionContract({ expiry: "2026-10-16", strike: "90" }),
      opened: "-1",
      netCash: "55",
    },
    {
      id: "csp",
      instrument: optionContract(),
      opened: "-2",
      netCash: "300",
      account: "SIM-B",
    },
    {
      id: "far",
      instrument: optionContract({ expiry: "2026-11-20", putCall: "C" }),
      opened: "1",
      netCash: "-1250.5",
    },
    { id: "stk", instrument: stockContract, opened: "100", netCash: "-5000" },
    {
      id: "gap",
      instrument: optionContract({ strike: "80" }),
      opened: "-1",
      netCash: "40",
    },
  ]);
  // "gap" keeps a remainder its opening allocations cannot explain.
  s.projection.allocations = s.projection.allocations.map((a) =>
    a.strategyId === "gap" ? { ...a, role: "close" as const } : a,
  );
  // The wire format is what the component receives.
  return PositionBoardResponseSchema.parse(
    JSON.parse(JSON.stringify(buildPositionBoard(s, { asOf }))),
  );
}
const html = (data = board()) =>
  renderToStaticMarkup(<PositionBoardView data={data} />);

describe("position board view", () => {
  it("groups contracts by expiry week with totals and strategy links", () => {
    const out = html();
    expect(out).toContain("Week of 2026-10-12 to 2026-10-18");
    expect(out).toContain("Week of 2026-10-19 to 2026-10-25");
    expect(out).toContain("Week of 2026-11-16 to 2026-11-22");
    expect(out).toContain("No expiry date");
    expect(out.indexOf("Week of 2026-10-12")).toBeLessThan(
      out.indexOf("Week of 2026-10-19"),
    );
    expect(out.indexOf("Week of 2026-11-16")).toBeLessThan(
      out.indexOf("No expiry date"),
    );
    expect(out).toContain("XYZ 23 Oct 2026 100 P");
    expect(out).toContain('href="/strategies/csp?expectedBuildId=build"');
    expect(out).toContain("csp trade");
    // 2026-10-19 week: 300 known, one short put without a derivable basis.
    expect(out).toMatch(/Premium received[^<]*<strong>300\.00<\/strong>/);
    expect(out).toContain("1 of 2 known");
    // 100×100×2 + 80×100×1
    expect(out).toMatch(
      /Cash-secured notional[^<]*<strong>28,000\.00<\/strong>/,
    );
    expect(out).toContain("not margin");
    expect(out).toContain("1,250.50");
    expect(out).toContain("98.50");
    expect(out).toContain("per contract");
  });

  it("flags expired holdings without calling them closed and highlights the next 7 days", () => {
    const out = html();
    expect(out.split(EXPIRED_FLAG).length - 1).toBeGreaterThanOrEqual(1);
    expect(out).toContain("position-row-expired");
    expect(out).toContain("Expiring within 7 days");
    expect(out).toContain("position-row-soon");
    expect(out).toContain("in 3 days");
    expect(out).toContain("4 days ago");
    expect(out.toLowerCase()).not.toMatch(/\bclosed\b|liquidat|worthless/);
    const today = html(board("2026-10-23"));
    expect(today).toContain("today");
    expect(today).toContain("This week");
  });

  it("shows unknown amounts as Unavailable with coverage and never as zero", () => {
    const out = html();
    expect(out).toContain("Unavailable");
    expect(out).toContain("0 of 1 strategies known");
    expect(out).not.toMatch(/>0\.00</);
  });

  it("discloses unattributed holdings and ignored filters", () => {
    const data = { ...board(), unresolvedCount: 2, unscopedUnresolvedCount: 1 };
    const out = renderToStaticMarkup(
      <PositionBoardView data={data} ignoredFilters={["Strategy type"]} />,
    );
    expect(out).toContain("3 holdings could not be attributed");
    expect(out).toContain("Strategy type");
    expect(html({ ...board(), rows: [], groups: [] })).toBe("");
  });

  it("sorts rows by any column with unknown values last in both directions", () => {
    const rows = board().rows;
    const ids = (
      key: Parameters<typeof sortPositionRows>[1],
      dir: "asc" | "desc",
    ) => sortPositionRows(rows, key, dir).map((r) => r.strategies[0]?.id);
    expect(ids("expiry", "asc")).toEqual(["old", "csp", "gap", "far", "stk"]);
    expect(ids("expiry", "desc")).toEqual(["far", "csp", "gap", "old", "stk"]);
    expect(ids("openingCash", "desc")).toEqual([
      "csp",
      "old",
      "far",
      "stk",
      "gap",
    ]);
    expect(ids("openingCash", "asc").at(-1)).toBe("gap");
    expect(ids("quantity", "asc")[0]).toBe("csp");
    expect(ids("quantity", "desc")[0]).toBe("stk");
    expect(ids("notional", "desc").slice(0, 3)).toEqual(["csp", "old", "gap"]);
    expect(ids("account", "desc")[0]).toBe("csp");
    expect(ids("breakeven", "asc").slice(0, 2)).toEqual(["old", "csp"]);
    expect(ids("contract", "asc").at(-1)).toBe("far");
    // The input is never reordered in place.
    expect(rows.map((r) => r.strategies[0]?.id)).toEqual(
      board().rows.map((r) => r.strategies[0]?.id),
    );
  });
});
