import { validDay } from "../../shared/analytics.js";
import type { Instrument } from "../../shared/domain.js";
import {
  EXPIRING_SOON_DAYS,
  NO_EXPIRY_GROUP,
  type PositionBoardGroup,
  type PositionBoardQuery,
  type PositionBoardResponse,
  type PositionBoardRow,
  type PositionBoardTotals,
} from "../../shared/positions.js";
import { normalizeSymbol } from "../../shared/symbols.js";
import { portfolioExposure } from "./exposure.js";
import {
  type OpenPositionRow,
  type OpenPositionSelection,
  selectOpenPositions,
} from "./open-positions.js";
import { Money, sum } from "./performance.js";
import type { AnalyticsSnapshot } from "./snapshot.js";

type Amount = InstanceType<typeof Money>;
type Contribution = OpenPositionSelection["contributions"][number];
type BoardStrategy = PositionBoardRow["strategies"][number];

const DAY_MS = 86_400_000;
const BREAKEVEN_DECIMALS = 6;
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** Plain decimal text without a negative zero. */
const text = (value: Amount) => (value.isZero() ? "0" : value.toFixed());
const contractKey = (account: string, currency: string, instrument: string) =>
  JSON.stringify([account, currency, instrument]);

/** Monday of the Monday–Sunday week containing `day` (same weeks as Reports). */
export function expiryWeekStart(day: string): string {
  const ms = dayMs(day);
  return isoDay(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS);
}

/** Opening net cash and quantity per strategy and contract. */
function openingFills(snapshot: AnalyticsSnapshot) {
  const instruments = new Map(
    (snapshot.ledger?.executions ?? []).map((e) => [e.key, e.instrument.key]),
  );
  const opened = new Map<string, { quantity: Amount; netCash: Amount }>();
  for (const a of snapshot.projection?.allocations ?? []) {
    const instrumentKey = instruments.get(a.executionKey);
    if (a.role !== "open" || instrumentKey === undefined) continue;
    const key = JSON.stringify([a.strategyId, instrumentKey]);
    const prior = opened.get(key);
    opened.set(key, {
      quantity: (prior?.quantity ?? new Money(0)).plus(a.quantity),
      netCash: (prior?.netCash ?? new Money(0)).plus(a.netCash),
    });
  }
  return opened;
}

/** Opening cash for the remainder; null when the opening fills cannot explain it. */
function proRatedCash(
  remaining: Amount,
  opened: { quantity: Amount; netCash: Amount } | undefined,
): string | null {
  if (
    !opened ||
    opened.quantity.isZero() ||
    opened.quantity.isNegative() !== remaining.isNegative() ||
    remaining.abs().gt(opened.quantity.abs())
  )
    return null;
  return text(opened.netCash.times(remaining).div(opened.quantity));
}

function expiryFacts(instrument: Instrument, asOf: string) {
  const raw = instrument.expiry?.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  const expiry = raw && validDay(raw) ? raw : null;
  const daysToExpiry =
    expiry === null ? null : Math.round((dayMs(expiry) - dayMs(asOf)) / DAY_MS);
  return {
    expiry,
    daysToExpiry,
    expired: daysToExpiry !== null && daysToExpiry < 0,
    expiringSoon:
      daysToExpiry !== null &&
      daysToExpiry >= 0 &&
      daysToExpiry <= EXPIRING_SOON_DAYS,
    expiryWeek: expiry === null ? NO_EXPIRY_GROUP : expiryWeekStart(expiry),
  };
}

function breakevenOf(
  item: OpenPositionRow,
  openingCash: string | null,
  singleLeg: boolean,
): Pick<PositionBoardRow, "breakeven" | "breakevenStatus"> {
  const { putCall, strike, multiplier } = item.instrument;
  if (putCall === null)
    return { breakeven: null, breakevenStatus: "not_option" };
  if (!singleLeg) return { breakeven: null, breakevenStatus: "multi_leg" };
  const net = new Money(item.netQuantity);
  const oneSided =
    new Money(item.longQuantity).isZero() ||
    new Money(item.shortQuantity).isZero();
  if (
    openingCash === null ||
    strike === null ||
    multiplier === null ||
    new Money(multiplier).isZero() ||
    net.isZero() ||
    !oneSided
  )
    return { breakeven: null, breakevenStatus: "unavailable" };
  // Credit kept (short) or debit paid (long) per unit of the underlying.
  const perUnit = new Money(openingCash)
    .times(net.isNegative() ? 1 : -1)
    .div(net.abs().times(multiplier));
  const level =
    putCall === "P"
      ? new Money(strike).minus(perUnit)
      : new Money(strike).plus(perUnit);
  return {
    breakeven: text(level.toDecimalPlaces(BREAKEVEN_DECIMALS)),
    breakevenStatus: "ok",
  };
}

function boardRow(
  item: OpenPositionRow,
  strategies: BoardStrategy[],
  singleLeg: boolean,
  asOf: string,
): PositionBoardRow {
  const { instrument } = item;
  const net = new Money(item.netQuantity);
  const side = net.isZero() ? "flat" : net.isNegative() ? "short" : "long";
  const option = instrument.putCall !== null;
  const known = strategies.filter((s) => s.openingCash !== null).length;
  const complete = strategies.length > 0 && known === strategies.length;
  const openingCash = complete
    ? sum(strategies.map((s) => s.openingCash))
    : null;
  const shortOption = option && side === "short";
  const shortPut = shortOption && instrument.putCall === "P";
  return {
    key: contractKey(item.account, item.currency, instrument.key),
    account: item.account,
    currency: item.currency,
    instrument,
    netQuantity: item.netQuantity,
    longQuantity: item.longQuantity,
    shortQuantity: item.shortQuantity,
    side,
    option,
    openingCash,
    basisCoverage: { known, total: strategies.length },
    premiumReceived: shortOption ? openingCash : null,
    costBasis:
      openingCash !== null && side !== "flat" && !shortOption
        ? text(new Money(openingCash).neg())
        : null,
    ...expiryFacts(instrument, asOf),
    ...breakevenOf(item, openingCash, singleLeg),
    cashSecuredNotional:
      shortPut && instrument.strike !== null && instrument.multiplier !== null
        ? text(
            new Money(instrument.strike)
              .times(instrument.multiplier)
              .times(net.abs()),
          )
        : null,
    shortPut,
    strategies,
  };
}

function coverage<T>(rows: readonly T[], value: (row: T) => string | null) {
  const values = rows.map(value);
  return {
    amount: sum(values),
    coverage: {
      known: values.filter((v) => v !== null).length,
      total: rows.length,
    },
  };
}

function totalsOf(
  currency: string,
  rows: readonly PositionBoardRow[],
): PositionBoardTotals {
  const premium = coverage(
    rows.filter((r) => r.option && r.side === "short"),
    (r) => r.premiumReceived,
  );
  const cost = coverage(
    rows.filter((r) => r.side !== "flat" && !(r.option && r.side === "short")),
    (r) => r.costBasis,
  );
  const notional = coverage(
    rows.filter((r) => r.shortPut),
    (r) => r.cashSecuredNotional,
  );
  return {
    currency,
    positions: rows.length,
    premiumReceived: premium.amount,
    premiumCoverage: premium.coverage,
    costBasis: cost.amount,
    costBasisCoverage: cost.coverage,
    cashSecuredNotional: notional.amount,
    notionalCoverage: notional.coverage,
  };
}

function groupOf(key: string, rows: readonly PositionBoardRow[]) {
  const dated = key !== NO_EXPIRY_GROUP;
  const currencies = [...new Set(rows.map((r) => r.currency))].sort();
  return {
    key,
    weekStart: dated ? key : null,
    weekEnd: dated ? isoDay(dayMs(key) + 6 * DAY_MS) : null,
    positions: rows.length,
    expired: rows.filter((r) => r.expired).length,
    expiringSoon: rows.filter((r) => r.expiringSoon).length,
    totals: currencies.map((c) =>
      totalsOf(
        c,
        rows.filter((r) => r.currency === c),
      ),
    ),
  } satisfies PositionBoardGroup;
}

const NO_EXPIRY_RANK = "9999-12-31";
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Dated weeks first, oldest first; holdings without an expiry last. */
function rowOrder(a: PositionBoardRow, b: PositionBoardRow): number {
  return (
    byText(a.expiry ?? NO_EXPIRY_RANK, b.expiry ?? NO_EXPIRY_RANK) ||
    byText(a.instrument.symbol, b.instrument.symbol) ||
    byText(a.instrument.key, b.instrument.key) ||
    byText(a.account, b.account) ||
    byText(a.currency, b.currency)
  );
}

/**
 * One row per account, currency and contract still holding a remaining
 * quantity in the active build, with opening cash, expiry timing and simple
 * per-contract risk figures. Nothing is liquidated by date: a contract past
 * its expiry stays listed (flagged `expired`) until a closing or expiry event
 * is imported. No live prices, margin or valuation.
 */
function contractBoard(
  snapshot: AnalyticsSnapshot,
  query: Omit<PositionBoardQuery, "expectedBuildId">,
): PositionBoardResponse {
  const { asOf: requested, symbol, ...filters } = query;
  const asOf = requested ?? snapshot.generatedAt.slice(0, 10);
  const selection = selectOpenPositions(snapshot, filters);
  const wanted = symbol === undefined ? null : normalizeSymbol(symbol);
  const opened = openingFills(snapshot);
  const strategies = new Map(
    (snapshot.projection?.strategies ?? []).map((s) => [s.id, s]),
  );
  const contributions = new Map<string, Contribution[]>();
  for (const c of selection.contributions) {
    const key = contractKey(c.account, c.currency, c.instrumentKey);
    contributions.set(key, [...(contributions.get(key) ?? []), c]);
  }
  const singleLeg = (id: string) =>
    new Set(
      (strategies.get(id)?.positions ?? [])
        .filter((p) => !new Money(p.quantity).isZero())
        .map((p) => p.instrumentKey),
    ).size === 1;
  const rows = selection.items
    .filter(
      (item) =>
        wanted === null || normalizeSymbol(item.instrument.symbol) === wanted,
    )
    .map((item) => {
      const parts =
        contributions.get(
          contractKey(item.account, item.currency, item.instrument.key),
        ) ?? [];
      return boardRow(
        item,
        parts.map((c) => ({
          id: c.strategyId,
          description: strategies.get(c.strategyId)?.description ?? "",
          type: strategies.get(c.strategyId)?.type ?? "",
          quantity: c.quantity,
          openingCash: proRatedCash(
            new Money(c.quantity),
            opened.get(JSON.stringify([c.strategyId, c.instrumentKey])),
          ),
        })),
        parts.every((c) => singleLeg(c.strategyId)),
        asOf,
      );
    })
    .sort(rowOrder);
  const weeks = [...new Set(rows.map((r) => r.expiryWeek))];
  return {
    buildId: snapshot.buildId,
    ledgerId: snapshot.ledgerId,
    stale: snapshot.stale,
    generatedAt: snapshot.generatedAt,
    asOf,
    filters: {
      ...Object.fromEntries(
        Object.entries(filters).filter(([, v]) => v !== undefined),
      ),
      ...(symbol === undefined ? {} : { symbol }),
    },
    groups: weeks.map((week) =>
      groupOf(
        week,
        rows.filter((r) => r.expiryWeek === week),
      ),
    ),
    rows,
    expiredCount: rows.filter((r) => r.expired).length,
    expiringSoonCount: rows.filter((r) => r.expiringSoon).length,
    unresolvedCount: selection.unresolved.length,
    unscopedUnresolvedCount: selection.unscopedUnresolvedCount,
  };
}

/** Portfolio coverage requires all legs and shares even when the contracts
 * table is narrowed to an individual symbol, underlying or asset class. */
export function buildPositionBoard(
  snapshot: AnalyticsSnapshot,
  query: Omit<PositionBoardQuery, "expectedBuildId">,
): PositionBoardResponse {
  const board = contractBoard(snapshot, query);
  const { account, currency, asOf } = query;
  const portfolio =
    query.symbol || query.underlying || query.assetClass
      ? contractBoard(snapshot, { account, currency, asOf })
      : board;
  return {
    ...board,
    exposure: portfolioExposure(
      portfolio,
      snapshot.projection?.strategies ?? [],
    ),
  };
}
