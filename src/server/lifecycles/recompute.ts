import { Decimal } from "decimal.js";
import type {
  Execution,
  LedgerSnapshot,
  Projection,
} from "../../shared/domain.js";
import { groupBy } from "../../shared/group-by.js";
import type { LifecycleProjection } from "../../shared/lifecycles.js";
import { describeLegs } from "../strategies/description.js";
import { classifyLegs, yearOf } from "../strategies/matching.js";
import { compareLifecycleTime } from "./chronology.js";
import { refKey, sum } from "./membership.js";
export function recomputeLifecycles(
  ledger: LedgerSnapshot,
  projection: Projection,
  p: LifecycleProjection,
  correctedRefs: ReadonlySet<string> = new Set(),
): void {
  const exec = new Map(ledger.executions.map((e) => [e.key, e]));
  const membersByLifecycle = groupBy(p.members, (m) => m.lifecycleId);
  const allocationsByStrategy = groupBy(
    projection.allocations,
    (a) => a.strategyId,
  );
  const strategiesById = groupBy(projection.strategies, (s) => s.id);
  const firstByInstrument = new Map<string, Execution>();
  for (const e of ledger.executions)
    if (!firstByInstrument.has(e.instrument.key))
      firstByInstrument.set(e.instrument.key, e);
  for (const l of p.lifecycles) {
    const members = membersByLifecycle.get(l.id) ?? [];
    if (!members.length) continue;
    l.componentIds = [
      ...new Set(members.map((m) => m.allocation.strategyId)),
    ].sort();
    const positions = new Map<string, Decimal>();
    let shares = new Decimal(0),
      calls = new Decimal(0);
    for (const close of members.filter((m) => m.allocation.role === "close")) {
      const event = exec.get(close.allocation.executionKey);
      if (!event) continue;
      const prior = members.filter((m) => {
        const other = exec.get(m.allocation.executionKey);
        if (
          !other ||
          other.instrument.key !== event.instrument.key ||
          m === close
        )
          return false;
        const order = compareLifecycleTime(other, event);
        return (
          order === -1 ||
          (order === 0 &&
            ((m.allocation.role === "open" &&
              (event.event !== "trade" ||
                (other.action === "open" && event.action === "close"))) ||
              // Tied closes consume capacity in the same stable order as grouping.
              (m.allocation.role === "close" &&
                (other.key < event.key ||
                  (other.key === event.key &&
                    refKey(m.allocation) < refKey(close.allocation))))))
        );
      });
      const exposure = new Decimal(sum(prior.map((m) => m.quantity)));
      if (
        exposure.isZero() ||
        exposure.isNegative() === new Decimal(close.quantity).isNegative() ||
        exposure.abs().lt(new Decimal(close.quantity).abs())
      ) {
        l.reasons.push("LIFECYCLE_EXPOSURE_UNRESOLVED");
        p.issues.push({
          key: `lifecycle:exposure:${l.id}:${refKey(close.allocation)}`,
          code: "LIFECYCLE_EXPOSURE_UNRESOLVED",
          sources: close.sources,
          severity: "warning",
        });
      }
    }
    let assigned = projection.links.some(
      (link) =>
        ["assignment", "exercise"].includes(link.type) &&
        l.componentIds.includes(link.from) &&
        l.componentIds.includes(link.to),
    );
    for (const m of members) {
      const e = exec.get(m.allocation.executionKey);
      if (!e) continue;
      positions.set(
        e.instrument.key,
        (positions.get(e.instrument.key) ?? new Decimal(0)).plus(m.quantity),
      );
      if (e.event === "assignment" || e.event === "exercise") assigned = true;
    }
    l.positions = [...positions]
      .filter(([, q]) => !q.isZero())
      .map(([instrumentKey, q]) => ({ instrumentKey, quantity: q.toFixed() }));
    for (const pos of l.positions) {
      const e = firstByInstrument.get(pos.instrumentKey);
      if (e?.instrument.assetClass === "STK")
        shares = shares.plus(pos.quantity);
      else if (e?.instrument.putCall === "C" && new Decimal(pos.quantity).lt(0))
        calls = calls.plus(
          new Decimal(pos.quantity).abs().times(e.instrument.multiplier ?? "0"),
        );
    }
    l.coveredShares = Decimal.min(Decimal.max(0, shares), calls).toFixed();
    l.uncoveredShares = Decimal.max(
      0,
      calls.minus(Decimal.max(0, shares)),
    ).toFixed();
    const components = l.componentIds.flatMap(
      (id) => strategiesById.get(id) ?? [],
    );
    const dates = members
      .map((m) => exec.get(m.allocation.executionKey)?.date ?? "")
      .sort();
    // A membership decision can keep an orphan close as the durable owner
    // and move the opening lots to it. Only use that reverse correction for
    // one fully covered close. The chronology check above still applies.
    const rootClose = members.find(
      (m) =>
        m.allocation.role === "close" &&
        m.allocation.executionKey === l.originOpeningExecutionKey,
    );
    const closing = rootClose && exec.get(rootClose.allocation.executionKey);
    const openings = members.filter((m) => m.allocation.role === "open");
    const matchedRoot =
      l.originStrategyType === "unresolved" &&
      rootClose &&
      closing &&
      (closing.event === "trade" || closing.event === "expiry") &&
      !l.positions.length &&
      openings.length > 0 &&
      openings.length === members.length - 1 &&
      openings.every((m) => {
        const e = exec.get(m.allocation.executionKey);
        return (
          correctedRefs.has(refKey(m.allocation)) &&
          e?.event === "trade" &&
          e.instrument.key === closing.instrument.key &&
          new Decimal(m.quantity).isNegative() !==
            new Decimal(rootClose.quantity).isNegative()
        );
      })
        ? rootClose.allocation
        : null;
    const correctedOrphan = (s: Projection["strategies"][number]) => {
      const rows = allocationsByStrategy.get(s.id) ?? [];
      return (
        rows.length > 0 &&
        rows.every(
          (a) =>
            a.role === "close" &&
            (correctedRefs.has(refKey(a)) ||
              (matchedRoot !== null && refKey(matchedRoot) === refKey(a))) &&
            exec.get(a.executionKey)?.event !== "unsupported",
        ) &&
        s.reasons.every((r) =>
          [
            "MISSING_OPENING",
            "AMBIGUOUS_CLOSE",
            "LIFECYCLE_UNRESOLVED",
          ].includes(r),
        )
      );
    };
    const unresolved =
      components.some(
        (s) => s.status === "unresolved" && !correctedOrphan(s),
      ) ||
      l.reasons.some((r) => r.startsWith("LIFECYCLE_")) ||
      l.positions.some((pos) => {
        const es = members.filter(
          (m) =>
            exec.get(m.allocation.executionKey)?.instrument.key ===
            pos.instrumentKey,
        );
        return !es.some((m) => m.allocation.role === "open");
      });
    l.complete =
      components.every((s) => s.complete || correctedOrphan(s)) && !unresolved;
    l.status = unresolved
      ? "unresolved"
      : l.positions.length
        ? "open"
        : "closed";
    if (matchedRoot && closing && l.complete && l.status === "closed") {
      // A corrected lot can be just one leg from a larger strategy.
      const legs = openings.map((m) => ({
        instrument: closing.instrument,
        quantity: m.quantity,
      }));
      l.type = classifyLegs(legs);
      l.originStrategyType = l.type;
      l.description = describeLegs(l.type, legs);
      l.expiry = closing.instrument.expiry;
      l.expiryYear = yearOf(l.expiry);
    }
    l.openingDate = dates[0] ?? null;
    l.closeDate = l.status === "closed" ? (dates.at(-1) ?? null) : null;
    l.stage =
      l.status === "closed"
        ? "closed"
        : calls.gt(0) &&
            (assigned ||
              members.some(
                (m) =>
                  exec.get(m.allocation.executionKey)?.instrument.assetClass ===
                  "STK",
              ))
          ? "covered_call"
          : assigned && shares.gt(0)
            ? "assigned_stock"
            : "options";
    l.cashflow = sum(members.map((m) => m.netCash));
  }
  p.lifecycles = p.lifecycles
    .filter((l) => membersByLifecycle.has(l.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}
