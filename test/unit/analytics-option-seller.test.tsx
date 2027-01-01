import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { premiumComponents } from "../../src/server/analytics/option-seller.js";
import { optionAnalytics } from "../../src/server/analytics/options.js";
import { parseAnalyticsQuery } from "../../src/server/analytics/query.js";
import { resolveScope } from "../../src/server/analytics/scope.js";
import { accountLifecycles } from "../../src/server/lifecycles/accounting.js";
import { projectLifecycles } from "../../src/server/lifecycles/project.js";
import type { Execution, Instrument } from "../../src/shared/domain.js";
import { OptionsSchema, type SellerBucket } from "../../src/shared/options.js";
import { OptionsPanel } from "../../src/web/dashboard/OptionsPanel.js";
import { snapshot } from "../fixtures/analytics.js";
import {
  assigned,
  call,
  execution,
  fixture,
  protection,
  put,
  stock,
} from "../fixtures/lifecycles.js";

type Fixture = ReturnType<typeof fixture>;

/** A fill with explicit gross proceeds and commission (IBKR signs: fees negative). */
function fill(
  key: string,
  instrument: Instrument,
  quantity: string,
  proceeds: string,
  commission: string,
  day: number,
  action: "open" | "close",
  event: Execution["event"] = "trade",
): Execution {
  const netCash = String(Number(proceeds) + Number(commission));
  return {
    ...execution(key, instrument, quantity, netCash, day, action, event),
    proceeds,
    commission,
  };
}

function seller(f: Fixture, query: Record<string, string> = {}) {
  const scope = resolveScope(
    snapshot(f),
    parseAnalyticsQuery({
      currency: "USD",
      unit: "strategy",
      basis: "reconstructed",
      ...query,
    }),
  );
  const data = OptionsSchema.parse(optionAnalytics(scope));
  if (!data.seller) throw new Error("Missing seller block");
  return { data, seller: data.seller, scope };
}

const row = (rows: SellerBucket[], key: string) =>
  rows.find((r) => r.key === key);

const weekly: Instrument = { ...put, key: "weekly", expiry: "2026-10-09" };
const zeroDte: Instrument = { ...put, key: "zero", expiry: "2026-10-06" };
const noStrike: Instrument = { ...put, key: "no-strike", strike: null };

/**
 * Puts: strike 100 × multiplier 100 = 10,000 collateral per contract.
 * Call: strike 105 × multiplier 100 = 10,500 notional per contract.
 * 2026-10-01 is a Thursday.
 *
 * | trade    | opened | closed | contracts | credit | close cash | fees | gross |
 * | partial  | Thu 01 | 05, 09 | 2         | 398    | -152       | 4    | 400   |
 * | expired  | Fri 02 | 16     | 1         | 99     | 0          | 1    | 100   |
 * | assigned | Mon 05 | 09     | 1         | 199    | 0          | 1    | 200   |
 * | sameday  | Tue 06 | 06     | 1         | 49     | -21        | 2    | 50    |
 * | call     | Wed 07 | 14     | 1         | 149    | -200       | 2    | 150   |
 */
function book(): Fixture {
  return fixture([
    ["partial", fill("a1", put, "-2", "400", "-2", 1, "open")],
    ["partial", fill("a2", put, "1", "-50", "-1", 5, "close")],
    ["partial", fill("a3", put, "1", "-100", "-1", 9, "close")],
    ["expired", fill("b1", put, "-1", "100", "-1", 2, "open")],
    ["expired", fill("b2", put, "1", "0", "0", 16, "close", "expiry")],
    ["assigned", fill("c1", weekly, "-1", "200", "-1", 5, "open")],
    ["assigned", fill("c2", weekly, "1", "0", "0", 9, "close", "assignment")],
    ["sameday", fill("d1", zeroDte, "-1", "50", "-1", 6, "open")],
    ["sameday", fill("d2", zeroDte, "1", "-20", "-1", 6, "close")],
    ["call", fill("e1", call, "-1", "150", "-1", 7, "open")],
    ["call", fill("e2", call, "1", "-199", "-1", 14, "close")],
    // Excluded: no strike, so collateral cannot be derived.
    ["nostrike", fill("f1", noStrike, "-1", "100", "-1", 1, "open")],
    ["nostrike", fill("f2", noStrike, "1", "-10", "-1", 2, "close")],
    // Excluded: a put credit spread has two contracts in one strategy.
    ["spread", fill("g1", put, "-1", "300", "-1", 1, "open")],
    ["spread", fill("g2", protection, "1", "-100", "-1", 1, "open")],
    ["spread", fill("g3", put, "1", "-50", "-1", 8, "close")],
    ["spread", fill("g4", protection, "-1", "10", "-1", 8, "close")],
    // Ignored: still open, a long put, and another currency.
    ["open", fill("h1", put, "-1", "100", "-1", 3, "open")],
    ["long", fill("i1", put, "1", "-80", "-1", 1, "open")],
    ["long", fill("i2", put, "-1", "90", "-1", 2, "close")],
  ]);
}

it("reports return on collateral for puts and premium on notional for calls", () => {
  const { seller: s } = seller(book());
  // 745 ÷ 50,000
  expect(s.puts).toMatchObject({
    trades: 4,
    premium: "745",
    base: "50000",
    returnPct: "1.49",
  });
  // 149 ÷ 10,500
  expect(s.calls).toMatchObject({
    trades: 1,
    premium: "149",
    base: "10500",
    returnPct: "1.419047619048",
  });
});

it("annualises by collateral-days and leaves same-day closes unannualised", () => {
  const { seller: s } = seller(book());
  // 696 × 365 ÷ (20,000×8 + 10,000×14 + 10,000×4 = 340,000)
  expect(s.puts.annualisedPct).toBe("74.717647058824");
  expect(s.puts.annualisedTrades).toBe(3);
  // 49 ÷ 10,000, not scaled.
  expect(s.puts.sameDay).toEqual({ trades: 1, returnPct: "0.49" });
  // 149 × 365 ÷ (10,500 × 7)
  expect(s.calls.annualisedPct).toBe("73.993197278912");
  expect(s.calls.sameDay).toEqual({ trades: 0, returnPct: null });
});

it("measures premium capture and fee drag over every included trade", () => {
  const { seller: s } = seller(book());
  // collected 894, bought back for 373, kept 521
  expect(s.capture).toEqual({
    collected: "894",
    kept: "521",
    pct: "58.2774049217",
  });
  // fees 4 + 1 + 1 + 2 + 2 over gross 400 + 100 + 200 + 50 + 150
  expect(s.feeDrag).toEqual({
    fees: "10",
    grossPremium: "900",
    pct: "1.111111111111",
    trades: 5,
    missing: 0,
  });
  expect(s.total).toMatchObject({
    trades: 5,
    eligible: 5,
    wins: 4,
    winRatePct: "80",
    pnl: "521",
  });
});

it("splits outcomes by the closing event, including partial closes", () => {
  const { seller: s } = seller(book());
  // partial 246, sameday 28, call -51; kept 223 of 596 collected
  expect(row(s.outcomes, "bought_back")).toMatchObject({
    trades: 3,
    wins: 2,
    winRatePct: "66.666666666667",
    pnl: "223",
    capturePct: "37.41610738255",
  });
  expect(row(s.outcomes, "expired")).toMatchObject({
    trades: 1,
    pnl: "99",
    capturePct: "100",
  });
  expect(row(s.outcomes, "assigned")).toMatchObject({
    trades: 1,
    pnl: "199",
    capturePct: "100",
  });
  expect(row(s.outcomes, "cash_settled")).toMatchObject({
    trades: 0,
    pnl: null,
    winRatePct: null,
    capturePct: null,
  });
  expect(row(s.outcomes, "mixed")).toBeUndefined();
});

it("buckets days to expiry and weekday from the opening trade date", () => {
  const { seller: s } = seller(book());
  expect(s.dte.map((r) => [r.label, r.trades])).toEqual([
    ["0", 1],
    ["1–7", 1],
    ["8–21", 2],
    ["22–45", 1],
    ["46+", 0],
  ]);
  // partial (15 days, 246) and expired (14 days, 99); kept 345 of 497
  expect(row(s.dte, "8-21")).toMatchObject({
    pnl: "345",
    capturePct: "69.416498993964",
  });
  expect(s.weekdays.map((r) => [r.label, r.trades])).toEqual([
    ["Monday", 1],
    ["Tuesday", 1],
    ["Wednesday", 1],
    ["Thursday", 1],
    ["Friday", 1],
  ]);
  expect(row(s.weekdays, "thu")).toMatchObject({ pnl: "246", wins: 1 });
});

it("counts exclusions by reason and never zero-fills them", () => {
  const { seller: s } = seller(book());
  expect(s.coverage).toEqual({
    candidates: 7,
    included: 5,
    exclusions: [
      { reason: "multi_leg", count: 1 },
      { reason: "missing_strike", count: 1 },
    ],
  });
  const noMultiplier = fixture([
    [
      "m",
      fill("m1", { ...put, multiplier: null }, "-1", "100", "-1", 1, "open"),
    ],
    [
      "m",
      fill("m2", { ...put, multiplier: null }, "1", "-10", "-1", 2, "close"),
    ],
    ["debit", fill("n1", put, "-1", "0", "-1", 1, "open")],
    ["debit", fill("n2", put, "1", "0", "0", 16, "close", "expiry")],
  ]);
  const empty = seller(noMultiplier).seller;
  expect(empty.coverage.exclusions).toEqual([
    { reason: "missing_multiplier", count: 1 },
    { reason: "no_opening_credit", count: 1 },
  ]);
  expect(empty.puts).toMatchObject({
    trades: 0,
    premium: null,
    returnPct: null,
    annualisedPct: null,
  });
  expect(empty.capture.pct).toBeNull();
  expect(empty.feeDrag.pct).toBeNull();
});

it("honours the period, account and basis filters", () => {
  // Only the expired put (16th) and the call (14th) close on or after the 10th.
  const late = seller(book(), { from: "2026-10-10" }).seller;
  expect(late.total).toMatchObject({ trades: 2, pnl: "48" });
  expect(late.coverage.candidates).toBe(2);
  expect(seller(book(), { account: "B" }).seller.total.trades).toBe(0);

  const f = book();
  for (const a of f.projection.allocations) {
    if (a.executionKey === "a2") a.brokerPnl = "150";
    if (a.executionKey === "a3") a.brokerPnl = "96";
    if (a.executionKey === "b2") a.brokerPnl = null;
  }
  const broker = seller(f, { basis: "broker" }).seller;
  // The expired put has no broker P&L: it is missing, not zero.
  expect(broker.total).toMatchObject({ trades: 5, eligible: 4 });
  expect(row(broker.outcomes, "expired")).toMatchObject({
    trades: 1,
    eligible: 0,
    pnl: null,
    winRatePct: null,
  });
  expect(row(broker.weekdays, "thu")).toMatchObject({ pnl: "246" });
});

it("pro-rates per-execution fees and premium by allocation quantity", () => {
  // One 2-contract sale (gross 200, commission 1) shared by two strategies.
  const sale = fill("s1", put, "-2", "200", "-1", 1, "open");
  const f = fixture([
    ["half", sale],
    ["half", fill("s2", put, "1", "-20", "-0.5", 8, "close")],
  ]);
  const [open] = f.projection.allocations;
  if (!open) throw new Error("Missing allocation");
  open.quantity = "-1";
  open.netCash = "99.5";
  f.projection.allocations.push({ ...open, strategyId: "other-half" });
  const { seller: s } = seller(f);
  expect(s.total.trades).toBe(1);
  // fees 0.5 (half the sale) + 0.5 (buyback) over gross 100
  expect(s.feeDrag).toMatchObject({ fees: "1", grossPremium: "100", pct: "1" });
  // 99.5 ÷ 10,000
  expect(s.puts.returnPct).toBe("0.995");
});

it("reports fee drag as unavailable when commission is missing", () => {
  const f = fixture([
    ["p", execution("o", put, "-1", "100", 1, "open")],
    ["p", execution("c", put, "1", "-40", 8, "close")],
  ]);
  const { seller: s } = seller(f);
  expect(s.capture.pct).toBe("60");
  expect(s.feeDrag).toEqual({
    pct: null,
    fees: null,
    grossPremium: null,
    trades: 0,
    missing: 1,
  });
});

it("flags a trade closed two ways as mixed and an unreadable expiry as unknown", () => {
  const odd: Instrument = { ...put, key: "odd", expiry: null };
  const f = fixture([
    ["p", fill("o", odd, "-2", "200", "-2", 1, "open")],
    ["p", fill("c1", odd, "1", "-40", "-1", 8, "close")],
    ["p", fill("c2", odd, "1", "0", "0", 16, "close", "expiry")],
  ]);
  const { seller: s } = seller(f);
  expect(row(s.outcomes, "mixed")).toMatchObject({ trades: 1, pnl: "157" });
  expect(row(s.dte, "unknown")).toMatchObject({ trades: 1 });
});

it("finds the assigned put and the later call inside one lifecycle", () => {
  const f = assigned(true);
  const calls = fixture([
    ["call", execution("write", call, "-1", "100", 3, "open")],
    ["call", execution("buyback", call, "1", "-10", 6, "close")],
  ]);
  f.ledger.executions.push(...calls.ledger.executions);
  f.projection.strategies.push(...calls.projection.strategies);
  f.projection.allocations.push(...calls.projection.allocations);
  f.projection.lifecycles = accountLifecycles(
    f.ledger,
    f.projection,
    projectLifecycles(
      f.ledger,
      f.projection,
      [],
      ({ openingExecutionKey }) => openingExecutionKey,
    ),
  );
  const { seller: s } = seller(f, { unit: "lifecycle" });
  expect(s.coveredCalls?.trades).toBe(0);
  f.projection.lifecycles = accountLifecycles(
    f.ledger,
    f.projection,
    projectLifecycles(
      f.ledger,
      f.projection,
      [
        {
          id: "confirmed",
          sequence: 1,
          kind: "lifecycle_attachment",
          supersedesId: null,
          sources: [],
          strategyIds: ["call"],
          payload: {
            opening: {
              strategyId: "call",
              executionKey: "write",
              role: "open",
            },
            targets: [{ lifecycleId: "p-open", quantity: "-1" }],
          },
        },
      ],
      ({ openingExecutionKey }) => openingExecutionKey,
    ),
  );
  for (const unit of ["strategy", "lifecycle"])
    expect(seller(f, { unit }).seller.coveredCalls).toMatchObject({
      trades: 1,
      capital: "10000",
      pnl: "90",
      returnPct: "0.9",
    });
  for (const unit of ["strategy", "lifecycle"]) {
    const { scope } = seller(f, { unit });
    expect(premiumComponents(scope).completed.map((r) => r.kind)).toContain(
      "Covered call",
    );
  }
  // Put: 200 ÷ 10,000, held one day. Call: 100 ÷ 10,500.
  expect(s.puts).toMatchObject({ trades: 1, returnPct: "2" });
  expect(s.puts.annualisedPct).toBe("730");
  expect(s.calls).toMatchObject({ trades: 1, premium: "100" });
  expect(row(s.outcomes, "assigned")).toMatchObject({ trades: 1, pnl: "200" });
  expect(row(s.outcomes, "bought_back")).toMatchObject({
    trades: 1,
    pnl: "90",
  });
});

it("renders the Selling options section with definitions and exclusions", () => {
  const { data } = seller(book());
  const html = renderToStaticMarkup(
    <OptionsPanel data={data} currency="USD" />,
  );
  expect(html).toContain("Selling options");
  expect(html).toContain("Return on collateral");
  expect(html).toContain("1.49%");
  expect(html).toContain("74.72%");
  expect(html).toContain("58.28%");
  expect(html).toContain("1.11%");
  expect(html).toContain("Premium ÷ notional");
  expect(html).toContain("1 same-day close");
  expect(html).toContain("Bought back");
  expect(html).toContain("more than one contract");
  expect(html).toContain("no strike");
  expect(html).toContain("5 of 7");
});

it("shows Unavailable, not zero, when nothing qualifies", () => {
  const { data } = seller(
    fixture([["long", fill("i1", put, "1", "-80", "-1", 1, "open")]]),
  );
  const html = renderToStaticMarkup(
    <OptionsPanel data={data} currency="USD" />,
  );
  expect(html).toContain("Selling options");
  expect(html).toContain("Unavailable");
  expect(html).toContain("No closed single-leg short options");
  expect(html).not.toContain("0.00%");
});

it("prices only protected credit verticals and keeps missing results out of pooled return", () => {
  const f = book();
  const spread = f.ledger.executions.filter((e) => e.key.startsWith("g"));
  for (const e of spread) e.brokerIds.IBOrderID = e.action;
  expect(seller(f).seller.verticals).toMatchObject({
    trades: 1,
    priced: 1,
    credit: "198",
    capital: "802",
    pnl: "156",
    returnPct: "19.451371571072",
  });
  const close = f.projection.allocations.find((a) => a.executionKey === "g3");
  if (close) close.brokerPnl = null;
  expect(seller(f, { basis: "broker" }).seller.verticals).toMatchObject({
    trades: 1,
    priced: 0,
    eligible: 0,
    pnl: null,
    returnPct: null,
  });
  expect(seller(book()).seller.verticals).toMatchObject({
    trades: 1,
    priced: 0,
    returnPct: null,
  });
  expect(seller(f, { from: "2026-10-09" }).seller.verticals?.trades).toBe(0);
});
it("does not treat offsetting quantities on different open contracts as closed", () => {
  const f = fixture([
    ["v", fill("a", put, "-2", "500", "-1", 1, "open")],
    ["v", fill("b", protection, "2", "-200", "-1", 1, "open")],
    ["v", fill("c", put, "1", "-50", "-1", 8, "close")],
    ["v", fill("d", protection, "-1", "10", "-1", 8, "close")],
  ]);
  expect(seller(f).seller.verticals?.trades).toBe(0);
});

it("tracks protection through successive matched fills and detects a gap", () => {
  const pair = (key: string, minute: string, action: "open" | "close") => {
    const open = action === "open";
    const rows = [
      execution(
        `${key}short`,
        put,
        open ? "-1" : "1",
        open ? "300" : "-50",
        open ? 1 : 8,
        action,
      ),
      execution(
        `${key}long`,
        protection,
        open ? "1" : "-1",
        open ? "-100" : "10",
        open ? 1 : 8,
        action,
      ),
    ];
    for (const e of rows) {
      e.rawDateTime = `${e.date}T10:${minute}:00Z`;
      e.brokerIds.IBOrderID = action;
    }
    return rows;
  };
  const rows = [
    ...pair("a", "00", "open"),
    ...pair("b", "01", "open"),
    ...pair("c", "00", "close"),
    ...pair("d", "01", "close"),
  ];
  const f = fixture(rows.map((e) => ["spread", e]));
  expect(seller(f).seller.verticals).toMatchObject({
    priced: 1,
    capital: "1600",
  });
  const late = rows.find((e) => e.key === "blong");
  if (!late) throw Error("missing protection");
  late.rawDateTime = `${late.date}T10:02:00Z`;
  expect(seller(f).seller.verticals?.priced).toBe(0);
});

it("distinguishes sequential calls from overlapping or ambiguous same-day calls", () => {
  const next = execution("next", call, "-1", "100", 5, "open");
  const f = fixture([
    ["stock", execution("buy", stock, "100", "-10000", 1, "open")],
    ["a", execution("start", call, "-1", "100", 3, "open")],
    ["a", execution("end", call, "1", "-20", 5, "close")],
    ["b", next],
    ["b", execution("finish", call, "1", "-15", 7, "close")],
  ]);
  f.projection.lifecycles = {
    version: 1,
    lifecycles: [],
    members: f.projection.allocations.map((a) => ({
      lifecycleId: "shares",
      allocation: a,
      quantity: a.quantity,
      netCash: a.netCash,
      brokerPnl: null,
      estimated: false,
      sources: [],
    })),
    suggestions: [],
    issues: [],
    campaigns: [],
    valuations: [],
  };
  for (const [hour, count] of [
    ["13", 2],
    ["12", 0],
    ["11", 0],
  ] as const) {
    next.rawDateTime = `${next.date}T${hour}:00:00Z`;
    expect(seller(f).seller.coveredCalls?.trades).toBe(count);
  }
});

it("keeps completed credit verticals when the risk denominator is nonpositive", () => {
  const f = fixture([
    ["v", fill("a", protection, "1", "-200", "0", 1, "open")],
    ["v", fill("b", put, "-1", "1250", "0", 2, "open")],
    ["v", fill("c", put, "1", "-50", "0", 7, "close")],
    ["v", fill("d", protection, "-1", "10", "0", 8, "close")],
  ]);
  const { seller: s, scope } = seller(f);
  expect(s.verticals).toMatchObject({
    trades: 1,
    priced: 0,
    credit: "1050",
    pnl: "1010",
    returnPct: null,
  });
  expect(premiumComponents(scope).completed).toMatchObject([
    { kind: "Bull put", kept: "1010" },
  ]);
});

it("requires coverage of every lifecycle slice for a strategy-level covered call", () => {
  const f = fixture([
    ["shares-a", execution("buy-a", stock, "100", "-10000", 1, "open")],
    ["shares-b", execution("buy-b", stock, "100", "-9900", 2, "open")],
    ["calls", execution("sell-a", call, "-1", "100", 3, "open")],
    ["calls", execution("sell-b", call, "-1", "120", 4, "open")],
    ["calls", execution("close-a", call, "1", "-10", 5, "close")],
    ["calls", execution("close-b", call, "1", "-20", 6, "close")],
  ]);
  const members = f.projection.allocations.map((a) => ({
    lifecycleId: a.executionKey.slice(-1),
    allocation: a,
    quantity: a.quantity,
    netCash: a.netCash,
    brokerPnl: null,
    estimated: false,
    sources: [],
  }));
  f.projection.lifecycles = {
    version: 1,
    lifecycles: [],
    members,
    suggestions: [],
    issues: [],
    campaigns: [],
    valuations: [],
  };
  const kinds = () =>
    premiumComponents(seller(f).scope).completed.map((r) => r.kind);
  expect(kinds()).toEqual(["Covered call"]);
  for (const m of members) {
    if (m.allocation.strategyId === "calls" && m.lifecycleId === "b")
      m.lifecycleId = "unlinked";
  }
  expect(kinds()).toEqual(["Other short call"]);
});
