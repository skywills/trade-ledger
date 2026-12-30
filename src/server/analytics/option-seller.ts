import { validDay } from "../../shared/analytics.js";
import type { Execution } from "../../shared/domain.js";
import { groupBy } from "../../shared/group-by.js";
import {
  type SellerAnalytics,
  type SellerBucket,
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
  right: "P" | "C";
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
    right: instrument.putCall === "C" ? "C" : "P",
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
    const flat = total(slices.map((s) => new Money(s.quantity))).isZero();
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
  return { trades, excluded };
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
 * last closing fill. Spreads and other multi-contract strategies are counted
 * as exclusions rather than guessed at.
 */
export function sellerAnalytics(scope: AnalyticsScope): SellerAnalytics {
  const { trades, excluded } = collect(scope);
  const kept = capture(trades);
  const unknownDte = trades.filter((t) => t.dte === null);
  const included = trades.length;
  return {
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
