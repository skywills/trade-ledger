import { describe, expect, it } from "vitest";
import {
  detectSpreadSuggestions,
  SPREAD_CANDIDATE,
  spreadSuggestionIssues,
  spreadSuggestionKey,
} from "../../src/server/strategies/spread-suggestions.js";
import type {
  Allocation,
  Decision,
  Execution,
  LedgerSnapshot,
  Projection,
  Strategy,
} from "../../src/shared/domain.js";

interface LegSpec {
  id: string;
  putCall: "P" | "C";
  strike: string;
  quantity: string;
  account?: string;
  currency?: string;
  underlying?: string;
  date?: string;
  time?: string;
  expiry?: string;
  netCash?: string;
  fills?: number;
}

interface Fixture {
  executions: Execution[];
  strategies: Strategy[];
  allocations: Allocation[];
}

function fillsOf(spec: LegSpec): Execution[] {
  const date = spec.date ?? "2026-03-02";
  const underlying = spec.underlying ?? "ACME";
  const expiry = spec.expiry ?? "2026-04-17";
  const count = spec.fills ?? 1;
  return Array.from({ length: count }, (_, index) => ({
    key: `exec-${spec.id}-${index}`,
    account: spec.account ?? "U1",
    instrument: {
      key: `${underlying}:${expiry}:${spec.strike}:${spec.putCall}`,
      assetClass: "OPT",
      symbol: `${underlying} ${expiry} ${spec.strike} ${spec.putCall}`,
      underlying,
      conid: null,
      expiry,
      strike: spec.strike,
      putCall: spec.putCall,
      multiplier: "100",
    },
    date,
    rawDateTime: `${date} ${spec.time ?? "10:00:00"}`,
    timezone: "UTC",
    quantity: spec.quantity,
    price: "1",
    currency: spec.currency ?? "USD",
    netCash: spec.netCash ?? "0",
    proceeds: null,
    commission: null,
    taxes: null,
    basis: null,
    brokerPnl: null,
    action: "open",
    event: "trade",
    brokerIds: {},
    codes: ["O"],
    sources: [{ importId: "import-1", rowNumber: sourceRow(spec.id, index) }],
  }));
}

function sourceRow(id: string, index: number): number {
  return [...id].reduce((sum, ch) => sum * 31 + ch.charCodeAt(0), 7) + index;
}

function strategyOf(spec: LegSpec, type?: string): Strategy {
  const direction = spec.quantity.startsWith("-") ? "short" : "long";
  return {
    id: spec.id,
    type: type ?? `${direction}_${spec.putCall === "P" ? "put" : "call"}`,
    currency: spec.currency ?? "USD",
    description: spec.id,
    openingDate: spec.date ?? "2026-03-02",
    closeDate: null,
    expiry: spec.expiry ?? "2026-04-17",
    expiryYear: 2026,
    status: "open",
    complete: true,
    openingAmount: null,
    cashflow: null,
    brokerPnl: null,
    reconstructedPnl: null,
    positions: [],
    reasons: [],
  };
}

function fixture(specs: LegSpec[]): Fixture {
  const executions = specs.flatMap(fillsOf);
  return {
    executions,
    strategies: specs.map((spec) => strategyOf(spec)),
    allocations: specs.flatMap((spec) =>
      fillsOf(spec).map((execution) => ({
        strategyId: spec.id,
        executionKey: execution.key,
        quantity: execution.quantity,
        netCash: execution.netCash,
        brokerPnl: null,
        pnlEstimated: false,
        role: "open" as const,
      })),
    ),
  };
}

function detect(specs: LegSpec[], dismissed: string[] = []) {
  return detectSpreadSuggestions({
    ...fixture(specs),
    dismissedKeys: new Set(dismissed),
  });
}

const shortPut: LegSpec = {
  id: "sp",
  putCall: "P",
  strike: "100",
  quantity: "-1",
  netCash: "250",
};
const longPut: LegSpec = {
  id: "lp",
  putCall: "P",
  strike: "95",
  quantity: "1",
  netCash: "-100.5",
};

describe("spread suggestion detector", () => {
  it("pairs a short and a long put opened the same day as a bull put spread", () => {
    const [suggestion, ...rest] = detect([shortPut, longPut]);
    expect(rest).toEqual([]);
    expect(suggestion).toMatchObject({
      shape: "bull_put_spread",
      strategyIds: ["lp", "sp"],
      executionKeys: ["exec-lp-0", "exec-sp-0"],
      account: "U1",
      currency: "USD",
      underlying: "ACME",
      openingDate: "2026-03-02",
      expiry: "2026-04-17",
      premium: "149.5",
    });
    expect(suggestion?.key).toBe(spreadSuggestionKey(["sp", "lp"]));
    expect(suggestion?.legs.map((leg) => leg.strategyId)).toEqual(["lp", "sp"]);
  });

  it("recognises straddles, strangles and iron condors", () => {
    const call = (id: string, strike: string, quantity: string): LegSpec => ({
      id,
      putCall: "C",
      strike,
      quantity,
    });
    expect(
      detect([shortPut, call("sc", "100", "-1")]).map((s) => s.shape),
    ).toEqual(["short_straddle"]);
    expect(
      detect([longPut, call("lc", "110", "1")]).map((s) => s.shape),
    ).toEqual(["long_strangle"]);
    const condor = detect([
      shortPut,
      longPut,
      call("sc", "110", "-1"),
      call("lc", "115", "1"),
    ]);
    expect(condor.map((s) => s.shape)).toEqual(["iron_condor"]);
    expect(condor[0]?.strategyIds).toEqual(["lc", "lp", "sc", "sp"]);
  });

  it("combines partial fills of one contract into one leg", () => {
    const suggestions = detect([
      { ...shortPut, quantity: "-1", fills: 2 },
      { ...longPut, quantity: "2" },
    ]);
    expect(suggestions.map((s) => s.shape)).toEqual(["bull_put_spread"]);
    expect(suggestions[0]?.executionKeys).toEqual([
      "exec-lp-0",
      "exec-sp-0",
      "exec-sp-1",
    ]);
  });

  it("never pairs legs across accounts, currencies, underlyings or days", () => {
    expect(detect([shortPut, { ...longPut, account: "U2" }])).toEqual([]);
    expect(detect([shortPut, { ...longPut, currency: "CAD" }])).toEqual([]);
    expect(detect([shortPut, { ...longPut, underlying: "OTHER" }])).toEqual([]);
    expect(detect([shortPut, { ...longPut, date: "2026-03-03" }])).toEqual([]);
  });

  it("keeps two accounts' spreads apart", () => {
    const suggestions = detect([
      shortPut,
      longPut,
      { ...shortPut, id: "sp2", account: "U2" },
      { ...longPut, id: "lp2", account: "U2" },
    ]);
    expect(suggestions.map((s) => [s.account, s.strategyIds])).toEqual([
      ["U1", ["lp", "sp"]],
      ["U2", ["lp2", "sp2"]],
    ]);
  });

  it("pairs calendar and diagonal legs only after same-expiry suggestions", () => {
    expect(
      detect([shortPut, { ...longPut, quantity: "2", time: "10:00:01" }]),
    ).toEqual([]);
    const later = { ...longPut, expiry: "2026-05-15" };
    expect(detect([shortPut, later])).toMatchObject([
      { shape: "long_put_diagonal", expiry: "2026-04-17 / 2026-05-15" },
    ]);
    expect(
      detect([{ ...later, strike: shortPut.strike }, shortPut]),
    ).toMatchObject([{ shape: "long_put_calendar" }]);
    expect(detect([shortPut, { ...later, putCall: "C" }])).toEqual([]);
    expect(
      detect([shortPut, { ...later, id: "later" }, longPut]),
    ).toMatchObject([{ shape: "bull_put_spread" }]);
  });

  it("gives a contested leg to the closest opening and never reuses a strategy", () => {
    const suggestions = detect([
      { ...shortPut, time: "10:00:00" },
      { ...longPut, id: "lp-late", strike: "97", time: "14:00:00" },
      { ...longPut, id: "lp-near", strike: "90", time: "10:00:05" },
    ]);
    expect(suggestions.map((s) => s.strategyIds)).toEqual([["lp-near", "sp"]]);
  });

  it("prefers the narrower spread when open times tie", () => {
    const suggestions = detect([
      shortPut,
      { ...longPut, id: "lp-wide", time: "10:00:01", strike: "80" },
      { ...longPut, id: "lp-tight", time: "10:00:01", strike: "95" },
    ]);
    expect(suggestions.map((s) => s.strategyIds)).toEqual([["lp-tight", "sp"]]);
  });

  it("orders equally timed, equally wide candidates by contract evidence across registries", () => {
    const choices = Array.from(
      { length: 10 },
      (_, i) =>
        detect([
          shortPut,
          { ...longPut, id: `a${i}`, strike: "95" },
          { ...longPut, id: `b${i}`, strike: "105" },
        ])[0]?.shape,
    );
    expect(new Set(choices).size).toBe(1);
  });

  it("offers the next best pairing once a suggestion is dismissed", () => {
    const specs = [
      shortPut,
      { ...longPut, id: "lp-wide", time: "10:00:01", strike: "80" },
      { ...longPut, id: "lp-tight", time: "10:00:01", strike: "95" },
    ];
    const dismissed = spreadSuggestionKey(["sp", "lp-tight"]);
    expect(detect(specs, [dismissed]).map((s) => s.strategyIds)).toEqual([
      ["lp-wide", "sp"],
    ]);
    expect(
      detect([shortPut, longPut], [spreadSuggestionKey(["lp", "sp"])]),
    ).toEqual([]);
  });

  it("is independent of input order", () => {
    const specs: LegSpec[] = [
      shortPut,
      longPut,
      {
        id: "sc",
        putCall: "C",
        strike: "110",
        quantity: "-1",
        time: "11:00:00",
      },
      {
        id: "lc",
        putCall: "C",
        strike: "115",
        quantity: "1",
        time: "11:00:00",
      },
      { ...shortPut, id: "x-sp", underlying: "ZED" },
      { ...longPut, id: "x-lp", underlying: "ZED" },
    ];
    const forward = fixture(specs);
    const backward = fixture([...specs].reverse());
    const run = (f: Fixture) =>
      detectSpreadSuggestions({ ...f, dismissedKeys: new Set() });
    expect(run(backward)).toEqual(run(forward));
    expect(
      run({
        executions: [...forward.executions].reverse(),
        strategies: [...forward.strategies].reverse(),
        allocations: [...forward.allocations].reverse(),
      }),
    ).toEqual(run(forward));
    expect(run(forward)).toHaveLength(3);
  });

  it("ignores strategies that are already multi-leg, non-option or unresolved", () => {
    const base = fixture([shortPut, longPut, { ...longPut, id: "lp2" }]);
    const strategies = base.strategies.map((strategy) =>
      strategy.id === "lp"
        ? { ...strategy, type: "bull_put_spread" }
        : strategy.id === "lp2"
          ? { ...strategy, status: "unresolved" as const }
          : strategy,
    );
    expect(
      detectSpreadSuggestions({
        ...base,
        strategies,
        dismissedKeys: new Set(),
      }),
    ).toEqual([]);
  });

  it("ignores a strategy whose openings span more than one contract", () => {
    const base = fixture([shortPut, longPut]);
    const extra = fillsOf({ ...longPut, id: "other", strike: "90" });
    expect(
      detectSpreadSuggestions({
        executions: [...base.executions, ...extra],
        strategies: base.strategies,
        allocations: [
          ...base.allocations,
          {
            strategyId: "lp",
            executionKey: "exec-other-0",
            quantity: "1",
            netCash: "0",
            brokerPnl: null,
            pnlEstimated: false,
            role: "open",
          },
        ],
        dismissedKeys: new Set(),
      }),
    ).toEqual([]);
  });
});

describe("spread suggestion issues", () => {
  const base = fixture([shortPut, longPut]);
  const ledger: LedgerSnapshot = {
    id: "ledger",
    inputHash: "hash",
    executions: base.executions,
    lots: [],
    issues: [],
    conflicts: 0,
  };
  const projection: Projection = {
    ledgerId: "ledger",
    watermark: 0,
    strategies: base.strategies,
    allocations: base.allocations,
    links: [],
    issues: [],
  };
  const rejection = (evidenceHash: string): Decision => ({
    id: "d1",
    sequence: 1,
    kind: "rejection",
    sources: [],
    strategyIds: [],
    payload: { evidenceHash },
    supersedesId: null,
  });

  it("emits one warning issue carrying the candidate metadata", () => {
    const issues = spreadSuggestionIssues(ledger, projection, []);
    expect(issues).toHaveLength(1);
    const [issue] = issues;
    expect(issue).toMatchObject({
      key: spreadSuggestionKey(["lp", "sp"]),
      code: SPREAD_CANDIDATE,
      severity: "warning",
      candidateMetadata: {
        shape: "bull_put_spread",
        strategyIds: ["lp", "sp"],
        executionKeys: ["exec-lp-0", "exec-sp-0"],
        premium: "149.5",
      },
    });
    expect(issue?.sources).toEqual([]);
    expect(JSON.parse(JSON.stringify(issue))).toEqual(issue);
  });

  it("drops a suggestion dismissed by a rejection decision", () => {
    const key = spreadSuggestionKey(["lp", "sp"]);
    expect(
      spreadSuggestionIssues(ledger, projection, [rejection(key)]),
    ).toEqual([]);
    expect(
      spreadSuggestionIssues(ledger, projection, [rejection("unrelated")]),
    ).toHaveLength(1);
  });
});
it("proposes the synchronized VIX reopening as one three-strike candidate", () => {
  const specs = ["14.5", "20", "23"].map((strike, i) => ({
    ...shortPut,
    id: strike,
    putCall: "C" as const,
    underlying: "VIX",
    strike,
    date: "2024-12-05",
    expiry: "2025-03-18",
    time: "10:47:55",
    quantity: i ? "1" : "-1",
  }));
  const prior = specs[1];
  if (!prior) throw Error("missing leg");
  expect(
    detect([...specs, { ...prior, id: "prior", time: "10:37:36" }]),
  ).toMatchObject([
    {
      shape: "split_strike_call_backspread",
      strategyIds: ["14.5", "20", "23"],
    },
  ]);
});
it("recognizes synchronized ratios, butterflies and four strikes", () => {
  const middle = { ...shortPut, quantity: "-2" };
  const high = { ...longPut, id: "high", strike: "105" };
  expect(detect([middle, longPut])[0]?.shape).toBe("put_ratio_spread");
  expect(detect([middle, longPut, high])[0]?.shape).toBe("put_butterfly");
  expect(detect([middle, longPut, { ...high, strike: "110" }])[0]?.shape).toBe(
    "broken_wing_put_butterfly",
  );
  expect(
    detect([
      shortPut,
      longPut,
      { ...shortPut, id: "inner", strike: "102" },
      high,
    ])[0]?.shape,
  ).toBe("put_condor");
});
it("requires a common clock across all three unzoned fills", () => {
  const f = fixture([
    { ...shortPut, id: "a", quantity: "-2" },
    { ...longPut, id: "b" },
    { ...longPut, id: "c", strike: "105" },
  ]);
  f.executions.forEach((e, i) => {
    e.timezone = null;
    e.sources = (i === 0 ? ["A", "B"] : i === 1 ? ["A"] : ["B"]).map(
      (importId) => ({ importId, rowNumber: i + 1 }),
    );
  });
  expect(
    detectSpreadSuggestions({ ...f, dismissedKeys: new Set() }).some(
      (s) => s.legs.length === 3,
    ),
  ).toBe(false);
});
