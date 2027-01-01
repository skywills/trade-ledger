import { validDay } from "../../shared/analytics.js";
import type { Execution } from "../../shared/domain.js";
import { compareExecutionTime } from "../../shared/execution-chronology.js";
import { groupBy } from "../../shared/group-by.js";
import {
  type SellerAnalytics,
  type SellerBucket,
  type SellerCohort,
  SellerExclusionReasons,
  type SellerSide,
} from "../../shared/options.js";
import { Money, sum } from "./performance.js";
import { type AnalyticsScope, inPeriod } from "./scope.js";

type Amount = InstanceType<typeof Money>;
type Reason = (typeof SellerExclusionReasons)[number];

/** One allocation of a fill to a reporting unit and its strategy component. */
interface Slice {
  unitId: string;
  componentId: string;
  role: "open" | "close";
  quantity: string;
  netCash: string;
  brokerPnl: string | null;
  execution: Execution;
}

interface Trade {
  closed: string;
  unitId: string;
  strategyId: string;
  label: string;
  right: "P" | "C";
  contracts: Amount;
  credit: Amount;
  closeCash: Amount;
  /** Strike × multiplier × contracts: collateral for puts, notional for calls. */
  base: Amount;
  days: number | null;
  dte: number | null;
  weekday: number | null;
  outcome: string;
  pnl: string | null;
  fees: Amount | null;
  gross: Amount | null;
}

const DAY_MS = 86_400_000;
const OUTCOMES = [
  { key: "bought_back", label: "Bought back", always: true },
  { key: "expired", label: "Expired", always: true },
  { key: "assigned", label: "Assigned", always: true },
  { key: "cash_settled", label: "Cash settled", always: true },
  { key: "mixed", label: "Closed more than one way", always: false },
  { key: "other", label: "Other", always: false },
];
const EVENT_OUTCOME: Partial<Record<Execution["event"], string>> = {
  trade: "bought_back",
  expiry: "expired",
  assignment: "assigned",
  cash_settlement: "cash_settled",
};
const DTE_BANDS = [
  { key: "0", label: "0", end: 0 },
  { key: "1-7", label: "1–7", end: 7 },
  { key: "8-21", label: "8–21", end: 21 },
  { key: "22-45", label: "22–45", end: 45 },
  { key: "46+", label: "46+", end: Infinity },
];
// Indexed by Date#getUTCDay; listed Monday first for display.
const WEEKDAYS = [
  { key: "mon", label: "Monday", day: 1, always: true },
  { key: "tue", label: "Tuesday", day: 2, always: true },
  { key: "wed", label: "Wednesday", day: 3, always: true },
  { key: "thu", label: "Thursday", day: 4, always: true },
  { key: "fri", label: "Friday", day: 5, always: true },
  { key: "sat", label: "Saturday", day: 6, always: false },
  { key: "sun", label: "Sunday", day: 0, always: false },
];

const total = (values: readonly Amount[]) =>
  values.reduce((a, v) => a.plus(v), new Money(0));
const text = (value: Amount) => value.toDecimalPlaces(12).toFixed();
const percent = (part: Amount, whole: Amount): string | null =>
  whole.gt(0) ? text(part.times(100).div(whole)) : null;

function day(value: string | null): number | null {
  if (value === null) return null;
  const iso = /^\d{8}$/.test(value)
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`
    : value;
  return validDay(iso) ? Date.parse(iso) : null;
}

/** Every allocation in the snapshot, in the unit the report is using. */
function allSlices(scope: AnalyticsScope): Slice[] {
  const { ledger, projection } = scope.snapshot;
  if (!ledger || !projection) return [];
  const executions = new Map(ledger.executions.map((e) => [e.key, e]));
  const rows =
    scope.query.unit === "strategy"
      ? projection.allocations.map((a) => ({
          unitId: a.strategyId,
          componentId: a.strategyId,
          role: a.role,
          executionKey: a.executionKey,
          quantity: a.quantity,
          netCash: a.netCash,
          brokerPnl: a.brokerPnl,
        }))
      : (projection.lifecycles?.members ?? []).map((m) => ({
          unitId: m.lifecycleId,
          componentId: m.allocation.strategyId,
          role: m.allocation.role,
          executionKey: m.allocation.executionKey,
          quantity: m.quantity,
          netCash: m.netCash,
          brokerPnl: m.brokerPnl,
        }));
  return rows.flatMap(({ executionKey, ...slice }) => {
    const execution = executions.get(executionKey);
    return execution ? [{ ...slice, execution }] : [];
  });
}

/** The slice's share of a per-execution amount, by allocation quantity. */
function share(slice: Slice, amount: string | null): Amount | null {
  const whole = new Money(slice.execution.quantity).abs();
  if (amount === null || whole.isZero()) return null;
  return new Money(amount).times(new Money(slice.quantity).abs()).div(whole);
}

function known(values: readonly (Amount | null)[]): Amount | null {
  return values.every((v): v is Amount => v !== null) ? total(values) : null;
}

/** Commission and taxes keep the broker's sign (costs negative), so negate. */
function feeCost(slice: Slice): Amount | null {
  const commission = share(slice, slice.execution.commission);
  if (commission === null) return null;
  return commission.plus(share(slice, slice.execution.taxes) ?? 0).neg();
}

function tradePnl(scope: AnalyticsScope, slices: readonly Slice[]) {
  if (scope.query.basis !== "broker") return sum(slices.map((s) => s.netCash));
  const closes = slices.filter((s) => s.role === "close");
  return closes.every((s) => s.brokerPnl !== null)
    ? sum(closes.map((s) => s.brokerPnl))
    : null;
}

function exclusion(
  opens: readonly Slice[],
  closes: readonly Slice[],
  legs: number,
): Reason | null {
  const instrument = opens[0]?.execution.instrument;
  const positive = (value: string | null | undefined) =>
    value != null && new Money(value).gt(0);
  if (legs > 1) return "multi_leg";
  if (
    opens.some((s) => !new Money(s.quantity).lt(0)) ||
    closes.some((s) => !new Money(s.quantity).gt(0))
  )
    return "mixed_direction";
  if (!instrument?.putCall) return "missing_right";
  if (!positive(instrument.strike)) return "missing_strike";
  if (!positive(instrument.multiplier)) return "missing_multiplier";
  if (!total(opens.map((s) => new Money(s.netCash))).gt(0))
    return "no_opening_credit";
  return null;
}

function buildTrade(
  scope: AnalyticsScope,
  opens: readonly Slice[],
  closes: readonly Slice[],
  closed: number,
): Trade {
  const first = opens.reduce((a, b) =>
    b.execution.date < a.execution.date ? b : a,
  );
  const { instrument } = first.execution;
  const opened = day(first.execution.date);
  const expiry = day(instrument.expiry);
  const contracts = total(opens.map((s) => new Money(s.quantity))).abs();
  const events = new Set(closes.map((s) => s.execution.event));
  const [event] = events;
  const dte =
    opened !== null && expiry !== null && expiry >= opened
      ? Math.round((expiry - opened) / DAY_MS)
      : null;
  const gross = known(
    opens.map((s) => share(s, s.execution.proceeds)?.abs() ?? null),
  );
  return {
    unitId: first.unitId,
    strategyId: first.componentId,
    closed: new Date(closed).toISOString().slice(0, 10),
    label: [
      first.execution.account,
      instrument.symbol,
      first.execution.date,
    ].join(" · "),
    right: instrument.putCall === "C" ? "C" : "P",
    contracts,
    credit: total(opens.map((s) => new Money(s.netCash))),
    closeCash: total(closes.map((s) => new Money(s.netCash))),
    base: new Money(instrument.strike ?? 0)
      .times(instrument.multiplier ?? 0)
      .times(contracts),
    days:
      opened !== null && closed >= opened
        ? Math.round((closed - opened) / DAY_MS)
        : null,
    dte,
    weekday: opened === null ? null : new Date(opened).getUTCDay(),
    outcome:
      events.size > 1 ? "mixed" : ((event && EVENT_OUTCOME[event]) ?? "other"),
    pnl: tradePnl(scope, [...opens, ...closes]),
    fees: known([...opens, ...closes].map(feeCost)),
    gross: gross?.gt(0) ? gross : null,
  };
}

type CohortRow = SellerCohort["rows"][number];
const quantity = (rows: Slice[]) =>
  total(rows.map((s) => new Money(s.quantity)));
const flatByContract = (rows: Slice[]) =>
  [...groupBy(rows, (s) => s.execution.instrument.key).values()].every((leg) =>
    quantity(leg).isZero(),
  );
function cohort(rows: CohortRow[]): SellerCohort {
  const priced = rows.filter((r) => r.capital !== null && r.pnl !== null);
  const capital = sum(priced.map((r) => r.capital));
  const result = sum(priced.map((r) => r.pnl));
  return {
    trades: rows.length,
    eligible: rows.filter((r) => r.pnl !== null).length,
    priced: priced.length,
    credit: sum(rows.map((r) => r.credit)),
    pnl: sum(rows.map((r) => r.pnl)),
    capital,
    returnPct:
      capital && result ? percent(new Money(result), new Money(capital)) : null,
    rows: rows.sort(
      (a, b) =>
        b.closed.localeCompare(a.closed) ||
        a.strategyId.localeCompare(b.strategyId),
    ),
  };
}

const precedes = (left: Slice[], right: Slice[]) =>
  left.every((a) =>
    right.every((b) => compareExecutionTime(a.execution, b.execution) === -1),
  );

/** Buying protection and buying back shorts both increase the spare
 * quantity. At a tie, only net fills from the same order or joint expiry.
 * Independent orders must be safe even if the sells happened first. */
function protectedThroughout(rows: Slice[]) {
  const ordered = [...rows].sort(
    (a, b) => compareExecutionTime(a.execution, b.execution) ?? 0,
  );
  let spare = new Money(0);
  let start = 0;
  while (start < ordered.length) {
    const first = ordered[start];
    if (!first) return false;
    let end = start + 1;
    for (; end < ordered.length; end++) {
      const next = ordered[end];
      if (!next) return false;
      const a = first.execution,
        b = next.execution;
      if (a.event === "expiry" && b.event === "expiry" && a.date === b.date)
        continue;
      const order = compareExecutionTime(a, b);
      if (order === -1) break;
      if (order !== 0) return false;
    }
    const simultaneous = ordered.slice(start, end);
    const batches = groupBy(simultaneous, (s) => {
      const { brokerIds, event } = s.execution;
      if (event === "expiry") return "expiry";
      const id = brokerIds.BrokerageOrderID || brokerIds.IBOrderID;
      return id ? `${s.role}:${id}` : `unpaired:${s.execution.key}`;
    });
    const changes = [...batches.values()].map(quantity);
    if (spare.plus(total(changes.filter((n) => n.lt(0)))).lt(0)) return false;
    spare = spare.plus(total(changes));
    start = end;
  }
  return spare.isZero();
}

/** Calculate risk only when the long leg protects the short throughout.
 * The payoff width is not a bound for an uncovered interval. */
function vertical(scope: AnalyticsScope, rows: Slice[]): CohortRow | null {
  const legs = [...groupBy(rows, (s) => s.execution.instrument.key).values()];
  if (legs.length !== 2 || !flatByContract(rows)) return null;
  const opens = rows.filter((s) => s.role === "open"),
    closes = rows.filter((s) => s.role === "close");
  const shorts = opens.filter((s) => new Money(s.quantity).lt(0)),
    longs = opens.filter((s) => new Money(s.quantity).gt(0));
  const short = shorts[0],
    long = longs[0];
  if (!short || !long || !quantity(shorts).eq(quantity(longs).neg()))
    return null;
  const a = short.execution.instrument,
    b = long.execution.instrument;
  if (
    !a.underlying ||
    a.underlying !== b.underlying ||
    !a.putCall ||
    a.putCall !== b.putCall ||
    !a.expiry ||
    a.expiry !== b.expiry ||
    !a.multiplier ||
    !b.multiplier ||
    !new Money(a.multiplier).eq(b.multiplier) ||
    !new Money(a.multiplier).gt(0) ||
    !a.strike ||
    !b.strike ||
    !new Money(a.strike).gt(0) ||
    !new Money(b.strike).gt(0)
  )
    return null;
  const expiry = day(a.expiry);
  if (
    expiry === null ||
    a.key === b.key ||
    rows.some((s) => {
      const negative =
        (s.execution.instrument.key === a.key) === (s.role === "open");
      const date = day(s.execution.date);
      return (
        s.execution.account !== short.execution.account ||
        s.execution.instrument.assetClass !== "OPT" ||
        date === null ||
        date > expiry ||
        new Money(s.quantity).isZero() ||
        negative !== new Money(s.quantity).lt(0)
      );
    })
  )
    return null;
  const width = new Money(a.strike)
    .minus(b.strike)
    .times(a.putCall === "P" ? 1 : -1);
  const credit = new Money(sum(opens.map((s) => s.netCash)) ?? 0);
  const risk = width.times(a.multiplier).times(quantity(longs)).minus(credit);
  const closed = closes
    .map((s) => s.execution.date)
    .sort()
    .at(-1);
  if (
    !closed ||
    !inPeriod(closed, scope.query) ||
    !credit.gt(0) ||
    !width.gt(0)
  )
    return null;
  const protectedPosition =
    precedes(opens, closes) &&
    protectedThroughout(rows) &&
    rows.every((s) =>
      ["trade", "expiry", "cash_settlement"].includes(s.execution.event),
    );
  return {
    unitId: short.unitId,
    strategyId: short.componentId,
    account: short.execution.account,
    underlying: a.underlying,
    closed,
    kind: a.putCall === "P" ? "Bull put" : "Bear call",
    credit: credit.toFixed(),
    capital: protectedPosition && risk.gt(0) ? risk.toFixed() : null,
    pnl: tradePnl(scope, rows),
  };
}

/** Conservative historical share cost for a linked call. Require an intact
 * long stock lot and exclude simultaneous claims on those same shares. */
function coveredCall(
  scope: AnalyticsScope,
  rows: Slice[],
  siblings: Slice[],
): CohortRow | null {
  const opens = rows.filter((s) => s.role === "open");
  const first = opens[0];
  if (!first) return null;
  const { instrument, account } = first.execution;
  if (
    instrument.assetClass !== "OPT" ||
    instrument.putCall !== "C" ||
    !instrument.underlying ||
    !instrument.multiplier ||
    !new Money(instrument.multiplier).gt(0) ||
    rows.some(
      (s) =>
        !validDay(s.execution.date) ||
        s.execution.account !== account ||
        s.execution.currency !== first.execution.currency ||
        (s.role === "open"
          ? !new Money(s.quantity).lt(0)
          : !new Money(s.quantity).gt(0)),
    ) ||
    !new Money(sum(opens.map((s) => s.netCash)) ?? 0).gt(0) ||
    !flatByContract(rows)
  )
    return null;
  const closed = rows
    .map((s) => s.execution.date)
    .sort()
    .at(-1);
  const start = opens.map((s) => s.execution.date).sort()[0];
  if (!closed || !start || !inPeriod(closed, scope.query)) return null;
  const stock = siblings.filter(
    (s) =>
      s.execution.instrument.assetClass === "STK" &&
      s.execution.instrument.symbol === instrument.underlying &&
      s.execution.account === account &&
      s.execution.currency === first.execution.currency &&
      s.execution.date <= closed,
  );
  if (
    !stock.length ||
    stock.some(
      (s) =>
        s.role !== "open" ||
        !new Money(s.quantity).gt(0) ||
        !validDay(s.execution.date) ||
        s.execution.date >= start ||
        !new Money(s.netCash).lt(0),
    )
  )
    return null;
  const needed = quantity(opens).abs().times(instrument.multiplier);
  const held = quantity(stock);
  if (held.lt(needed)) return null;
  for (const [id, leg] of groupBy(siblings, (s) => s.componentId)) {
    if (
      id === first.componentId ||
      !leg.some(
        (s) =>
          s.execution.instrument.putCall === "C" &&
          s.role === "open" &&
          new Money(s.quantity).lt(0),
      )
    )
      continue;
    if (!precedes(rows, leg) && !(flatByContract(leg) && precedes(leg, rows)))
      return null;
  }
  return {
    unitId: first.unitId,
    strategyId: first.componentId,
    account,
    underlying: instrument.underlying,
    closed,
    kind: "Covered call",
    credit: sum(opens.map((s) => s.netCash)) ?? "0",
    pnl: tradePnl(scope, rows),
    capital: text(
      new Money(sum(stock.map((s) => s.netCash)) ?? 0)
        .neg()
        .times(needed)
        .div(held),
    ),
  };
}

function collect(scope: AnalyticsScope) {
  const all = allSlices(scope);
  const legs = new Map<string, Set<string>>();
  for (const s of all) {
    const keys = legs.get(s.componentId) ?? new Set<string>();
    keys.add(s.execution.instrument.key);
    legs.set(s.componentId, keys);
  }
  const selected = new Set(scope.selected.map((s) => s.id));
  const { currency, account } = scope.query;
  const inScope = all.filter(
    (s) =>
      selected.has(s.unitId) &&
      s.execution.currency === currency &&
      (!account || s.execution.account === account),
  );
  const verticalRows: CohortRow[] = [],
    calls: CohortRow[] = [];
  const components = groupBy(all, (s) => s.componentId);
  for (const rows of components.values()) {
    const first = rows[0];
    if (
      !first ||
      legs.get(first.componentId)?.size !== 2 ||
      !rows.every(
        (s) =>
          selected.has(s.unitId) &&
          s.execution.currency === currency &&
          (!account || s.execution.account === account),
      )
    )
      continue;
    const spread = vertical(scope, rows);
    if (spread) verticalRows.push(spread);
  }
  const linked =
    scope.query.unit === "lifecycle"
      ? all
      : allSlices({ ...scope, query: { ...scope.query, unit: "lifecycle" } });
  // A strategy can span multiple lifecycles. Count only contracts whose
  // lifecycle demonstrates coverage, and require the full trade to match.
  const coveredContracts = new Map<string, Amount>();
  const byCycle = groupBy(linked, (s) => s.unitId);
  for (const rows of groupBy(linked, (s) =>
    JSON.stringify([s.unitId, s.componentId]),
  ).values()) {
    const first = rows[0];
    if (
      !first ||
      !selected.has(
        scope.query.unit === "lifecycle" ? first.unitId : first.componentId,
      ) ||
      first.execution.currency !== currency ||
      (account && first.execution.account !== account) ||
      legs.get(first.componentId)?.size !== 1
    )
      continue;
    const call = coveredCall(scope, rows, byCycle.get(first.unitId) ?? []);
    if (call) {
      calls.push(call);
      const unit =
        scope.query.unit === "lifecycle" ? first.unitId : first.componentId;
      const key = JSON.stringify([unit, first.componentId]);
      const contracts = quantity(rows.filter((s) => s.role === "open")).abs();
      coveredContracts.set(key, contracts.plus(coveredContracts.get(key) ?? 0));
    }
  }
  const trades: Trade[] = [];
  const excluded = new Map<Reason, number>();
  const groups = groupBy(inScope, (s) =>
    JSON.stringify([s.unitId, s.componentId]),
  );
  for (const slices of groups.values()) {
    const opens = slices.filter((s) => s.role === "open");
    const closes = slices.filter((s) => s.role === "close");
    const sold = opens.some(
      (s) =>
        s.execution.instrument.assetClass === "OPT" &&
        new Money(s.quantity).lt(0),
    );
    const flat = flatByContract(slices);
    if (!sold || !closes.length || !flat) continue;
    const closeDate = closes.reduce(
      (latest, s) => (s.execution.date > latest ? s.execution.date : latest),
      "",
    );
    const closed = day(closeDate);
    if (closed === null || !inPeriod(closeDate, scope.query)) continue;
    const componentId = slices[0]?.componentId ?? "";
    const reason = exclusion(opens, closes, legs.get(componentId)?.size ?? 0);
    if (reason) excluded.set(reason, (excluded.get(reason) ?? 0) + 1);
    else trades.push(buildTrade(scope, opens, closes, closed));
  }
  return {
    inScope,
    components,
    trades,
    excluded,
    verticals: cohort(verticalRows),
    coveredCalls: cohort(calls),
    coveredContracts,
  };
}

function capture(trades: readonly Trade[]) {
  const collected = total(trades.map((t) => t.credit));
  const kept = collected.plus(total(trades.map((t) => t.closeCash)));
  return { collected, kept, pct: percent(kept, collected) };
}

function bucket(
  key: string,
  label: string,
  trades: readonly Trade[],
): SellerBucket {
  const values = trades.flatMap((t) => (t.pnl === null ? [] : [t.pnl]));
  const wins = values.filter((v) => new Money(v).gt(0)).length;
  return {
    key,
    label,
    members: trades.map(({ unitId, strategyId, label }) => ({
      unitId,
      strategyId,
      label,
    })),
    trades: trades.length,
    eligible: values.length,
    wins,
    winRatePct: percent(new Money(wins), new Money(values.length)),
    pnl: sum(values),
    capturePct: trades.length ? capture(trades).pct : null,
  };
}

function side(trades: readonly Trade[]): SellerSide {
  const premium = (rows: readonly Trade[]) => total(rows.map((t) => t.credit));
  const base = (rows: readonly Trade[]) => total(rows.map((t) => t.base));
  const held = trades.filter((t) => t.days !== null && t.days > 0);
  const sameDay = trades.filter((t) => t.days === 0);
  // Capital-days weighting: a large or long trade counts for more.
  const capitalDays = total(held.map((t) => t.base.times(t.days ?? 0)));
  return {
    trades: trades.length,
    premium: trades.length ? text(premium(trades)) : null,
    base: trades.length ? text(base(trades)) : null,
    returnPct: percent(premium(trades), base(trades)),
    annualisedPct: percent(premium(held).times(365), capitalDays),
    annualisedTrades: held.length,
    sameDay: {
      trades: sameDay.length,
      returnPct: percent(premium(sameDay), base(sameDay)),
    },
  };
}

function feeDrag(trades: readonly Trade[]): SellerAnalytics["feeDrag"] {
  const priced = trades.filter((t) => t.fees !== null && t.gross !== null);
  const fees = total(priced.map((t) => t.fees ?? new Money(0)));
  const gross = total(priced.map((t) => t.gross ?? new Money(0)));
  return {
    pct: percent(fees, gross),
    fees: priced.length ? text(fees) : null,
    grossPremium: priced.length ? text(gross) : null,
    trades: priced.length,
    missing: trades.length - priced.length,
  };
}

function rows<T extends { key: string; label: string; always?: boolean }>(
  bands: readonly T[],
  trades: readonly Trade[],
  match: (trade: Trade, band: T) => boolean,
): SellerBucket[] {
  return bands
    .map((band) => ({
      band,
      row: bucket(
        band.key,
        band.label,
        trades.filter((t) => match(t, band)),
      ),
    }))
    .filter(({ band, row }) => band.always !== false || row.trades > 0)
    .map(({ row }) => row);
}

/**
 * Closed single-leg short puts and calls in the selected scope. A trade is one
 * strategy component (within a lifecycle, in lifecycle mode) holding a single
 * option contract that was sold to open and is now flat; it is dated by its
 * last closing fill. Credit verticals and eligible covered calls have separate
 * measures and denominators.
 */
export function sellerAnalytics(scope: AnalyticsScope): SellerAnalytics {
  const { trades, excluded, verticals, coveredCalls } = collect(scope);
  const kept = capture(trades);
  const unknownDte = trades.filter((t) => t.dte === null);
  const included = trades.length;
  return {
    buildId: scope.snapshot.buildId,
    verticals,
    coveredCalls,
    total: bucket("all", "All", trades),
    puts: side(trades.filter((t) => t.right === "P")),
    calls: side(trades.filter((t) => t.right === "C")),
    capture: {
      pct: kept.pct,
      collected: included ? text(kept.collected) : null,
      kept: included ? text(kept.kept) : null,
    },
    feeDrag: feeDrag(trades),
    outcomes: rows(OUTCOMES, trades, (t, band) => t.outcome === band.key),
    dte: [
      ...DTE_BANDS.map((band, i) =>
        bucket(
          band.key,
          band.label,
          trades.filter(
            (t) =>
              t.dte !== null &&
              DTE_BANDS.findIndex((b) => (t.dte ?? 0) <= b.end) === i,
          ),
        ),
      ),
      ...(unknownDte.length ? [bucket("unknown", "Unknown", unknownDte)] : []),
    ],
    weekdays: rows(WEEKDAYS, trades, (t, band) => t.weekday === band.day),
    coverage: {
      candidates: included + [...excluded.values()].reduce((a, n) => a + n, 0),
      included,
      exclusions: SellerExclusionReasons.flatMap((reason) => {
        const count = excluded.get(reason) ?? 0;
        return count ? [{ reason, count }] : [];
      }),
    },
  };
}

/** Reuse the seller eligibility rules. Covered calls are a subset of singles.
 * Vertical cash includes the protection leg, even on the broker P&L basis. */
export function premiumComponents(scope: AnalyticsScope) {
  const { trades, coveredContracts, verticals, inScope, components } =
    collect(scope);
  const completed = trades.map((t) => ({
    date: t.closed,
    exit:
      t.outcome === "bought_back" && t.days !== null && t.dte !== null
        ? t.days < t.dte
          ? "Bought back before expiry"
          : t.days === t.dte
            ? "Bought back on expiry day"
            : "Other"
        : (OUTCOMES.find((o) => o.key === t.outcome)?.label ?? "Other"),
    kind:
      t.right === "P"
        ? "Short put"
        : coveredContracts
              .get(JSON.stringify([t.unitId, t.strategyId]))
              ?.eq(t.contracts)
          ? "Covered call"
          : "Other short call",
    credit: t.credit.toFixed(),
    kept: t.credit.plus(t.closeCash).toFixed(),
    pnl: t.pnl,
  }));
  for (const row of verticals.rows) {
    const slices = components.get(row.strategyId) ?? [];
    completed.push({
      date: row.closed,
      exit: "Credit verticals",
      kind: row.kind,
      credit: row.credit,
      kept: sum(slices.map((s) => s.netCash)) ?? "0",
      pnl: row.pnl,
    });
  }
  return { completed, inScope };
}
