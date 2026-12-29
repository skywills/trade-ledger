import { Decimal } from "decimal.js";
import type { Execution, LedgerSnapshot } from "../../shared/domain.js";
import type { LifecycleProjection } from "../../shared/lifecycles.js";
import { underlyingSymbol } from "../../shared/symbols.js";
import { compareLifecycleTime } from "./chronology.js";
export function availableShares(
  ledger: LedgerSnapshot,
  p: LifecycleProjection,
  id: string,
  before?: Execution,
): Decimal {
  return shareAvailability(ledger, p)(id, before);
}

/** Reuse only while memberships are unchanged; each call site owns its snapshot. */
export function shareAvailability(
  ledger: LedgerSnapshot,
  p: LifecycleProjection,
  reserveCalls = true,
) {
  const net = netShareAvailability(ledger, p, reserveCalls);
  return (id: string, before?: Execution): Decimal =>
    Decimal.max(0, net(id, before));
}

/**
 * The lifecycles holding shares in the same account, currency and underlying
 * as `id` (always including `id`). Call coverage is counted across them,
 * since IBKR only assigns shares to a lot when they are sold or called away.
 */
export function shareLotIds(
  p: Pick<LifecycleProjection, "lifecycles" | "members">,
  exec: ReadonlyMap<string, Execution>,
  id: string,
): string[] {
  const l = p.lifecycles.find((x) => x.id === id);
  if (!l) return [id];
  const holds = new Set(
    p.members
      .filter(
        (m) =>
          exec.get(m.allocation.executionKey)?.instrument.assetClass === "STK",
      )
      .map((m) => m.lifecycleId),
  );
  const ids = p.lifecycles
    .filter(
      (x) =>
        holds.has(x.id) &&
        x.account === l.account &&
        x.currency === l.currency &&
        x.underlyingKey === l.underlyingKey,
    )
    .map((x) => x.id);
  return ids.includes(id) ? ids : [...ids, id];
}

/**
 * Shares minus the calls reserving them, unclamped: a lifecycle whose calls
 * outnumber its own shares reports a negative figure, so balances of several
 * lifecycles can be summed into the free shares of their whole underlying.
 */
export function netShareAvailability(
  ledger: LedgerSnapshot,
  p: LifecycleProjection,
  reserveCalls = true,
) {
  const exec = new Map(ledger.executions.map((e) => [e.key, e]));
  const members = new Map<string, LifecycleProjection["members"]>();
  for (const m of p.members) {
    const rows = members.get(m.lifecycleId) ?? [];
    rows.push(m);
    members.set(m.lifecycleId, rows);
  }
  // Short-call openings by account and date, for the legged-roll check.
  const callOpensByDay = new Map<string, Execution[]>();
  for (const x of ledger.executions) {
    if (
      x.instrument.putCall !== "C" ||
      x.action !== "open" ||
      !new Decimal(x.quantity).lt(0)
    )
      continue;
    const day = JSON.stringify([x.account, x.date]);
    callOpensByDay.set(day, [...(callOpensByDay.get(day) ?? []), x]);
  }
  /**
   * A same-day buy-back or worthless expiry only frees the shares when nothing
   * else used the freed shares that day: no other call sold after it (that
   * call is the real roll) and no shares of this lifecycle sold after the
   * new call, or at an unknown time that day (an exit, which leaves the new
   * call uncovered).
   */
  const sameDayRelease = (id: string, close: Execution, before: Execution) =>
    !(
      callOpensByDay.get(JSON.stringify([close.account, close.date])) ?? []
    ).some(
      (x) =>
        x.key !== before.key &&
        underlyingSymbol(x.instrument) === underlyingSymbol(close.instrument) &&
        compareLifecycleTime(x, close) === 1,
    ) &&
    !(members.get(id) ?? []).some((m) => {
      const x = exec.get(m.allocation.executionKey);
      if (
        x?.instrument.assetClass !== "STK" ||
        m.allocation.role !== "close" ||
        x.date !== before.date
      )
        return false;
      const order = compareLifecycleTime(x, before);
      return order === 1 || order === null;
    });
  return (id: string, before?: Execution): Decimal => {
    let shares = new Decimal(0);
    const calls = new Map<string, { quantity: Decimal; multiplier: string }>();
    for (const m of members.get(id) ?? []) {
      const e = exec.get(m.allocation.executionKey);
      if (!e || (before && e.key === before.key)) continue;
      if (before) {
        const order = compareLifecycleTime(e, before);
        // A fill in the same instant counts only when it frees coverage: a
        // covered-call buy-back in a combo roll, or shares acquired in a
        // buy-write or same-instant assignment. Consuming fills stay excluded.
        const frees =
          new Decimal(m.quantity).gt(0) &&
          (e.instrument.assetClass === "STK" || e.instrument.putCall === "C");
        // A legged roll: the new call was sold first and the old covered call
        // bought back later the same day, usually an order-sequence slip that
        // is corrected moments later. Its buy-back releases the shares for the
        // new call. So does an expiry-day roll, where the old call expires
        // worthless (no cash) later that day and the shares stay. Assignment
        // (shares called away) or a later-day close does not.
        const sameDayRollRelease =
          order === 1 &&
          e.instrument.putCall === "C" &&
          (e.event === "trade" ||
            (e.event === "expiry" && new Decimal(e.netCash).isZero())) &&
          new Decimal(m.quantity).gt(0) &&
          e.date === before.date &&
          sameDayRelease(id, e, before);
        if (
          (order === 0 && !frees) ||
          (order === 1 && !sameDayRollRelease) ||
          (order === null && !new Decimal(m.quantity).lt(0))
        )
          continue;
      }
      if (e.instrument.assetClass === "STK") shares = shares.plus(m.quantity);
      else if (reserveCalls && e.instrument.putCall === "C") {
        const old = calls.get(e.instrument.key);
        calls.set(e.instrument.key, {
          quantity: (old?.quantity ?? new Decimal(0)).plus(m.quantity),
          multiplier: e.instrument.multiplier ?? "0",
        });
      }
    }
    const reserved = [...calls.values()].reduce(
      (s, c) =>
        s.plus(Decimal.max(0, c.quantity.negated()).times(c.multiplier)),
      new Decimal(0),
    );
    return shares.minus(reserved);
  };
}
