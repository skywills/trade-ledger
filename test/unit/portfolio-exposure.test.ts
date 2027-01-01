import { expect, it } from "vitest";
import { buildPositionBoard } from "../../src/server/analytics/position-board.js";
import { PositionBoardResponseSchema } from "../../src/shared/positions.js";
import {
  boardSnapshot,
  type Holding,
  optionContract,
  stockContract,
} from "../fixtures/position-board.js";

const asOf = "2026-10-20";
function report(holdings: Holding[], combine = false) {
  const s = boardSnapshot(holdings);
  const first = s.projection.strategies[0];
  if (combine && first) {
    first.positions = s.projection.strategies.flatMap((r) => r.positions);
    s.projection.strategies = [first];
    for (const a of s.projection.allocations) a.strategyId = first.id;
  }
  const data = PositionBoardResponseSchema.parse(
    buildPositionBoard(s, { asOf }),
  ).exposure?.[0];
  if (!data) throw Error("Missing portfolio");
  return data;
}
const short = {
  id: "short",
  instrument: optionContract(),
  opened: "-1",
  netCash: "180",
};
const hedge = {
  id: "hedge",
  instrument: optionContract({ strike: "95" }),
  opened: "1",
  netCash: "-45",
};
const call = {
  id: "call",
  instrument: optionContract({ strike: "105", putCall: "C" }),
  opened: "-1",
  netCash: "100",
};
const wing = {
  id: "wing",
  instrument: optionContract({ strike: "115", putCall: "C" }),
  opened: "1",
  netCash: "-30",
};
const shares = {
  id: "stock",
  instrument: stockContract,
  opened: "100",
  netCash: "-8000",
};

it("concentrates net contracts, preserves all weeks and separates currencies", () => {
  const s = boardSnapshot([
    short,
    { ...short, id: "more", opened: "-3", remaining: "-2", netCash: "360" },
    {
      ...short,
      id: "abc",
      instrument: optionContract({ underlying: "ABC", expiry: "2026-10-30" }),
    },
    { ...short, id: "euro", currency: "EUR" },
    shares,
  ]);
  const board = buildPositionBoard(s, {
    asOf,
    assetClass: "OPT",
    underlying: "value:XYZ",
  });
  expect(board.rows).toHaveLength(2);
  expect(board.exposure).toHaveLength(2);
  const usd = board.exposure?.find((r) => r.currency === "USD");
  expect(usd?.total).toMatchObject({
    obligation: "40000",
    contracts: "4",
    premium: "600",
  });
  expect(usd?.underlyings).toMatchObject([
    { key: "XYZ", sharePct: "75" },
    { key: "ABC", sharePct: "25" },
  ]);
  expect(usd?.weeks).toMatchObject([
    { key: "2026-10-19", sharePct: "75" },
    { key: "2026-10-26", sharePct: "25" },
  ]);
  expect(usd?.assignments).toContainEqual(
    expect.objectContaining({
      underlying: "XYZ",
      held: "100",
      added: "300",
      after: "400",
      entry: "98.6",
    }),
  );
});
it("does not reuse shares between accounts or expiries", () => {
  const r = report([
    shares,
    call,
    {
      ...call,
      id: "next",
      instrument: optionContract({
        putCall: "C",
        strike: "110",
        expiry: "2026-11-20",
      }),
    },
    { ...call, account: "OTHER", id: "elsewhere" },
  ]);
  expect(r.assignments).toContainEqual(
    expect.objectContaining({
      account: "SIM",
      calls: "200",
      covered: "100",
      shortfall: "100",
      coveragePct: "50",
      callStrikeValue: "21500",
    }),
  );
  expect(r.assignments).toContainEqual(
    expect.objectContaining({
      account: "OTHER",
      covered: "0",
      shortfall: "100",
    }),
  );
});
it("uses the wider condor wing and never counts protection as a separate long", () => {
  const r = report([short, hedge, call, wing], true);
  expect(r.total.obligation).toBe("10000");
  expect(r.spreadLoss).toBe("795");
  expect(r.longCost).toBeNull();
  expect(r.assignments[0]?.calls).toBe("0");
  expect(r.strategies).toMatchObject([{ kind: "iron_condor", loss: "795" }]);
  expect(report([short, hedge], true).spreadLoss).toBe("365");
  expect(report([call, wing], true).spreadLoss).toBe("930");
  expect(report([short, hedge]).longCost).toBe("45");
});
it("withholds estimates for mismatched or incomplete structures", () => {
  for (const bad of [
    { ...hedge, opened: "2" },
    { ...hedge, account: "OTHER" },
    {
      ...hedge,
      instrument: optionContract({ strike: "95", multiplier: "10" }),
    },
    {
      ...hedge,
      instrument: optionContract({ strike: "95", expiry: "2026-11-20" }),
    },
  ]) {
    expect(report([short, bad], true).spreadLoss).toBeNull();
  }
  const gap = report([
    { ...short, instrument: optionContract({ multiplier: null }) },
  ]);
  expect(gap.total.obligation).toBeNull();
  expect(gap.assignments[0]).toMatchObject({
    added: null,
    entry: null,
    after: null,
  });
  expect(gap.missingTerms).toBe(1);
});

it("withholds cash and concentration for shorts without a right", () => {
  const r = report([
    short,
    { ...short, id: "unknown", instrument: optionContract({ putCall: null }) },
  ]);
  expect(r.total.obligation).toBeNull();
  expect(r.underlyings[0]?.sharePct).toBeNull();
  expect(r.assignments[0]?.cash).toBeNull();
});
it("reserves protection only for the matched portion of a shared short call", () => {
  const s = boardSnapshot([call, wing, { ...call, id: "other" }, shares]);
  const first = s.projection.strategies[0],
    hedge = s.projection.strategies[1];
  if (!first || !hedge) throw Error("missing spread legs");
  first.positions.push(...hedge.positions);
  s.projection.strategies.splice(1, 1);
  for (const a of s.projection.allocations)
    if (a.strategyId === "wing") a.strategyId = "call";
  const r = buildPositionBoard(s, { asOf }).exposure?.[0];
  expect(r?.assignments[0]).toMatchObject({
    calls: "100",
    covered: "100",
    shortfall: "0",
  });
  expect(r?.coveredValue).toBe("10500");
  expect(r?.spreadLoss).toBe("930");
});

it("recognizes debit spreads and does not warn about the protected short call", () => {
  const long = { ...call, opened: "1", netCash: "-210" };
  const sold = { ...wing, opened: "-1", netCash: "65" };
  const r = report([long, sold], true);
  expect(r.strategies).toMatchObject([
    { kind: "bull_call_spread", loss: "145" },
  ]);
  expect(r.assignments[0]?.shortfall).toBe("0");
  expect(
    report(
      [
        { ...short, opened: "1", netCash: "-170" },
        { ...hedge, opened: "-1", netCash: "70" },
      ],
      true,
    ).spreadLoss,
  ).toBe("100");
  expect(
    report([long, { ...sold, opened: "-2" }], true).unpriced,
  ).toMatchObject([
    { reason: "Remaining legs do not form a supported structure" },
  ]);
});

it("uses the same option universe for assignment and portfolio totals", () => {
  const data = report([
    call,
    {
      ...short,
      instrument: optionContract({ assetClass: "FOP", strike: "75" }),
    },
  ]);
  expect(data.total.obligation).toBe("0");
  expect(data.assignments[0]).toMatchObject({
    cash: "0",
    added: "0",
    calls: "100",
  });
});
it("withholds call coverage if a short option has no right", () => {
  const data = report([
    shares,
    call,
    { ...short, instrument: optionContract({ putCall: null }) },
  ]);
  expect(data.coveredValue).toBeNull();
  expect(data.assignments[0]).toMatchObject({
    cash: null,
    added: null,
    calls: null,
    covered: null,
    coveragePct: null,
    shortfall: null,
    callStrikeValue: null,
  });
});
