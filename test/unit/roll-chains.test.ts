import { describe, expect, it } from "vitest";
import { summarizeRollChains } from "../../src/server/analytics/roll-chain-summary.js";
import {
  buildRollChains,
  chainForStrategy,
  chainsForLifecycle,
} from "../../src/server/analytics/roll-chains.js";
import type {
  Allocation,
  Execution,
  Projection,
  Strategy,
} from "../../src/shared/domain.js";
import type { Lifecycle } from "../../src/shared/lifecycles.js";
import { RollChainSummarySchema } from "../../src/shared/rolls.js";
import {
  execution,
  type FixtureSnapshot,
  snapshot,
  strategy,
} from "../fixtures/analytics.js";

let row = 0;
function put(
  key: string,
  expiry: string,
  strike: string,
  patch: Partial<Execution> = {},
): Execution {
  row += 1;
  return execution({
    key,
    instrument: {
      key: `OPT:XYZ:${expiry}:${strike}:P`,
      assetClass: "OPT",
      symbol: `XYZ ${expiry} ${strike} P`,
      underlying: "XYZ",
      conid: null,
      expiry,
      strike,
      putCall: "P",
      multiplier: "100",
    },
    sources: [{ importId: "imp", rowNumber: row }],
    ...patch,
  });
}
function alloc(
  strategyId: string,
  e: Execution,
  role: "open" | "close",
): Allocation {
  return {
    strategyId,
    executionKey: e.key,
    quantity: e.quantity,
    netCash: e.netCash,
    brokerPnl: null,
    pnlEstimated: false,
    role,
  };
}
function roll(from: string, to: string, ...executions: Execution[]) {
  return {
    from,
    to,
    type: "roll",
    sources: executions.flatMap((e) => e.sources),
  };
}
function build(
  strategies: Strategy[],
  executions: Execution[],
  allocations: Allocation[],
  links: Projection["links"],
): FixtureSnapshot {
  const s = snapshot();
  s.projection.strategies = strategies;
  s.projection.allocations = allocations;
  s.projection.links = links;
  s.ledger.executions = executions;
  return s;
}

/**
 * A (100P Oct) opened for +150, rolled to B (95P Nov) for -200 +300 = +100,
 * rolled to C (90P Dec) for -120 +80 = -40.
 */
function threeStep(closed = false): FixtureSnapshot {
  const order = (id: string) => ({ brokerIds: { IBOrderID: id } });
  const aOpen = put("a-open", "2026-10-16", "100", {
    date: "2026-09-01",
    netCash: "150",
    action: "open",
  });
  const aClose = put("a-close", "2026-10-16", "100", {
    date: "2026-09-10",
    netCash: "-200",
    ...order("O1"),
  });
  const bOpen = put("b-open", "2026-11-20", "95", {
    date: "2026-09-10",
    netCash: "300",
    action: "open",
    ...order("O1"),
  });
  const bClose = put("b-close", "2026-11-20", "95", {
    date: "2026-10-20",
    netCash: "-120",
    ...order("O2"),
  });
  const cOpen = put("c-open", "2026-12-18", "90", {
    date: "2026-10-20",
    netCash: "80",
    action: "open",
    ...order("O2"),
  });
  const cClose = put("c-close", "2026-12-18", "90", {
    date: "2026-11-30",
    netCash: "-30",
  });
  const done = { status: "closed" as const };
  return build(
    [
      strategy({
        id: "C",
        openingDate: "2026-10-20",
        ...(closed
          ? { ...done, closeDate: "2026-11-30", brokerPnl: "50" }
          : {
              status: "open",
              closeDate: null,
              brokerPnl: null,
              reconstructedPnl: null,
              positions: [
                { instrumentKey: cOpen.instrument.key, quantity: "-1" },
              ],
            }),
      }),
      strategy({ id: "B", openingDate: "2026-09-10", brokerPnl: "180" }),
      strategy({ id: "A", openingDate: "2026-09-01", brokerPnl: "-50" }),
    ],
    [aOpen, aClose, bOpen, bClose, cOpen, ...(closed ? [cClose] : [])],
    [
      alloc("A", aOpen, "open"),
      alloc("A", aClose, "close"),
      alloc("B", bOpen, "open"),
      alloc("B", bClose, "close"),
      alloc("C", cOpen, "open"),
      ...(closed ? [alloc("C", cClose, "close")] : []),
    ],
    // Deliberately out of order: the later hop is listed first.
    [roll("B", "C", bClose, cOpen), roll("A", "B", aClose, bOpen)],
  );
}

describe("roll chains", () => {
  it("orders a chain from its first strategy regardless of link order", () => {
    const [chain, ...rest] = buildRollChains(threeStep());
    expect(rest).toEqual([]);
    expect(chain?.id).toBe("A");
    expect(chain?.steps.map((s) => s.strategyId)).toEqual(["A", "B", "C"]);
    expect(chain?.hops.map((h) => [h.from, h.to])).toEqual([
      ["A", "B"],
      ["B", "C"],
    ]);
    expect(chain?.steps.map((s) => s.contractLabel)).toEqual([
      "XYZ 2026-10-16 100 P",
      "XYZ 2026-11-20 95 P",
      "XYZ 2026-12-18 90 P",
    ]);
    expect(chain?.cycleBroken).toBe(false);
  });

  it("prices each hop and the chain from the fills the link names", () => {
    const chain = buildRollChains(threeStep())[0];
    expect(chain?.hops[0]).toMatchObject({
      date: "2026-09-10",
      kind: "same-order",
      closeCash: "-200",
      openCash: "300",
      netCash: "100",
      runningNet: "100",
      runningPremium: "250",
      daysExtended: 35,
      strikeMoved: "-5",
    });
    expect(chain?.hops[1]).toMatchObject({
      date: "2026-10-20",
      closeCash: "-120",
      openCash: "80",
      netCash: "-40",
      runningNet: "60",
      runningPremium: "210",
      daysExtended: 28,
      strikeMoved: "-5",
    });
    expect(chain).toMatchObject({
      rolls: 2,
      rollsPriced: 2,
      netCredit: "60",
      originalCredit: "150",
      totalPremium: "210",
      currency: "USD",
      accounts: ["SIM"],
      underlyings: ["XYZ"],
    });
  });

  it("reports the open leg and no realized result while a chain is open", () => {
    const chain = buildRollChains(threeStep())[0];
    expect(chain?.status).toBe("open");
    expect(chain?.realized).toBeNull();
    expect(chain?.openLegs).toEqual([
      { strategyId: "C", contractLabel: "XYZ 2026-12-18 90 P" },
    ]);
  });

  it("sums the realized result once every strategy is closed", () => {
    const chain = buildRollChains(threeStep(true))[0];
    expect(chain?.status).toBe("closed");
    expect(chain?.openLegs).toEqual([]);
    // -50 + 180 + 50; reconstructed is "0" on every fixture strategy.
    expect(chain?.realized).toEqual({
      broker: "180",
      brokerMissing: 0,
      reconstructed: "0",
      reconstructedMissing: 0,
    });
  });

  it("keeps a missing strategy result unavailable instead of summing a partial", () => {
    const s = threeStep(true);
    s.projection.strategies = s.projection.strategies.map((x) =>
      x.id === "B" ? { ...x, brokerPnl: null } : x,
    );
    expect(buildRollChains(s)[0]?.realized).toEqual({
      broker: null,
      brokerMissing: 1,
      reconstructed: "0",
      reconstructedMissing: 0,
    });
  });

  it("counts a shared close once when one close rolls into two opens", () => {
    const aOpen = put("a-open", "2026-10-16", "100", {
      netCash: "250",
      action: "open",
      date: "2026-09-01",
    });
    const aClose = put("a-close", "2026-10-16", "100", {
      netCash: "-200",
      date: "2026-09-10",
      quantity: "2",
    });
    const bOpen = put("b-open", "2026-11-20", "95", {
      netCash: "120",
      action: "open",
      date: "2026-09-10",
    });
    const cOpen = put("c-open", "2026-11-20", "90", {
      netCash: "130",
      action: "open",
      date: "2026-09-11",
    });
    const s = build(
      [
        strategy({ id: "C", status: "open", openingDate: "2026-09-11" }),
        strategy({ id: "B", status: "open", openingDate: "2026-09-10" }),
        strategy({ id: "A", openingDate: "2026-09-01" }),
      ],
      [aOpen, aClose, bOpen, cOpen],
      [
        alloc("A", aOpen, "open"),
        alloc("A", aClose, "close"),
        alloc("B", bOpen, "open"),
        alloc("C", cOpen, "open"),
      ],
      [roll("A", "C", aClose, cOpen), roll("A", "B", aClose, bOpen)],
    );
    const [chain, ...rest] = buildRollChains(s);
    expect(rest).toEqual([]);
    expect(chain?.steps.map((x) => x.strategyId)).toEqual(["A", "B", "C"]);
    expect(chain?.hops.map((h) => [h.to, h.kind, h.netCash])).toEqual([
      ["B", "legged", "-80"],
      ["C", "legged", "-70"],
    ]);
    // -200 + 120 + 130, not (-80) + (-70).
    expect(chain?.hops.map((h) => h.runningNet)).toEqual(["-80", "50"]);
    expect(chain?.netCredit).toBe("50");
    expect(chain?.totalPremium).toBe("300");
    expect(chain?.openLegs.map((x) => x.strategyId)).toEqual(["B", "C"]);
    expect(chain?.rolls).toBe(2);
  });

  it("terminates on a link loop and flags the ignored link", () => {
    const s = threeStep();
    s.projection.links = [
      ...s.projection.links,
      { from: "C", to: "A", type: "roll", sources: [] },
    ];
    const [chain, ...rest] = buildRollChains(s);
    expect(rest).toEqual([]);
    expect(chain?.cycleBroken).toBe(true);
    expect(chain?.steps.map((x) => x.strategyId)).toEqual(["A", "B", "C"]);
    expect(chain?.hops).toHaveLength(2);
    expect(chain?.netCredit).toBe("60");
  });

  it("handles a two-strategy loop and a self-link", () => {
    const s = build(
      [strategy({ id: "A" }), strategy({ id: "B" })],
      [],
      [],
      [
        { from: "A", to: "B", type: "roll", sources: [] },
        { from: "B", to: "A", type: "roll", sources: [] },
        { from: "A", to: "A", type: "roll", sources: [] },
      ],
    );
    const chains = buildRollChains(s);
    expect(chains).toHaveLength(1);
    expect(chains[0]?.steps).toHaveLength(2);
    expect(chains[0]?.hops).toHaveLength(1);
    expect(chains[0]?.cycleBroken).toBe(true);
  });

  it("leaves amounts unavailable when the link names no known fill", () => {
    const s = build(
      [strategy({ id: "A" }), strategy({ id: "B", status: "open" })],
      [],
      [],
      [
        {
          from: "A",
          to: "B",
          type: "roll",
          sources: [{ importId: "gone", rowNumber: 1 }],
        },
      ],
    );
    const chain = buildRollChains(s)[0];
    expect(chain?.hops[0]).toMatchObject({
      date: null,
      kind: "unknown",
      closeCash: null,
      openCash: null,
      netCash: null,
      runningNet: null,
      daysExtended: null,
      strikeMoved: null,
    });
    expect(chain).toMatchObject({
      rolls: 1,
      rollsPriced: 0,
      netCredit: null,
      originalCredit: null,
      totalPremium: null,
    });
    expect(chain?.steps.map((x) => x.contractLabel)).toEqual([null, null]);
  });

  it("ignores other link types and links to unknown strategies", () => {
    const s = threeStep();
    s.projection.links = [
      { from: "A", to: "B", type: "assignment", sources: [] },
      { from: "A", to: "ghost", type: "roll", sources: [] },
    ];
    expect(buildRollChains(s)).toEqual([]);
    expect(buildRollChains(snapshot({ projection: null }))).toEqual([]);
  });

  it("finds the chain of a strategy and the chains inside a lifecycle", () => {
    const s = threeStep();
    s.projection.strategies = [
      ...s.projection.strategies,
      strategy({ id: "solo" }),
    ];
    const chains = buildRollChains(s);
    expect(chainForStrategy(chains, "B")?.id).toBe("A");
    expect(chainForStrategy(chains, "solo")).toBeNull();
    const cycle = (id: string, componentIds: string[]) =>
      ({ ...strategy({ id }), componentIds }) as unknown as Lifecycle;
    s.projection.lifecycles = {
      version: 1,
      lifecycles: [cycle("L1", ["C", "solo"]), cycle("L2", ["solo"])],
      members: [],
      campaigns: [],
      suggestions: [],
      issues: [],
      valuations: [],
    };
    expect(chainsForLifecycle(s, chains, "L1")?.map((c) => c.id)).toEqual([
      "A",
    ]);
    expect(chainsForLifecycle(s, chains, "L2")).toEqual([]);
    expect(chainsForLifecycle(s, chains, "missing")).toBeNull();
    const origin = s.projection.allocations.find((a) => a.strategyId === "C");
    if (!origin) throw Error("missing allocation");
    const merged = {
      ...s,
      rollOrigins: {
        projection: s.projection,
        owners: new Map([["C", "solo"]]),
      },
    };
    const cycles = s.projection.lifecycles;
    cycles.members = ["L1", "L2"].map((lifecycleId) => ({
      lifecycleId,
      allocation: {
        strategyId: "solo",
        executionKey:
          lifecycleId === "L1" ? origin.executionKey : "independent",
        role: origin.role,
      },
      quantity: "1",
      netCash: "0",
      brokerPnl: null,
      estimated: false,
      sources: [],
    }));
    const combined = buildRollChains(merged);
    expect(chainsForLifecycle(merged, combined, "L1")).toHaveLength(1);
    expect(chainsForLifecycle(merged, combined, "L2")).toEqual([]);
  });
});

describe("roll chain summary", () => {
  function withUnrolled(): FixtureSnapshot {
    const s = threeStep(true);
    const loser = put("u-open", "2026-10-16", "50", { netCash: "-20" });
    const eur = put("e-open", "2026-10-16", "50", {
      currency: "EUR",
      account: "OTHER",
    });
    const stock = execution({ key: "stk" });
    s.ledger.executions.push(loser, eur, stock);
    s.projection.strategies.push(
      strategy({ id: "U", brokerPnl: "-20" }),
      strategy({ id: "U-open", status: "open", brokerPnl: null }),
      strategy({ id: "E", currency: "EUR", brokerPnl: "5" }),
      strategy({ id: "STK", brokerPnl: "999" }),
    );
    s.projection.allocations.push(
      alloc("U", loser, "open"),
      alloc("E", eur, "open"),
      alloc("STK", stock, "close"),
    );
    return s;
  }

  it("compares closed chains with unrolled option trades", () => {
    const summary = summarizeRollChains(withUnrolled(), { basis: "broker" });
    expect(() => RollChainSummarySchema.parse(summary)).not.toThrow();
    expect(summary).toMatchObject({
      currency: "EUR",
      currencies: ["EUR", "USD"],
      accounts: ["OTHER", "SIM"],
      chains: 0,
      averageRolls: null,
      netCredit: null,
    });
    const usd = summarizeRollChains(withUnrolled(), {
      basis: "broker",
      currency: "USD",
    });
    expect(usd).toMatchObject({
      buildId: "build",
      stale: false,
      chains: 1,
      closedChains: 1,
      openChains: 0,
      totalRolls: 2,
      rollsPriced: 2,
      longestChain: 2,
      averageRolls: "2",
      netCredit: "60",
    });
    expect(usd.rolled).toEqual({
      closed: 1,
      eligible: 1,
      missing: 0,
      wins: 1,
      losses: 0,
      breakeven: 0,
      pnl: "180",
      winRatePct: "100",
      averagePnl: "180",
    });
    // Only U: the stock trade and the open trade are not comparable.
    expect(usd.unrolled).toMatchObject({
      closed: 1,
      eligible: 1,
      losses: 1,
      pnl: "-20",
      winRatePct: "0",
    });
  });

  it("filters by account and rejects an unknown currency", () => {
    const s = withUnrolled();
    expect(
      summarizeRollChains(s, { basis: "broker", account: "SIM" }),
    ).toMatchObject({ currency: "USD", currencies: ["USD"], chains: 1 });
    expect(
      summarizeRollChains(s, { basis: "broker", account: "OTHER" }),
    ).toMatchObject({ currency: "EUR", chains: 0 });
    expect(() =>
      summarizeRollChains(s, { basis: "broker", currency: "JPY" }),
    ).toThrow(/Currency is not present/);
  });

  it("keeps open chains out of the outcome and reports empty data as unavailable", () => {
    const open = summarizeRollChains(threeStep(), { basis: "broker" });
    expect(open).toMatchObject({ chains: 1, openChains: 1, closedChains: 0 });
    expect(open.rolled).toMatchObject({
      closed: 0,
      pnl: null,
      winRatePct: null,
      averagePnl: null,
    });
    const empty = summarizeRollChains(snapshot({ projection: null }), {
      basis: "reconstructed",
    });
    expect(empty).toMatchObject({
      currency: null,
      chains: 0,
      averageRolls: null,
      netCredit: null,
    });
  });
});
