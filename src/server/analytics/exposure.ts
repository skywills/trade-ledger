import type { Strategy } from "../../shared/domain.js";
import type { Exposure } from "../../shared/exposure.js";
import { groupBy } from "../../shared/group-by.js";
import type {
  PositionBoardResponse,
  PositionBoardRow as Row,
} from "../../shared/positions.js";
import { underlyingSymbol } from "../../shared/symbols.js";
import { classifyLegs, isStock } from "../strategies/matching.js";
import { divide, Money, sum } from "./performance.js";

type Leg = { row: Row; quantity: string; openingCash: string | null };
const symbol = (r: Row) => underlyingSymbol(r.instrument);
const positive = (v: string | null) => v !== null && new Money(v).gt(0);
const complete = (values: (string | null)[]) =>
  values.includes(null) ? null : (sum(values) ?? "0");
const twoSided = (r: Row) =>
  positive(r.shortQuantity) && positive(r.longQuantity);
function units(r: Row) {
  const m = r.instrument.multiplier;
  return positive(m)
    ? new Money(r.netQuantity)
        .abs()
        .times(m ?? 0)
        .toFixed()
    : null;
}
function obligation(r: Row) {
  const strike = r.instrument.strike;
  return positive(strike) && positive(r.instrument.multiplier)
    ? r.cashSecuredNotional
    : null;
}
const pct = (part: string | null, total: string | null) =>
  part === null || total === null
    ? null
    : divide(new Money(part).times(100).toFixed(), total);

// An unidentified short might be a put. Never silently replace its
// possible assignment obligation with zero.
function hasUnknownRight(rows: Row[]) {
  return rows.some(
    (r) =>
      r.side === "short" &&
      r.instrument.assetClass === "OPT" &&
      !r.instrument.putCall,
  );
}
function putCash(rows: Row[]) {
  if (hasUnknownRight(rows)) return null;
  return complete(rows.filter((r) => r.shortPut).map(obligation));
}

function bucket(key: string, rows: Row[], total: string | null) {
  const cash = putCash(rows);
  return {
    key,
    obligation: cash,
    sharePct: pct(cash, total),
    contracts:
      sum(rows.map((r) => new Money(r.netQuantity).abs().toFixed())) ?? "0",
    premium: complete(
      rows
        .filter((r) => r.side === "short")
        .map((r) => (twoSided(r) ? null : r.premiumReceived)),
    ),
  };
}

/** Match only intact remaining legs in one journal strategy. A netted
 * contract with opposing contributors cannot prove either hedge. */
function definedRisk(legs: Leg[], strategy: Strategy | undefined) {
  const first = legs[0];
  if (!first || !strategy?.complete || strategy.status === "unresolved")
    return "Incomplete strategy attribution";
  const { account, instrument } = first.row;
  const remaining = new Set(
    strategy.positions
      .filter((p) => !new Money(p.quantity).isZero())
      .map((p) => p.instrumentKey),
  );
  if (
    remaining.size !== legs.length ||
    legs.some((l) => l.row.account !== account || twoSided(l.row))
  )
    return "Mixed accounts, offsetting positions or missing legs";
  const cash = complete(legs.map((l) => l.openingCash));
  if (cash === null) return "Opening cash unavailable";
  const kind = classifyLegs(
    legs.map((l) => ({ instrument: l.row.instrument, quantity: l.quantity })),
  );
  const base = {
    account,
    id: strategy.id,
    underlying: symbol(first.row),
    kind,
  };
  if ((kind === "long_call" || kind === "long_put") && new Money(cash).lt(0))
    return { ...base, loss: new Money(cash).neg().toFixed() };
  if (
    !instrument.underlying ||
    !positive(instrument.multiplier) ||
    legs.some(
      (l) =>
        !l.row.expiry ||
        !positive(l.row.instrument.strike) ||
        !l.row.instrument.putCall,
    )
  )
    return "Incomplete contract terms";
  if (kind === "bull_call_spread" || kind === "bear_put_spread")
    return new Money(cash).lt(0)
      ? { ...base, loss: new Money(cash).neg().toFixed() }
      : "Expected a net opening debit";
  if (!["bull_put_spread", "bear_call_spread", "iron_condor"].includes(kind))
    return "Remaining legs do not form a supported structure";
  if (!positive(cash)) return "Expected a net opening credit";
  let width = new Money(0);
  for (const wing of groupBy(legs, (l) => l.row.instrument.putCall).values()) {
    const [a, b] = wing;
    if (!a || !b || wing.length !== 2) return "Unmatched option legs";
    width = Money.max(
      width,
      new Money(a.row.instrument.strike ?? 0)
        .minus(b.row.instrument.strike ?? 0)
        .abs(),
    );
  }
  const loss = width
    .times(instrument.multiplier ?? 0)
    .times(new Money(first.quantity).abs())
    .minus(cash);
  return loss.gt(0)
    ? { ...base, loss: loss.toFixed() }
    : "Opening credit meets or exceeds strike width";
}

function assignment(
  rows: Row[],
  protectedCalls: Map<string, InstanceType<typeof Money>>,
) {
  const puts = rows.filter((r) => r.shortPut);
  const calls = rows.filter(
    (r) => r.side === "short" && r.instrument.putCall === "C",
  );
  const held =
    sum(rows.filter((r) => isStock(r.instrument)).map((r) => r.netQuantity)) ??
    "0";
  const cash = putCash(rows);
  const unknownRight = hasUnknownRight(rows);
  const added = unknownRight ? null : complete(puts.map(units));
  const premium = complete(
    puts.map((r) => (twoSided(r) ? null : r.premiumReceived)),
  );
  const entry =
    added !== null && cash !== null && premium !== null
      ? divide(new Money(cash).minus(premium).toFixed(), added)
      : null;
  const delivered = calls.map((r) => {
    const n = units(r);
    return n === null
      ? null
      : new Money(n).minus(protectedCalls.get(r.key) ?? 0).toFixed();
  });
  const required = unknownRight ? null : complete(delivered);
  const covered =
    required === null
      ? null
      : Money.min(required, Money.max(held, 0)).toFixed();
  const callStrikeValue = unknownRight
    ? null
    : complete(
        calls.map((r, i) => {
          const n = delivered[i];
          return n != null && positive(r.instrument.strike)
            ? new Money(n).times(r.instrument.strike ?? 0).toFixed()
            : null;
        }),
      );
  return {
    held,
    added,
    cash,
    entry,
    after: added === null ? null : new Money(held).plus(added).toFixed(),
    calls: required,
    covered,
    coveragePct: pct(covered, required),
    shortfall:
      required === null || covered === null
        ? null
        : new Money(required).minus(covered).toFixed(),
    callStrikeValue,
  };
}

export function portfolioExposure(
  board: PositionBoardResponse,
  strategies: Strategy[],
): Exposure[] {
  const originals = new Map(strategies.map((s) => [s.id, s]));
  const result: Exposure[] = [];
  for (const [currency, rows] of groupBy(board.rows, (r) => r.currency)) {
    const options = rows.filter(
      (r) => r.instrument.assetClass === "OPT" && r.side !== "flat",
    );
    if (!options.length) continue;
    const gross = putCash(options);
    const buckets = (key: (r: Row) => string) =>
      [...groupBy(options, key)].map(([k, g]) => bucket(k, g, gross));
    const risks: Exposure["strategies"] = [];
    const protectedCalls = new Map<string, InstanceType<typeof Money>>();
    const unpriced: Exposure["unpriced"] = [];
    const legs = options.flatMap((row) =>
      row.strategies.map((s) => ({ ...s, row })),
    );
    for (const [id, parts] of groupBy(legs, (l) => l.id)) {
      const risk = definedRisk(parts, originals.get(id));
      if (typeof risk === "string") {
        if (parts.length > 1 || parts.some((l) => new Money(l.quantity).gt(0)))
          unpriced.push({
            id,
            label: originals.get(id)?.description || id,
            reason: risk,
          });
        continue;
      }
      risks.push(risk);
      for (const { row, quantity } of parts)
        if (row.instrument.putCall === "C" && new Money(quantity).lt(0)) {
          const n = new Money(quantity)
            .abs()
            .times(row.instrument.multiplier ?? 0);
          protectedCalls.set(row.key, n.plus(protectedCalls.get(row.key) ?? 0));
        }
    }
    const assignments: Exposure["assignments"] = [];
    const assignmentRows = [
      ...options,
      ...rows.filter((r) => isStock(r.instrument)),
    ];
    for (const [account, accountRows] of groupBy(
      assignmentRows,
      (r) => r.account,
    )) {
      for (const [underlying, group] of groupBy(accountRows, symbol)) {
        if (
          !group.some(
            (r) =>
              isStock(r.instrument) ||
              (r.instrument.assetClass === "OPT" && r.side === "short"),
          )
        )
          continue;
        assignments.push({
          account,
          underlying,
          ...assignment(group, protectedCalls),
        });
      }
    }
    const missingTerms = options.filter(
      (r) =>
        !r.instrument.putCall ||
        !positive(r.instrument.strike) ||
        !positive(r.instrument.multiplier) ||
        !r.instrument.underlying ||
        !r.expiry,
    ).length;
    result.push({
      currency,
      total: bucket(currency, options, gross),
      underlyings: buckets(symbol).sort(
        (a, b) =>
          new Money(b.obligation ?? 0).cmp(a.obligation ?? 0) ||
          a.key.localeCompare(b.key),
      ),
      weeks: buckets((r) => r.expiryWeek),
      assignments,
      strategies: risks,
      coveredValue: complete(
        assignments.map((a) =>
          a.calls === "0"
            ? "0"
            : a.shortfall === "0"
              ? a.callStrikeValue
              : null,
        ),
      ),
      spreadLoss: sum(
        risks.filter((r) => !r.kind.startsWith("long_")).map((r) => r.loss),
      ),
      longCost: sum(
        risks.filter((r) => r.kind.startsWith("long_")).map((r) => r.loss),
      ),
      expired: options.filter((r) => r.expired).length,
      unresolved: board.unresolvedCount + board.unscopedUnresolvedCount,
      missingTerms,
      unpriced,
    });
  }
  return result;
}
