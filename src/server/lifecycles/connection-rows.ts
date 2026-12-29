import { Decimal } from "decimal.js";
import type { Execution } from "../../shared/domain.js";
import type {
  AttachmentSuggestion,
  LifecycleMember,
} from "../../shared/lifecycles.js";
import type { PlanInput } from "./connection-plan.js";
import { disposalLot } from "./connection-plan-evidence.js";
import { compareByTime } from "./connection-plan-reasons.js";
import { shareAvailability } from "./share-availability.js";
export interface PlanRow {
  suggestions: AttachmentSuggestion[];
  members: LifecycleMember[];
  opening: Execution;
}

/** A review row is one call contract within one strategy, as the review screen groups it. */
export function planRowKey(
  s: AttachmentSuggestion,
  exec: Map<string, Execution>,
): string {
  const e = exec.get(s.callOpening.executionKey);
  return JSON.stringify([s.callOpening.strategyId, e?.instrument.key ?? null]);
}

interface BuiltRows {
  byPosition: Map<string, PlanRow[]>;
  /** Rows that more than one position could cover, with those positions. */
  multiple: Array<{ row: PlanRow; candidates: string[] }>;
}

const underlyingOf = (e: Execution) =>
  e.instrument.underlying ?? e.instrument.symbol;

/** Positions whose shares, ignoring call reservations, could have covered the whole row. */
function unreservedPositions(
  input: PlanInput,
  row: PlanRow,
  suggestions: AttachmentSuggestion[],
): string[] {
  const multiplier = new Decimal(row.opening.instrument.multiplier ?? "0");
  if (!multiplier.gt(0)) return [];
  const needed = suggestions
    .reduce(
      (total, s) => total.plus(new Decimal(s.quantity).abs()),
      new Decimal(0),
    )
    .times(multiplier);
  const unreserved = shareAvailability(input.ledger, input.lifecycles, false);
  return input.lifecycles.lifecycles
    .filter(
      (l) =>
        l.account === row.opening.account &&
        l.currency === row.opening.currency &&
        l.underlyingKey === `value:${underlyingOf(row.opening)}` &&
        unreserved(l.id, row.opening).gte(needed),
    )
    .map((l) => l.id)
    .sort();
}

/**
 * The lot whose shares this call's assignment or combo buy-back sold, by
 * IBKR's FIFO on that sale's date, when that lot already held the shares
 * when the call opened. It decides the row's position over any lot that only
 * looked free at opening; the user's lots then match IBKR's tax lots.
 */
function soldLot(
  input: PlanInput,
  exec: Map<string, Execution>,
  held: ReturnType<typeof shareAvailability>,
  row: PlanRow,
  call: { strategyId: string; instrumentKey: string },
): string | undefined {
  const lot = disposalLot(
    call,
    input.lifecycles.members,
    input.projection,
    exec,
  );
  if (!lot) return undefined;
  const needed = row.suggestions
    .reduce((t, s) => t.plus(new Decimal(s.quantity).abs()), new Decimal(0))
    .times(row.opening.instrument.multiplier ?? "0");
  return needed.gt(0) && held(lot, row.opening).gte(needed) ? lot : undefined;
}

export function buildRows(
  input: PlanInput,
  exec: Map<string, Execution>,
): BuiltRows {
  const { lifecycles } = input;
  const grouped = new Map<string, AttachmentSuggestion[]>();
  for (const s of lifecycles.suggestions) {
    const key = planRowKey(s, exec);
    grouped.set(key, [...(grouped.get(key) ?? []), s]);
  }
  const byPosition = new Map<string, PlanRow[]>();
  const multiple: BuiltRows["multiple"] = [];
  const held = shareAvailability(input.ledger, lifecycles, false);
  for (const suggestions of grouped.values()) {
    const first = suggestions[0];
    const instrumentKey =
      first && exec.get(first.callOpening.executionKey)?.instrument.key;
    if (!first || !instrumentKey) continue;
    const members = lifecycles.members.filter(
      (m) =>
        m.allocation.strategyId === first.callOpening.strategyId &&
        exec.get(m.allocation.executionKey)?.instrument.key === instrumentKey,
    );
    const openings = suggestions.flatMap((s) => {
      const e = exec.get(s.callOpening.executionKey);
      return e ? [e] : [];
    });
    const opening = [...openings].sort(compareOpenings)[0];
    if (!opening) continue;
    const row: PlanRow = { suggestions, members, opening };
    let candidates = first.candidateLifecycleIds.filter((id) =>
      suggestions.every((s) => s.candidateLifecycleIds.includes(id)),
    );
    if (
      !candidates.length &&
      suggestions.some((s) =>
        s.reasons.includes("SHARES_RESERVED_BY_OTHER_CALLS"),
      )
    )
      candidates = unreservedPositions(input, row, suggestions);
    const sold = soldLot(input, exec, held, row, {
      strategyId: first.callOpening.strategyId,
      instrumentKey,
    });
    // The sale only chooses among lots the projection already offers, or the
    // lot the call's own assignment already merged it into; it never widens them.
    if (
      sold &&
      (candidates.includes(sold) || members.some((m) => m.lifecycleId === sold))
    )
      candidates = [sold];
    const [target] = candidates;
    if (!target) continue;
    if (candidates.length > 1) {
      multiple.push({ row, candidates });
      continue;
    }
    byPosition.set(target, [...(byPosition.get(target) ?? []), row]);
  }
  for (const rows of byPosition.values())
    rows.sort((a, b) => compareOpenings(a.opening, b.opening));
  return { byPosition, multiple };
}

export function compareOpenings(a: Execution, b: Execution): number {
  return compareByTime(a, b);
}
