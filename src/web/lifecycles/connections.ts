import { Decimal } from "decimal.js";
import {
  compareExecutionTime,
  oneClock,
} from "../../shared/execution-chronology.js";
import type {
  AttachmentSuggestion,
  Lifecycle,
  LifecycleMember,
} from "../../shared/lifecycles.js";
import type { Execution } from "../api.js";
import { enumLabel } from "../labels.js";

/** Stable topological order: unknown comparisons must not hide known ones. */
export function connectionTimeline(
  members: LifecycleMember[],
  executions: Execution[],
): { rows: LifecycleMember[]; uncertain: boolean } {
  const exec = new Map(executions.map((e) => [e.key, e]));
  interface Node {
    member: LifecycleMember;
    execution: Execution | undefined;
    after: Node[];
    incoming: number;
  }
  const nodes: Node[] = members.map((member) => ({
    member,
    execution: exec.get(member.allocation.executionKey),
    after: [],
    incoming: 0,
  }));
  let uncertain = nodes.some((n) => !n.execution);
  // Stable sorting preserves input order for ties, as the ready set does below.
  const timed = nodes.filter(
    (n): n is Node & { execution: Execution } => !!n.execution,
  );
  if (!uncertain && oneClock(timed.map((n) => n.execution))) {
    timed.sort((a, b) => compareExecutionTime(a.execution, b.execution) ?? 0);
    return { rows: timed.map((n) => n.member), uncertain: false };
  }
  for (const [i, a] of nodes.entries()) {
    for (const b of nodes.slice(i + 1)) {
      if (a.execution && a.execution.key === b.execution?.key) continue;
      const order =
        a.execution && b.execution
          ? compareExecutionTime(a.execution, b.execution)
          : null;
      if (order === null) uncertain = true;
      else if (order !== 0) {
        const before = order < 0 ? a : b;
        const after = order < 0 ? b : a;
        before.after.push(after);
        after.incoming++;
      }
    }
  }
  const remaining = new Set(nodes);
  const rows: LifecycleMember[] = [];
  while (remaining.size) {
    const next = [...remaining].find((n) => n.incoming === 0);
    // Contradictory provenance cannot establish a sequence either.
    if (next === undefined) {
      uncertain = true;
      rows.push(...[...remaining].map((n) => n.member));
      break;
    }
    remaining.delete(next);
    rows.push(next.member);
    for (const after of next.after) after.incoming--;
  }
  return { rows, uncertain };
}

/**
 * Lifecycle event table order: calendar date first, then execution time where
 * provenance establishes it, so same-day fills (assignments, buy-backs, share
 * sales) are not shown in arbitrary input order.
 */
export function lifecycleEventRows(
  members: LifecycleMember[],
  executions: Execution[],
): LifecycleMember[] {
  const date = new Map(executions.map((e) => [e.key, e.date]));
  const byDate = [...members].sort((a, b) =>
    (date.get(a.allocation.executionKey) ?? "").localeCompare(
      date.get(b.allocation.executionKey) ?? "",
    ),
  );
  return connectionTimeline(byDate, executions).rows;
}

export interface ConnectionGroup {
  key: string;
  canReviewWhole: boolean;
  underlying: string;
  currency: string;
  instrument: Execution["instrument"];
  suggestions: AttachmentSuggestion[];
  members: LifecycleMember[];
  candidateIds: string[];
  affectedIds: string[];
  contracts: string;
  shares: string | null;
}

export function connectionGroups(
  suggestions: AttachmentSuggestion[],
  members: LifecycleMember[],
  executions: Execution[],
): ConnectionGroup[] {
  const exec = new Map(executions.map((e) => [e.key, e]));
  const groups = new Map<string, AttachmentSuggestion[]>();
  // Review older call transactions first, including the earliest fill of a
  // contract whose suggestions arrived in a different order.
  const ordered = [...suggestions].sort((a, b) =>
    (exec.get(a.callOpening.executionKey)?.date ?? "9999-12-31").localeCompare(
      exec.get(b.callOpening.executionKey)?.date ?? "9999-12-31",
    ),
  );
  for (const suggestion of ordered) {
    const e = exec.get(suggestion.callOpening.executionKey);
    if (!e) continue;
    const key = JSON.stringify([
      suggestion.callOpening.strategyId,
      e.instrument.key,
    ]);
    const group = groups.get(key) ?? [];
    group.push(suggestion);
    groups.set(key, group);
  }
  const indexed = new Map<string, LifecycleMember[]>();
  for (const m of members) {
    const execution = exec.get(m.allocation.executionKey);
    if (!execution) continue;
    const key = JSON.stringify([
      m.allocation.strategyId,
      execution.instrument.key,
    ]);
    if (!groups.has(key)) continue;
    const bucket = indexed.get(key) ?? [];
    bucket.push(m);
    indexed.set(key, bucket);
  }
  return [...groups].flatMap(([key, suggestions]): ConnectionGroup[] => {
    const first = suggestions[0];
    const e = first && exec.get(first.callOpening.executionKey);
    if (!first || !e) return [];
    const rows = indexed.get(key) ?? [];
    const suggestedKeys = new Set(
      suggestions.map((s) => s.callOpening.executionKey),
    );
    const contracts = rows
      .filter((m) => m.allocation.role === "open")
      .reduce((sum, m) => sum.plus(m.quantity), new Decimal(0))
      .abs();
    const candidateIds = first.candidateLifecycleIds.filter((id) =>
      suggestions.every((s) => s.candidateLifecycleIds.includes(id)),
    );
    return [
      {
        key,
        canReviewWhole: rows
          .filter((m) => m.allocation.role === "open")
          .every((m) => suggestedKeys.has(m.allocation.executionKey)),
        instrument: e.instrument,
        underlying: e.instrument.underlying ?? e.instrument.symbol,
        currency: e.currency,
        suggestions,
        members: rows,
        candidateIds,
        affectedIds: [
          ...new Set([
            ...rows.map((m) => m.lifecycleId),
            ...suggestions.flatMap((s) => s.candidateLifecycleIds),
          ]),
        ],
        contracts: contracts.toString(),
        shares: e.instrument.multiplier
          ? contracts.times(e.instrument.multiplier).toString()
          : null,
      },
    ];
  });
}

/** Complete current source partitions; nothing infers ownership of individual closes. */
export function connectionProposal(
  group: ConnectionGroup,
  targetId: string,
  separate = false,
) {
  const assignments = new Map<
    string,
    {
      allocation: LifecycleMember["allocation"];
      lifecycleId: string;
      quantity: string;
    }
  >();
  for (const member of group.members) {
    const lifecycleId = separate ? member.lifecycleId : targetId;
    const key = JSON.stringify([
      member.allocation.strategyId,
      member.allocation.executionKey,
      member.allocation.role,
      lifecycleId,
    ]);
    const previous = assignments.get(key);
    assignments.set(key, {
      allocation: member.allocation,
      lifecycleId,
      quantity: new Decimal(previous?.quantity ?? 0)
        .plus(member.quantity)
        .toString(),
    });
  }
  return {
    kind: "lifecycle_membership" as const,
    rationale: separate
      ? "Keep these call trades independent of the share lifecycle."
      : "Connect the listed call fills and closes to the selected share lifecycle.",
    payload: {
      requireCallCoverage: !separate,
      assignments: [...assignments.values()],
    },
  };
}

export function lifecycleLabel(lifecycle: Lifecycle | undefined): string {
  if (!lifecycle) return "Trade lifecycle";
  return `${lifecycle.description || lifecycle.underlyingKey.replace(/^value:/, "")} · opened ${lifecycle.openingDate ?? "date unknown"}`;
}

export function reviewLabel(reasons: string[]): string {
  return reasons
    .map((reason) =>
      reason === "PENDING_CALL_ATTACHMENT"
        ? "Confirm whether these calls belong to your shares"
        : reason === "EVENT_CASH_UNRESOLVED"
          ? "Assignment/exercise settlement or delivery evidence is missing; reconstructed P&L is unavailable"
          : reason === "cash_settlement_currency_missing"
            ? "Settlement cash has no currency. Include Currency in the Statement of Funds export; no cash was applied."
            : reason === "IBKR_TAX_LOT_DIFFERS"
              ? "Shares follow your covered-call pairing; IBKR's FIFO tax lots split this P&L differently"
              : enumLabel(reason),
    )
    .join(" · ");
}

export function tradeActionLabel(
  execution: Execution | undefined,
  quantity: string,
  role: "open" | "close",
): string {
  if (!execution) return "Source trade";
  const positive = new Decimal(quantity).gt(0);
  if (execution.instrument.assetClass === "STK") {
    const action = positive ? "Acquired shares" : "Sold shares";
    return execution.event === "assignment"
      ? `${action} through assignment`
      : action;
  }
  const options = execution.instrument.putCall === "P" ? "puts" : "calls";
  if (execution.event === "assignment")
    return `${execution.instrument.putCall === "P" ? "Puts" : "Calls"} assigned`;
  if (execution.event === "exercise") return "Options exercised";
  if (execution.event === "expiry") return "Options expired";
  return role === "open"
    ? `${positive ? "Bought" : "Sold"} ${options}`
    : `${positive ? "Bought back" : "Closed"} ${options}`;
}
