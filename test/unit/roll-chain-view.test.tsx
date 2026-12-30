import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  RollChain,
  RollChainSummary as Summary,
} from "../../src/shared/rolls.js";
import {
  LifecycleRollChains,
  RollChain as RollChainPanel,
  RollChainSummary,
  RollChainSummaryView,
  RollChainView,
} from "../../src/web/journal/RollChain.js";
import {
  lifecycleRollChainPath,
  rollChainSummaryPath,
  strategyRollChainPath,
} from "../../src/web/journal/roll-api.js";

const contract = (expiry: string, strike: string) => ({
  instrumentKey: `OPT:XYZ:${expiry}:${strike}`,
  underlying: "XYZ",
  expiry,
  strike,
  putCall: "P" as const,
});
function chain(patch: Partial<RollChain> = {}): RollChain {
  const step = (strategyId: string, contractLabel: string | null) => ({
    strategyId,
    description: `XYZ short put ${strategyId}`,
    type: "short_put",
    status: "closed" as const,
    openingDate: "2026-09-01",
    closeDate: "2026-09-10",
    contractLabel,
  });
  return {
    id: "A",
    currency: "USD",
    accounts: ["SIM"],
    underlyings: ["XYZ"],
    status: "open",
    steps: [
      step("A", "XYZ 2026-10-16 100 P"),
      step("B", "XYZ 2026-11-20 95 P"),
      { ...step("C/1", "XYZ 2026-12-18 90 P"), status: "open" },
    ],
    hops: [
      {
        from: "A",
        to: "B",
        date: "2026-09-10",
        kind: "same-order",
        fromContracts: [contract("2026-10-16", "100")],
        toContracts: [contract("2026-11-20", "95")],
        closeCash: "-200",
        openCash: "300",
        netCash: "100",
        runningNet: "100",
        runningPremium: "250",
        daysExtended: 35,
        strikeMoved: "-5",
      },
      {
        from: "B",
        to: "C/1",
        date: "2026-10-20",
        kind: "legged",
        fromContracts: [contract("2026-11-20", "95")],
        toContracts: [contract("2026-12-18", "90")],
        closeCash: "-120",
        openCash: "80",
        netCash: "-40",
        runningNet: "60",
        runningPremium: "210",
        daysExtended: 28,
        strikeMoved: "-5",
      },
    ],
    rolls: 2,
    rollsPriced: 2,
    netCredit: "60",
    originalCredit: "150",
    totalPremium: "210",
    realized: null,
    openLegs: [{ strategyId: "C/1", contractLabel: "XYZ 2026-12-18 90 P" }],
    cycleBroken: false,
    ...patch,
  };
}
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("roll chain timeline", () => {
  it("renders nothing when the strategy is in no chain", () => {
    expect(renderToStaticMarkup(<RollChainView chain={null} />)).toBe("");
  });

  it("shows one step per strategy with its roll net and running total", () => {
    const html = renderToStaticMarkup(
      <RollChainView chain={chain()} currentStrategyId="B" />,
    );
    expect(html.match(/<li class="roll-step/g)).toHaveLength(3);
    const plain = text(html);
    expect(plain).toContain("XYZ 2026-10-16 100 P");
    expect(plain).toContain("Opened for +150.00 credit");
    expect(plain).toContain("Rolled 2026-09-10");
    expect(plain).toContain("+100.00 credit");
    expect(plain).toContain("-40.00 debit");
    expect(plain).toContain("Running total +250.00");
    expect(plain).toContain("Running total +210.00");
    expect(plain).toContain("35 days later");
    expect(plain).toContain("strike -5");
    expect(plain).toContain("2 rolls");
    expect(plain).toContain("USD");
  });

  it("links every other strategy and marks the current one", () => {
    const html = renderToStaticMarkup(
      <RollChainView chain={chain()} currentStrategyId="B" />,
    );
    expect(html).toContain('href="/strategies/A"');
    expect(html).toContain('href="/strategies/C%2F1"');
    expect(html).not.toContain('href="/strategies/B"');
    expect(html).toContain('aria-current="step"');
  });

  it("summarises an open chain with its open leg and no result", () => {
    const plain = text(renderToStaticMarkup(<RollChainView chain={chain()} />));
    expect(plain).toContain("Net from rolls +60.00");
    expect(plain).toContain("Original credit +150.00");
    expect(plain).toContain("Total premium +210.00");
    expect(plain).toContain("Still open XYZ 2026-12-18 90 P");
    expect(plain).not.toContain("Realized result");
  });

  it("shows the realized result of a closed chain on the chosen basis", () => {
    const closed = chain({
      status: "closed",
      openLegs: [],
      realized: {
        broker: "180",
        brokerMissing: 0,
        reconstructed: null,
        reconstructedMissing: 2,
      },
    });
    expect(
      text(renderToStaticMarkup(<RollChainView chain={closed} />)),
    ).toContain("Realized result +180.00");
    const other = text(
      renderToStaticMarkup(
        <RollChainView chain={closed} basis="reconstructed" />,
      ),
    );
    expect(other).toContain("Realized result Unavailable");
    expect(other).toContain("2 of 3 trades have no result");
  });

  it("says Unavailable with coverage instead of showing zero", () => {
    const base = chain();
    const first = base.hops[0];
    if (!first) throw new Error("fixture");
    const plain = text(
      renderToStaticMarkup(
        <RollChainView
          chain={chain({
            hops: [
              {
                ...first,
                closeCash: null,
                netCash: null,
                runningNet: null,
                runningPremium: null,
                daysExtended: null,
                strikeMoved: null,
              },
            ],
            steps: base.steps.slice(0, 2),
            rolls: 1,
            rollsPriced: 0,
            netCredit: null,
            originalCredit: null,
            totalPremium: null,
            cycleBroken: true,
          })}
        />,
      ),
    );
    expect(plain).toContain("Opening credit unavailable");
    expect(plain).toContain("Roll net unavailable");
    expect(plain).toContain("Net from rolls Unavailable");
    expect(plain).toContain("0 of 1 roll priced");
    expect(plain).toContain("Total premium Unavailable");
    expect(plain).toContain("loop");
    expect(plain).not.toMatch(/(^|[^\d.,])0\.00/);
  });
});

describe("roll chain summary", () => {
  const outcome = {
    closed: 4,
    eligible: 3,
    missing: 1,
    wins: 2,
    losses: 1,
    breakeven: 0,
    pnl: "420.5",
    winRatePct: "66.666666666667",
    averagePnl: "140.166666666667",
  };
  const summary: Summary = {
    buildId: "b",
    stale: false,
    generatedAt: "2026-10-16T00:00:00.000Z",
    basis: "broker",
    currency: "USD",
    accounts: ["SIM"],
    currencies: ["USD"],
    chains: 5,
    openChains: 1,
    closedChains: 4,
    unresolvedChains: 0,
    totalRolls: 9,
    rollsPriced: 8,
    longestChain: 3,
    averageRolls: "1.8",
    netCredit: "1234.5",
    rolled: outcome,
    unrolled: {
      ...outcome,
      closed: 0,
      eligible: 0,
      missing: 0,
      wins: 0,
      losses: 0,
      pnl: null,
      winRatePct: null,
      averagePnl: null,
    },
  };

  it("compares rolled and unrolled trades", () => {
    const plain = text(
      renderToStaticMarkup(<RollChainSummaryView summary={summary} />),
    );
    expect(plain).toContain("Roll chains 5");
    expect(plain).toContain("Average rolls per chain 1.8");
    expect(plain).toContain("Net credit from rolling +1,234.50");
    expect(plain).toContain("8 of 9 rolls priced");
    expect(plain).toContain("Rolled 4 3 66.67% 420.50 140.17");
    expect(plain).toContain(
      "Not rolled 0 0 Unavailable Unavailable Unavailable",
    );
  });

  it("explains an empty snapshot instead of printing zeros", () => {
    const plain = text(
      renderToStaticMarkup(
        <RollChainSummaryView
          summary={{
            ...summary,
            currency: null,
            chains: 0,
            totalRolls: 0,
            rollsPriced: 0,
            averageRolls: null,
            netCredit: null,
          }}
        />,
      ),
    );
    expect(plain).toContain("No rolled trades");
    expect(plain).not.toMatch(/(^|[^\d.,])0\.00/);
  });
});

describe("roll chain fetching wrappers", () => {
  it("render nothing until their data arrives", () => {
    expect(renderToStaticMarkup(<RollChainPanel strategyId="A" />)).toBe("");
    expect(renderToStaticMarkup(<LifecycleRollChains lifecycleId="L" />)).toBe(
      "",
    );
    expect(renderToStaticMarkup(<RollChainSummary query={{}} />)).toBe("");
  });
});

describe("roll chain request paths", () => {
  it("encodes ids and omits empty filters", () => {
    expect(strategyRollChainPath("a/b")).toBe(
      "/api/strategies/a%2Fb/roll-chain",
    );
    expect(strategyRollChainPath("a", "build 1")).toBe(
      "/api/strategies/a/roll-chain?expectedBuildId=build+1",
    );
    expect(lifecycleRollChainPath("L 1")).toBe(
      "/api/lifecycles/L%201/roll-chain",
    );
    expect(rollChainSummaryPath({})).toBe("/api/analytics/roll-chains");
    expect(
      rollChainSummaryPath({ account: "U1", currency: "", basis: "broker" }),
    ).toBe("/api/analytics/roll-chains?account=U1&basis=broker");
  });
});
