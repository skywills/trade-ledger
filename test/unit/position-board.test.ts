import { describe, expect, it } from "vitest";
import {
  buildPositionBoard,
  expiryWeekStart,
} from "../../src/server/analytics/position-board.js";
import { execution } from "../fixtures/analytics.js";
import {
  boardSnapshot,
  optionContract,
  stockContract,
} from "../fixtures/position-board.js";

const AS_OF = "2026-10-20"; // a Tuesday
function only<T>(items: readonly T[]): T {
  if (items.length !== 1) throw new Error(`Expected one, got ${items.length}`);
  return items[0] as T;
}

describe("position board", () => {
  it("pro-rates premium by remaining over opened quantity after a partial close", () => {
    const put = optionContract();
    const s = boardSnapshot([
      {
        id: "csp",
        instrument: put,
        opened: "-3",
        netCash: "450",
        remaining: "-2",
      },
    ]);
    // The closing fill and its allocation must not affect the opening basis.
    s.ledger.executions.push(
      execution({
        key: "close-csp",
        instrument: put,
        quantity: "1",
        netCash: "-40",
      }),
    );
    s.projection.allocations.push({
      strategyId: "csp",
      executionKey: "close-csp",
      quantity: "1",
      netCash: "-40",
      brokerPnl: "110",
      pnlEstimated: false,
      role: "close",
    });
    const row = only(buildPositionBoard(s, { asOf: AS_OF }).rows);
    expect(row).toMatchObject({
      account: "SIM",
      currency: "USD",
      netQuantity: "-2",
      side: "short",
      openingCash: "300",
      premiumReceived: "300",
      costBasis: null,
      basisCoverage: { known: 1, total: 1 },
      // 300 / (2 × 100) = 1.50 per unit; short put breaks even at 98.50.
      breakeven: "98.5",
      breakevenStatus: "ok",
      // 100 × 100 × 2
      cashSecuredNotional: "20000",
      shortPut: true,
    });
    expect(row.strategies).toEqual([
      {
        id: "csp",
        description: "csp trade",
        type: "custom",
        quantity: "-2",
        openingCash: "300",
      },
    ]);
  });

  it("gives long options a cost basis and a per-contract breakeven above the call strike", () => {
    const call = optionContract({ putCall: "C", strike: "50" });
    const row = only(
      buildPositionBoard(
        boardSnapshot([
          { id: "lc", instrument: call, opened: "2", netCash: "-250" },
        ]),
        { asOf: AS_OF },
      ).rows,
    );
    expect(row).toMatchObject({
      side: "long",
      premiumReceived: null,
      costBasis: "250",
      breakeven: "51.25",
      cashSecuredNotional: null,
      shortPut: false,
    });
  });

  it("gives stock a quantity and cost basis only", () => {
    const row = only(
      buildPositionBoard(
        boardSnapshot([
          {
            id: "stk",
            instrument: stockContract,
            opened: "100",
            netCash: "-5000",
            remaining: "40",
          },
        ]),
        { asOf: AS_OF },
      ).rows,
    );
    expect(row).toMatchObject({
      netQuantity: "40",
      option: false,
      costBasis: "2000",
      premiumReceived: null,
      expiry: null,
      daysToExpiry: null,
      expired: false,
      expiringSoon: false,
      expiryWeek: "none",
      breakeven: null,
      breakevenStatus: "not_option",
      cashSecuredNotional: null,
    });
  });

  it("flags a position expired only once the as-of day is past the expiry day", () => {
    const s = boardSnapshot([
      {
        id: "p",
        instrument: optionContract({ expiry: "2026-10-23" }),
        opened: "-1",
        netCash: "100",
      },
    ]);
    const at = (asOf: string) => only(buildPositionBoard(s, { asOf }).rows);
    expect(at("2026-10-16")).toMatchObject({
      daysToExpiry: 7,
      expired: false,
      expiringSoon: true,
    });
    expect(at("2026-10-15")).toMatchObject({
      daysToExpiry: 8,
      expiringSoon: false,
    });
    expect(at("2026-10-23")).toMatchObject({
      daysToExpiry: 0,
      expired: false,
      expiringSoon: true,
    });
    expect(at("2026-10-24")).toMatchObject({
      daysToExpiry: -1,
      expired: true,
      expiringSoon: false,
    });
    const board = buildPositionBoard(s, { asOf: "2026-10-24" });
    expect(board.expiredCount).toBe(1);
    expect(board.expiringSoonCount).toBe(0);
    // An expired holding keeps its quantity: nothing is liquidated by date.
    expect(only(board.rows).netQuantity).toBe("-1");
  });

  it("defaults the as-of day to the snapshot's UTC date", () => {
    const s = boardSnapshot([]);
    s.generatedAt = "2026-10-16T23:59:59.000Z";
    expect(buildPositionBoard(s, {}).asOf).toBe("2026-10-16");
  });

  it("groups by Monday-to-Sunday expiry week with per-currency totals", () => {
    expect(expiryWeekStart("2026-10-19")).toBe("2026-10-19"); // Monday
    expect(expiryWeekStart("2026-10-25")).toBe("2026-10-19"); // Sunday
    expect(expiryWeekStart("2026-10-26")).toBe("2026-10-26");
    expect(expiryWeekStart("2027-01-01")).toBe("2026-12-28");
    const board = buildPositionBoard(
      boardSnapshot([
        {
          id: "fri",
          instrument: optionContract({ expiry: "2026-10-23" }),
          opened: "-1",
          netCash: "120",
        },
        {
          id: "sun",
          instrument: optionContract({ expiry: "2026-10-25", strike: "90" }),
          opened: "-2",
          netCash: "80",
        },
        {
          id: "next",
          instrument: optionContract({ expiry: "2026-10-26", putCall: "C" }),
          opened: "-1",
          netCash: "60",
        },
        {
          id: "long",
          instrument: optionContract({ expiry: "2026-10-30", strike: "80" }),
          opened: "1",
          netCash: "-30",
        },
        { id: "stk", instrument: stockContract, opened: "10", netCash: "-900" },
      ]),
      { asOf: AS_OF },
    );
    expect(board.groups.map((g) => g.key)).toEqual([
      "2026-10-19",
      "2026-10-26",
      "none",
    ]);
    expect(board.groups[0]).toMatchObject({
      weekStart: "2026-10-19",
      weekEnd: "2026-10-25",
      positions: 2,
      expiringSoon: 2,
      totals: [
        {
          currency: "USD",
          positions: 2,
          premiumReceived: "200",
          premiumCoverage: { known: 2, total: 2 },
          // 100×100×1 + 90×100×2
          cashSecuredNotional: "28000",
          notionalCoverage: { known: 2, total: 2 },
          costBasis: null,
          costBasisCoverage: { known: 0, total: 0 },
        },
      ],
    });
    expect(board.groups[1]?.totals).toEqual([
      {
        currency: "USD",
        positions: 2,
        premiumReceived: "60",
        premiumCoverage: { known: 1, total: 1 },
        costBasis: "30",
        costBasisCoverage: { known: 1, total: 1 },
        // The short call and the long put carry no cash-secured notional.
        cashSecuredNotional: null,
        notionalCoverage: { known: 0, total: 0 },
      },
    ]);
    expect(board.groups[2]).toMatchObject({
      weekStart: null,
      weekEnd: null,
      positions: 1,
    });
    expect(board.rows.map((r) => r.expiryWeek)).toEqual([
      "2026-10-19",
      "2026-10-19",
      "2026-10-26",
      "2026-10-26",
      "none",
    ]);
  });

  it("propagates unknown basis as null with a coverage count, never zero", () => {
    const put = optionContract();
    const s = boardSnapshot([
      { id: "known", instrument: put, opened: "-1", netCash: "100" },
      { id: "unknown", instrument: put, opened: "-1", netCash: "90" },
      {
        id: "other",
        instrument: optionContract({ strike: "95" }),
        opened: "-1",
        netCash: "70",
      },
      {
        id: "nostrike",
        instrument: optionContract({ strike: null, key: "OPT:odd" }),
        opened: "-1",
        netCash: "10",
      },
    ]);
    // "unknown" holds a remainder its opening allocations cannot explain.
    s.projection.allocations = s.projection.allocations.map((a) =>
      a.strategyId === "unknown" ? { ...a, role: "close" as const } : a,
    );
    const board = buildPositionBoard(s, { asOf: AS_OF });
    const row = board.rows.find((r) => r.instrument.key === put.key);
    expect(row).toMatchObject({
      netQuantity: "-2",
      openingCash: null,
      premiumReceived: null,
      basisCoverage: { known: 1, total: 2 },
      breakeven: null,
      breakevenStatus: "unavailable",
      // Notional needs only the contract terms, so it is still known.
      cashSecuredNotional: "20000",
    });
    expect(row?.strategies.map((x) => x.openingCash)).toEqual(["100", null]);
    const odd = board.rows.find((r) => r.instrument.key === "OPT:odd");
    expect(odd).toMatchObject({
      premiumReceived: "10",
      breakeven: null,
      breakevenStatus: "unavailable",
      cashSecuredNotional: null,
      shortPut: true,
    });
    expect(only(only(board.groups).totals)).toMatchObject({
      positions: 3,
      premiumReceived: "80",
      premiumCoverage: { known: 2, total: 3 },
      cashSecuredNotional: "29500",
      notionalCoverage: { known: 2, total: 3 },
    });
  });

  it("withholds a per-contract breakeven for legs of a multi-leg strategy", () => {
    const short = optionContract({ strike: "100" });
    const long = optionContract({ strike: "95" });
    const s = boardSnapshot([
      { id: "spread", instrument: short, opened: "-1", netCash: "200" },
    ]);
    s.ledger.executions.push(
      execution({
        key: "open-long",
        instrument: long,
        quantity: "1",
        netCash: "-120",
        action: "open",
      }),
    );
    s.projection.allocations.push({
      strategyId: "spread",
      executionKey: "open-long",
      quantity: "1",
      netCash: "-120",
      brokerPnl: null,
      pnlEstimated: false,
      role: "open",
    });
    s.projection.strategies[0]?.positions.push({
      instrumentKey: long.key,
      quantity: "1",
    });
    const rows = buildPositionBoard(s, { asOf: AS_OF }).rows;
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.breakevenStatus)).toEqual([
      "multi_leg",
      "multi_leg",
    ]);
    expect(rows.map((r) => r.breakeven)).toEqual([null, null]);
    expect(rows.map((r) => r.openingCash).sort()).toEqual(["-120", "200"]);
  });

  it("keeps the same contract in two accounts as two rows and nets strategies within one", () => {
    const put = optionContract();
    const s = boardSnapshot([
      { id: "a1", instrument: put, opened: "-1", netCash: "100", account: "A" },
      { id: "a2", instrument: put, opened: "-2", netCash: "260", account: "A" },
      { id: "b1", instrument: put, opened: "-1", netCash: "90", account: "B" },
    ]);
    const board = buildPositionBoard(s, { asOf: AS_OF });
    expect(
      board.rows.map((r) => [r.account, r.netQuantity, r.premiumReceived]),
    ).toEqual([
      ["A", "-3", "360"],
      ["B", "-1", "90"],
    ]);
    expect(board.rows[0]?.strategies.map((x) => x.id)).toEqual(["a1", "a2"]);
    // (100 + 260) / (3 × 100) = 1.20 per unit.
    expect(board.rows[0]?.breakeven).toBe("98.8");
    expect(new Set(board.rows.map((r) => r.key)).size).toBe(2);
    const filtered = buildPositionBoard(s, { asOf: AS_OF, account: "B" });
    expect(filtered.rows.map((r) => r.account)).toEqual(["B"]);
    expect(filtered.filters).toEqual({ account: "B" });
  });

  it("separates currencies in group totals and applies symbol filters", () => {
    const board = buildPositionBoard(
      boardSnapshot([
        {
          id: "usd",
          instrument: optionContract(),
          opened: "-1",
          netCash: "100",
        },
        {
          id: "hkd",
          instrument: optionContract({
            symbol: "700",
            underlying: "700",
            strike: "400",
          }),
          opened: "-1",
          netCash: "900",
          currency: "HKD",
        },
      ]),
      { asOf: AS_OF },
    );
    expect(only(board.groups).totals.map((t) => t.currency)).toEqual([
      "HKD",
      "USD",
    ]);
    const s = boardSnapshot([
      { id: "x", instrument: optionContract(), opened: "-1", netCash: "100" },
      {
        id: "y",
        instrument: {
          ...stockContract,
          key: "STK:ABC",
          symbol: "ABC",
          underlying: "ABC",
        },
        opened: "5",
        netCash: "-50",
      },
    ]);
    expect(
      buildPositionBoard(s, { asOf: AS_OF, symbol: "ABC" }).rows.map(
        (r) => r.instrument.symbol,
      ),
    ).toEqual(["ABC"]);
    expect(
      buildPositionBoard(s, { asOf: AS_OF, underlying: "value:XYZ" }).rows,
    ).toHaveLength(1);
  });

  it("returns an empty board without an active build", () => {
    const s = boardSnapshot([]);
    const board = buildPositionBoard(
      { ...s, buildId: null, projection: null, ledger: null },
      { asOf: AS_OF },
    );
    expect(board).toMatchObject({
      buildId: null,
      rows: [],
      groups: [],
      expiredCount: 0,
      unresolvedCount: 0,
    });
  });
});
