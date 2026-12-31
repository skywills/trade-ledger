import { createHash } from "node:crypto";
import { Decimal } from "decimal.js";
import type {
  Allocation,
  Decision,
  Execution,
  LedgerSnapshot,
  Projection,
} from "../../shared/domain.js";
import { groupBy } from "../../shared/group-by.js";
import type {
  AllocationRef,
  LifecycleAnchor,
  LifecycleProjection,
  RetainedLifecycleAnchor,
} from "../../shared/lifecycles.js";
import {
  LifecycleAttachmentPayloadSchema,
  LifecycleMembershipPayloadSchema,
} from "../../shared/lifecycles.js";
import { underlyingSymbol } from "../../shared/symbols.js";
import { presentationMergeResolver } from "../strategies/presentation-merges.js";
import {
  redirectLifecycleDecisions,
  resolveLifecycleAlias,
} from "./aliases.js";
import { compareLifecycleTime } from "./chronology.js";
import {
  applyConnectedLotOwnership,
  connectedCallTargets,
} from "./connected-lots.js";
import { applyMembershipChanges, markUnresolvedDecision } from "./decisions.js";
import {
  consumeReportedStockLots,
  fifoLotPnl,
  type StockLotHolding,
} from "./fifo-pnl.js";
import {
  indexMembersByAllocation,
  partition,
  refKey,
  sum,
} from "./membership.js";
import { replayMergedMembership } from "./merged-membership.js";
import { recomputeLifecycles } from "./recompute.js";
import { shareAvailability } from "./share-availability.js";

export { validateMembership } from "./membership.js";
export { recomputeLifecycles } from "./recompute.js";
export {
  availableShares,
  netShareAvailability,
  shareAvailability,
  shareLotIds,
} from "./share-availability.js";
export const lifecycleId = (a: LifecycleAnchor) =>
  `lc-${createHash("sha256")
    .update(JSON.stringify([a.account, a.openingExecutionKey]))
    .digest("hex")
    .slice(0, 24)}`;

/**
 * FIFO split of a share disposal across holders, earliest acquisition first.
 * Undefined when the holders cannot cover the whole disposal.
 */
function fifoTargets(
  book: ReadonlyMap<string, Decimal>,
  close: { quantity: string },
): Array<{ lifecycleId: string; quantity: string }> | undefined {
  const quantity = new Decimal(close.quantity);
  let remaining = quantity.abs();
  const targets: Array<{ lifecycleId: string; quantity: string }> = [];
  for (const [lifecycleId, held] of book) {
    if (remaining.isZero()) break;
    if (held.isZero() || held.isNegative() === quantity.isNegative()) continue;
    const take = Decimal.min(remaining, held.abs());
    targets.push({
      lifecycleId,
      quantity: (quantity.isNegative() ? take.negated() : take).toFixed(),
    });
    remaining = remaining.minus(take);
  }
  return remaining.isZero() && targets.length ? targets : undefined;
}

function uniqueStockOwner(
  book: ReadonlyMap<string, Decimal>,
  close: Allocation,
) {
  const quantity = new Decimal(close.quantity);
  const owners = [...book].filter(
    ([, held]) =>
      held.isNegative() !== quantity.isNegative() &&
      held.abs().gte(quantity.abs()),
  );
  const owner = owners[0];
  return owners.length === 1 && owner
    ? [{ lifecycleId: owner[0], quantity: close.quantity }]
    : undefined;
}

/** Keep exact identity and the existing unique execution/role fallback. */
function allocationResolver(allocations: readonly Allocation[]) {
  const exact = new Map<string, Allocation>();
  const byExecution = new Map<string, Allocation[]>();
  for (const a of allocations) {
    const key = refKey(a);
    if (!exact.has(key)) exact.set(key, a);
    const fallback = JSON.stringify([a.executionKey, a.role]);
    const rows = byExecution.get(fallback) ?? [];
    rows.push(a);
    byExecution.set(fallback, rows);
  }
  return (ref: AllocationRef) => {
    const match = exact.get(refKey(ref));
    if (match) return match;
    const rows = byExecution.get(JSON.stringify([ref.executionKey, ref.role]));
    return rows?.length === 1 ? rows[0] : undefined;
  };
}
export function projectLifecycles(
  ledger: LedgerSnapshot,
  projection: Projection,
  decisions: readonly Decision[],
  resolveId: (a: LifecycleAnchor) => string = lifecycleId,
  originProjection?: Projection,
  retainedAnchors: readonly RetainedLifecycleAnchor[] = [],
  decisionHistory: readonly Decision[] = decisions,
): LifecycleProjection {
  const inputs = {
    ledger,
    projection,
    decisions,
    resolveId,
    originProjection,
    retainedAnchors,
    decisionHistory,
  };
  const rejected = new Map<string, Decision>();
  let stock: ConfirmedStock | undefined;
  for (;;) {
    const result = projectWithStockAssignments(inputs, rejected, stock);
    if ("rejectedMembershipDecision" in result) {
      const decision = result.rejectedMembershipDecision;
      rejected.set(decision.id, decision);
      stock = undefined;
    } else if ("confirmedStock" in result) {
      stock = result.confirmedStock;
    } else return result;
  }
}

type LifecycleInputs = {
  ledger: LedgerSnapshot;
  projection: Projection;
  decisions: readonly Decision[];
  resolveId: (a: LifecycleAnchor) => string;
  decisionHistory: readonly Decision[];
  originProjection: Projection | undefined;
  retainedAnchors: readonly RetainedLifecycleAnchor[];
};
type StockAssignments = Map<
  string,
  Array<{ lifecycleId: string; quantity: string }>
>;
type ConfirmedStock = {
  assignments: StockAssignments;
  decisionIds: Set<string>;
};
function projectWithStockAssignments(
  inputs: LifecycleInputs,
  excluded: ReadonlyMap<string, Decision>,
  stock?: ConfirmedStock,
):
  | LifecycleProjection
  | { rejectedMembershipDecision: Decision }
  | { confirmedStock: ConfirmedStock } {
  const { ledger, resolveId, originProjection, retainedAnchors } = inputs;
  let { projection, decisions } = inputs;
  if (excluded.size) decisions = decisions.filter((d) => !excluded.has(d.id));
  const retained = new Map(
    retainedAnchors.map((anchor, rank) => [
      JSON.stringify([anchor.account, anchor.openingExecutionKey]),
      { id: anchor.id, rank },
    ]),
  );
  const finalProjection = projection;
  projection = originProjection ?? projection;
  const resolveSource = allocationResolver(projection.allocations);
  const sourceRef = (
    ref: import("../../shared/lifecycles.js").AllocationRef,
  ) => {
    const a = resolveSource(ref);
    return a
      ? { strategyId: a.strategyId, executionKey: a.executionKey, role: a.role }
      : ref;
  };
  if (originProjection)
    decisions = decisions.map((d) => {
      const payload = structuredClone(d.payload);
      if (d.kind === "lifecycle_attachment" && payload.opening)
        payload.opening = sourceRef(
          payload.opening as import("../../shared/lifecycles.js").AllocationRef,
        );
      if (d.kind === "lifecycle_attachment_rejection" && payload.callOpening)
        payload.callOpening = sourceRef(
          payload.callOpening as import("../../shared/lifecycles.js").AllocationRef,
        );
      if (d.kind === "lifecycle_membership") {
        const p = LifecycleMembershipPayloadSchema.safeParse(payload);
        if (p.success)
          payload.assignments = p.data.assignments.map((a) => ({
            ...a,
            allocation: sourceRef(a.allocation),
          }));
      }
      return { ...d, payload };
    });
  const exec = new Map(ledger.executions.map((e) => [e.key, e]));
  const hasMerges =
    originProjection &&
    inputs.decisionHistory.some((d) => d.kind === "group_merge");
  let mergedId = (id: string) => id;
  const originScopes = new Map<
    string,
    { id: string; account: string; currency: string }
  >();
  if (hasMerges) {
    for (const a of projection.allocations) {
      const e = exec.get(a.executionKey);
      if (e && !originScopes.has(a.strategyId))
        originScopes.set(a.strategyId, {
          id: a.strategyId,
          account: e.account,
          currency: e.currency,
        });
    }
    mergedId = presentationMergeResolver(
      originScopes,
      [...decisions].sort(
        (a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id),
      ),
    );
  }
  const draft: LifecycleProjection = {
    version: 1,
    lifecycles: [],
    members: [],
    campaigns: [],
    suggestions: [],
    issues: [],
    valuations: [],
  };
  const roots = new Map<string, string>();
  const aliases = new Map<string, string>();
  const allocationsByStrategy = groupBy(
    projection.allocations,
    (a) => a.strategyId,
  );
  // Older builds gave an unmatched close its own lifecycle. Once grouping
  // can split the exit across orders, keep that identity only for orders
  // whose entire opening inventory was explicitly assigned to that close.
  const membershipTargets = new Map<string, string>();
  for (const d of decisions) {
    if (d.kind !== "lifecycle_membership") continue;
    const parsed = LifecycleMembershipPayloadSchema.safeParse(d.payload);
    if (!parsed.success) continue;
    for (const a of parsed.data.assignments) {
      const source = resolveSource(a.allocation);
      if (
        source &&
        source.role === "open" &&
        new Decimal(a.quantity).eq(source.quantity)
      )
        membershipTargets.set(refKey(source), a.lifecycleId);
    }
  }
  const retainedExit = (rows: Allocation[]) => {
    if (!membershipTargets.size || rows.length < 2) return;
    const close = rows.find((a) => a.role === "close");
    const exit = close && exec.get(close.executionKey);
    if (!exit || !close) return;
    const owner = retained.get(JSON.stringify([exit.account, exit.key]));
    if (
      owner &&
      rows.every(
        (a) =>
          a === close ||
          (a.role === "open" &&
            membershipTargets.get(refKey(a)) === owner.id &&
            exec.get(a.executionKey)?.instrument.key === exit.instrument.key),
      ) &&
      new Decimal(sum(rows.map((a) => a.quantity))).isZero()
    )
      return exit;
  };
  const lifecycleIds = new Set<string>();
  for (const s of projection.strategies) {
    const rows = allocationsByStrategy.get(s.id) ?? [];
    const opening = [...rows].sort((a, b) => {
      const x = exec.get(a.executionKey),
        y = exec.get(b.executionKey);
      return (
        (a.role === "open" ? 0 : 1) - (b.role === "open" ? 0 : 1) ||
        ((x
          ? retained.get(JSON.stringify([x.account, x.key]))?.rank
          : undefined) ?? Number.MAX_SAFE_INTEGER) -
          ((y
            ? retained.get(JSON.stringify([y.account, y.key]))?.rank
            : undefined) ?? Number.MAX_SAFE_INTEGER) ||
        (x && y ? (compareLifecycleTime(x, y) ?? 0) : 0) ||
        (x?.date ?? "").localeCompare(y?.date ?? "") ||
        a.executionKey.localeCompare(b.executionKey)
      );
    })[0];
    const e = retainedExit(rows) ?? (opening && exec.get(opening.executionKey));
    if (!e) continue;
    const id =
      retained.get(JSON.stringify([e.account, e.key]))?.id ??
      resolveId({ account: e.account, openingExecutionKey: e.key });
    roots.set(s.id, id);
    const underlyingKeys = new Set(
      rows
        .map((a) => exec.get(a.executionKey))
        .filter((e): e is Execution => !!e)
        .map((e) => underlyingSymbol(e.instrument)),
    );
    if (!lifecycleIds.has(id)) {
      lifecycleIds.add(id);
      draft.lifecycles.push({
        ...s,
        id,
        originOpeningExecutionKey: e.key,
        account: e.account,
        underlyingKey:
          underlyingKeys.size === 1
            ? `value:${[...underlyingKeys][0]}`
            : "__multi__",
        originStrategyType: s.type,
        stage: "options",
        campaignId: null,
        coveredShares: "0",
        uncoveredShares: "0",
        componentIds: [s.id],
        positions: [],
        cashflow: null,
        brokerPnl: null,
        reconstructedPnl: null,
      });
    }
    for (const a of rows)
      draft.members.push(
        ...partition(
          a,
          [{ lifecycleId: id, quantity: a.quantity }],
          exec.get(a.executionKey)?.sources ?? [],
        ),
      );
  }
  // Retained event links move only the evidenced opening, preserving other lots
  // in the same stock component. Later closes follow a unique compatible owner.
  const changedStockStrategies = new Set<string>();
  const ownedStockCloses = new Set<string>();
  const acquiredOptionEvents = new Set<string>();
  const explicitCloseRefs = new Set(
    decisions
      .filter((d) => d.kind === "lifecycle_membership")
      .flatMap((d) => {
        const p = LifecycleMembershipPayloadSchema.safeParse(d.payload);
        return p.success
          ? p.data.assignments.map((t) => refKey(t.allocation))
          : [];
      }),
  );
  for (const link of projection.links.filter((l) =>
    ["assignment", "exercise", "roll"].includes(l.type),
  )) {
    const from = roots.get(link.from),
      to = roots.get(link.to);
    if (!from || !to || from === to) continue;
    const source = draft.lifecycles.find((l) => l.id === from),
      target = draft.lifecycles.find((l) => l.id === to);
    if (
      !source ||
      !target ||
      source.account !== target.account ||
      source.currency !== target.currency ||
      source.underlyingKey !== target.underlyingKey
    )
      continue;
    const optionEvents = projection.allocations
      .filter((a) => a.strategyId === link.from)
      .map((a) => exec.get(a.executionKey))
      .filter(
        (e): e is Execution =>
          !!e &&
          (e.event === "assignment" ||
            e.event === "exercise" ||
            link.sources.some((s) =>
              e.sources.some(
                (t) => s.importId === t.importId && s.rowNumber === t.rowNumber,
              ),
            )),
      );
    const candidates = draft.members
      .filter(
        (m) =>
          m.allocation.strategyId === link.to && m.allocation.role === "open",
      )
      .filter((m) => {
        const e = exec.get(m.allocation.executionKey);
        if (!e) return false;
        if (link.type === "roll") return true;
        if (e.instrument.assetClass !== "STK") return false;
        if (
          link.sources.some((s) =>
            e.sources.some(
              (t) => s.importId === t.importId && s.rowNumber === t.rowNumber,
            ),
          )
        )
          return true;
        const action = e.brokerIds.PositionActionID;
        if (action)
          return optionEvents.some(
            (o) => o.brokerIds.PositionActionID === action,
          );
        return (
          (e.event === "assignment" || e.event === "exercise") &&
          optionEvents.some((o) => o.date === e.date)
        );
      });
    for (const m of candidates) m.lifecycleId = from;
    if (
      link.type !== "roll" &&
      candidates.some((m) => {
        const e = exec.get(m.allocation.executionKey);
        return e && new Decimal(m.quantity).eq(e.quantity);
      })
    ) {
      for (const option of optionEvents) {
        if (
          link.sources.some((s) =>
            option.sources.some(
              (t) => s.importId === t.importId && s.rowNumber === t.rowNumber,
            ),
          ) &&
          projection.allocations.some(
            (a) =>
              a.strategyId === link.from &&
              a.role === "close" &&
              a.executionKey === option.key &&
              new Decimal(a.quantity).eq(option.quantity),
          )
        )
          acquiredOptionEvents.add(option.key);
      }
    }
    if (candidates.length || link.type !== "roll")
      changedStockStrategies.add(link.to);
    if (link.type === "roll" && candidates.length) {
      for (const m of draft.members)
        if (m.lifecycleId === to) m.lifecycleId = from;
      aliases.set(to, from);
      for (const [k, v] of roots) if (v === to) roots.set(k, from);
    }
  }
  const callTargets = connectedCallTargets(decisions);
  // Lifecycles whose share ownership follows the user's pairing, not IBKR's
  // FIFO tax lot; their broker P&L is split differently by design.
  const taxLotNotes = new Set<string>();
  for (const strategyId of changedStockStrategies) {
    const rows = projection.allocations
      .filter((a) => a.strategyId === strategyId)
      .sort((a, b) => {
        const x = exec.get(a.executionKey),
          y = exec.get(b.executionKey);
        return (
          (x && y ? (compareLifecycleTime(x, y) ?? 0) : 0) ||
          (a.role === "open" ? 0 : 1) - (b.role === "open" ? 0 : 1) ||
          a.executionKey.localeCompare(b.executionKey)
        );
      });
    const inventory = new Map<string, Map<string, Decimal>>();
    const openings = new Map<string, StockLotHolding[]>();
    for (const a of rows) {
      const e = exec.get(a.executionKey);
      if (!e) continue;
      const book =
        inventory.get(e.instrument.key) ?? new Map<string, Decimal>();
      inventory.set(e.instrument.key, book);
      let pieces = draft.members.filter(
        (m) => refKey(m.allocation) === refKey(a),
      );
      const confirmed = stock?.assignments.get(refKey(a));
      const explicit = explicitCloseRefs.has(refKey(a));
      const reported =
        a.role === "close" && (confirmed || !explicit)
          ? consumeReportedStockLots(a, openings, book, confirmed)
          : undefined;
      if (confirmed) {
        pieces = partition(a, confirmed, e.sources);
        draft.members = draft.members.filter(
          (m) => refKey(m.allocation) !== refKey(a),
        );
        draft.members.push(...pieces);
        if (
          a.role === "close" &&
          confirmed.every((t) => {
            const held = book.get(t.lifecycleId);
            const q = new Decimal(t.quantity);
            return (
              held &&
              held.isNegative() !== q.isNegative() &&
              held.abs().gte(q.abs())
            );
          })
        )
          ownedStockCloses.add(refKey(a));
      } else if (a.role === "close") {
        // An explicit partition is replayed below. Before replay, only a
        // uniquely compatible holder can establish a delivery link for it.
        const targets = explicit
          ? uniqueStockOwner(book, a)
          : a.reportedLots?.length
            ? reported?.targets
            : fifoTargets(book, a);
        if (targets) {
          ownedStockCloses.add(refKey(a));
          pieces = fifoLotPnl(
            partition(a, targets, e.sources),
            a.brokerPnl,
            draft.members,
            exec,
            e,
            reported?.openingCash,
          );
          draft.members = draft.members.filter(
            (m) => refKey(m.allocation) !== refKey(a),
          );
          draft.members.push(...pieces);
        } else if (!explicit) {
          draft.issues.push({
            key: `lifecycle:stock-close:${refKey(a)}`,
            code: "LIFECYCLE_STOCK_CLOSE_AMBIGUOUS",
            sources: e.sources,
            severity: "warning",
          });
          for (const id of book.keys()) {
            const l = draft.lifecycles.find((l) => l.id === id);
            if (l) l.reasons.push("LIFECYCLE_STOCK_CLOSE_AMBIGUOUS");
          }
        }
      }
      if (a.role === "open") {
        openings.set(
          a.executionKey,
          pieces.map((opening) => ({
            opening,
            remaining: new Decimal(opening.quantity).abs(),
          })),
        );
      }
      for (const m of pieces) {
        const held = (book.get(m.lifecycleId) ?? new Decimal(0)).plus(
          m.quantity,
        );
        // Re-acquired shares re-enter at the back of the FIFO queue.
        if (held.isZero()) book.delete(m.lifecycleId);
        else book.set(m.lifecycleId, held);
      }
    }
  }
  const pendingMerges = new Map<
    string,
    Array<{ to: string; optionKeys: string[] }>
  >();
  // The user's covered-call pairing decides share ownership over IBKR's FIFO
  // lot, before assigned calls join the owner of the shares they delivered.
  for (const id of applyConnectedLotOwnership(
    draft.members,
    projection,
    exec,
    callTargets,
  ))
    taxLotNotes.add(id);
  // An exercised option can dispose of stock already owned by another option
  // lifecycle. Join the closed option cycle to that proven stock owner; moving
  // only the stock disposal would separate it from the acquisition it closes.
  for (const link of projection.links.filter((l) =>
    ["assignment", "exercise"].includes(l.type),
  )) {
    const from = roots.get(link.from);
    if (!from) continue;
    const referenced = (e: Execution) =>
      link.sources.some((s) =>
        e.sources.some(
          (t) => s.importId === t.importId && s.rowNumber === t.rowNumber,
        ),
      );
    const stockCloses = projection.allocations.filter((a) => {
      const e = exec.get(a.executionKey);
      return (
        a.strategyId === link.to &&
        a.role === "close" &&
        e?.instrument.assetClass === "STK" &&
        referenced(e)
      );
    });
    if (stockCloses.length !== 1) continue;
    const close = stockCloses[0];
    if (!close || !ownedStockCloses.has(refKey(close))) continue;
    const owners = draft.members.filter(
      (m) => refKey(m.allocation) === refKey(close),
    );
    const ownerIds = new Set(owners.map((m) => m.lifecycleId));
    if (
      ownerIds.size !== 1 ||
      !new Decimal(sum(owners.map((m) => m.quantity))).eq(close.quantity)
    )
      continue;
    const to = owners[0]?.lifecycleId;
    if (!to || from === to) continue;
    const source = draft.lifecycles.find((l) => l.id === from);
    const target = draft.lifecycles.find((l) => l.id === to);
    if (
      !source ||
      !target ||
      source.account !== target.account ||
      source.currency !== target.currency ||
      source.underlyingKey !== target.underlyingKey
    )
      continue;
    const members = draft.members.filter((m) => m.lifecycleId === from);
    const balances = new Map<string, Decimal>();
    for (const m of members) {
      const e = exec.get(m.allocation.executionKey);
      if (e)
        balances.set(
          e.instrument.key,
          (balances.get(e.instrument.key) ?? new Decimal(0)).plus(m.quantity),
        );
    }
    if (!members.length || [...balances.values()].some((q) => !q.isZero()))
      continue;
    const optionCloses = members.filter((m) => {
      const e = exec.get(m.allocation.executionKey);
      return (
        m.allocation.strategyId === link.from &&
        m.allocation.role === "close" &&
        e?.instrument.assetClass === "OPT" &&
        referenced(e)
      );
    });
    if (
      !optionCloses.length ||
      optionCloses.some((m) => {
        const e = exec.get(m.allocation.executionKey);
        const slices = draft.members.filter(
          (s) =>
            s.allocation.executionKey === m.allocation.executionKey &&
            s.allocation.role === "close",
        );
        return (
          !e ||
          slices.some((s) => s.lifecycleId !== from) ||
          !new Decimal(sum(slices.map((s) => s.quantity))).eq(e.quantity)
        );
      })
    )
      continue;
    const merges = pendingMerges.get(from) ?? [];
    merges.push({
      to,
      optionKeys: optionCloses.map((m) => m.allocation.executionKey),
    });
    pendingMerges.set(from, merges);
  }
  // Validate all exercise destinations before moving any whole lifecycle.
  // A shared option opening may serve independent stock owners; that needs
  // explicit quantity membership instead of merging those owners together.
  const approvedMerges: Array<{ from: string; to: string }> = [];
  for (const [originalFrom, merges] of pendingMerges) {
    const from = resolveLifecycleAlias(originalFrom, aliases);
    const members = draft.members.filter((m) => m.lifecycleId === from);
    const destinations = new Set(
      merges.map((m) => resolveLifecycleAlias(m.to, aliases)),
    );
    const covered = new Set(merges.flatMap((m) => m.optionKeys));
    const missingEvent = members.some((m) => {
      const e = exec.get(m.allocation.executionKey);
      return (
        m.allocation.role === "close" &&
        e?.instrument.assetClass === "OPT" &&
        ["assignment", "exercise"].includes(e.event) &&
        !covered.has(e.key) &&
        !acquiredOptionEvents.has(e.key)
      );
    });
    const source = draft.lifecycles.find((l) => l.id === from);
    if (destinations.size !== 1 || missingEvent) {
      // Explicit source partitions are applied below; let their resulting
      // exposure validation decide eligibility when all closes are corrected.
      const corrected = members
        .filter((m) => m.allocation.role === "close")
        .every((m) => explicitCloseRefs.has(refKey(m.allocation)));
      if (!corrected && source) {
        source.reasons.push("LIFECYCLE_OPTION_CLOSE_AMBIGUOUS");
        draft.issues.push({
          key: `lifecycle:option-close:${from}`,
          code: "LIFECYCLE_OPTION_CLOSE_AMBIGUOUS",
          sources: members.flatMap((m) => m.sources),
          severity: "warning",
        });
      }
      continue;
    }
    const to = [...destinations][0];
    if (!to || from === to) continue;
    approvedMerges.push({ from, to });
  }
  // Coverage was checked against the original sources, before upstream joins
  // add their already validated events to a downstream source.
  for (const merge of approvedMerges) {
    const from = resolveLifecycleAlias(merge.from, aliases);
    const to = resolveLifecycleAlias(merge.to, aliases);
    if (from === to) continue;
    const source = draft.lifecycles.find((l) => l.id === from);
    const target = draft.lifecycles.find((l) => l.id === to);
    if (!source || !target) continue;
    for (const m of draft.members)
      if (m.lifecycleId === from) m.lifecycleId = to;
    target.reasons = [...new Set([...target.reasons, ...source.reasons])];
    aliases.set(from, to);
    for (const [key, id] of roots) if (id === from) roots.set(key, to);
  }
  if (hasMerges) {
    decisions = replayMergedMembership(
      decisions,
      inputs.decisionHistory,
      originScopes,
      projection.allocations,
      draft.members,
    );
  }
  const redirected = redirectLifecycleDecisions(decisions, aliases);
  decisions = redirected.decisions;
  for (const conflict of redirected.conflicts) {
    const lifecycle = draft.lifecycles.find(
      (l) => l.id === conflict.lifecycleId,
    );
    lifecycle?.reasons.push("LIFECYCLE_CAMPAIGN_CONFLICT");
    draft.issues.push({
      key: `lifecycle:campaign-conflict:${conflict.lifecycleId}`,
      code: "LIFECYCLE_CAMPAIGN_CONFLICT",
      sources: conflict.sources,
      severity: "warning",
    });
  }
  let candidateFailure: unknown;
  applyMembershipChanges(ledger, projection, draft, decisions, (error) => {
    candidateFailure = error;
  });
  const decisionIds = new Set<string>();
  const confirmed: StockAssignments = new Map();
  const rejected = new Set(draft.issues.map((issue) => issue.key));
  const failed: Decision[] = [];
  for (const decision of decisions) {
    if (
      decision.kind !== "lifecycle_membership" &&
      decision.kind !== "lifecycle_attachment"
    )
      continue;
    // Both decision types can pair a sale before replay. Memberships can
    // also suppress inferred closes even when they contain only option refs.
    if (rejected.has(`lifecycle:decision:${decision.id}`)) {
      failed.push(decision);
      continue;
    }
    if (decision.kind !== "lifecycle_membership") continue;
    const payload = LifecycleMembershipPayloadSchema.safeParse(
      decision.payload,
    );
    if (!payload.success) continue;
    for (const [key, assignments] of groupBy(payload.data.assignments, (a) =>
      refKey(a.allocation),
    )) {
      const ref = assignments[0]?.allocation;
      if (
        !ref ||
        !changedStockStrategies.has(ref.strategyId) ||
        exec.get(ref.executionKey)?.instrument.assetClass !== "STK"
      )
        continue;
      decisionIds.add(decision.id);
      confirmed.set(key, assignments);
    }
  }
  // Each retry either adds a newly validated partition to the book or removes
  // a failed decision from the build. A removed correction can change the
  // eligibility of later ones, so recheck those before excluding another.
  failed.sort((a, b) => a.sequence - b.sequence);
  const lostConfirmation = failed.some((d) => stock?.decisionIds.has(d.id));
  const gainedConfirmation = [...decisionIds].some(
    (id) => !stock?.decisionIds.has(id),
  );
  if (!lostConfirmation && gainedConfirmation)
    return { confirmedStock: { assignments: confirmed, decisionIds } };
  const firstRejected = failed[0];
  if (firstRejected && firstRejected.id !== "__validate__")
    return { rejectedMembershipDecision: firstRejected };
  if (candidateFailure) throw candidateFailure;
  for (const d of excluded.values()) markUnresolvedDecision(draft, d);
  recomputeLifecycles(ledger, projection, draft, explicitCloseRefs);
  for (const c of draft.campaigns)
    c.lifecycleIds = draft.lifecycles
      .filter((l) => l.campaignId === c.id)
      .map((l) => l.id);
  const confirmedOpenings = new Set(
    decisions.flatMap((d) => {
      if (
        draft.issues.some((issue) => issue.key === `lifecycle:decision:${d.id}`)
      )
        return [];
      if (d.kind === "lifecycle_attachment") {
        const result = LifecycleAttachmentPayloadSchema.safeParse(d.payload);
        return result.success ? [refKey(result.data.opening)] : [];
      }
      if (d.kind === "lifecycle_membership") {
        const result = LifecycleMembershipPayloadSchema.safeParse(d.payload);
        return result.success
          ? result.data.assignments
              .filter((a) => a.allocation.role === "open")
              .map((a) => refKey(a.allocation))
          : [];
      }
      return [];
    }),
  );
  // Suggestions carry no ownership until confirmed. Existing positions at call
  // opening are measured chronologically, including reservations by attached calls.
  const membersByAllocation = indexMembersByAllocation(draft.members);
  const available = shareAvailability(ledger, draft);
  const unreserved = shareAvailability(ledger, draft, false);
  for (const a of projection.allocations) {
    const e = exec.get(a.executionKey);
    if (
      !e ||
      a.role !== "open" ||
      e.instrument.putCall !== "C" ||
      !new Decimal(a.quantity).lt(0)
    )
      continue;
    if (confirmedOpenings.has(refKey(a))) continue;
    const owners = (membersByAllocation.get(refKey(a)) ?? []).map(
      (m) => m.lifecycleId,
    );
    const rejected = decisions.some(
      (d) =>
        d.kind === "lifecycle_attachment_rejection" &&
        d.payload.callOpening !== null &&
        typeof d.payload.callOpening === "object" &&
        refKey(
          d.payload
            .callOpening as import("../../shared/lifecycles.js").AllocationRef,
        ) === refKey(a),
    );
    if (rejected) continue;
    const stockContracts = new Set(
      ledger.executions
        .filter(
          (row) =>
            row.account === e.account &&
            row.currency === e.currency &&
            row.instrument.assetClass === "STK" &&
            underlyingSymbol(row.instrument) === underlyingSymbol(e.instrument),
        )
        .map((row) => row.instrument.conid ?? row.instrument.key),
    );
    if (stockContracts.size > 1) continue;
    const capacities = new Map<string, Decimal>();
    const sharesAtOpening = (id: string) => {
      let shares = capacities.get(id);
      if (shares === undefined) {
        shares = available(id, e);
        capacities.set(id, shares);
      }
      return shares;
    };
    const matchingLifecycles = draft.lifecycles.filter(
      (l) =>
        !owners.includes(l.id) &&
        l.account === e.account &&
        l.currency === e.currency &&
        l.underlyingKey === `value:${underlyingSymbol(e.instrument)}`,
    );
    const multiplier = new Decimal(e.instrument.multiplier ?? "0");
    if (!multiplier.gt(0)) continue;
    const candidates = matchingLifecycles.filter((l) =>
      sharesAtOpening(l.id).gte(multiplier),
    );
    const insufficientCoverage =
      !candidates.length ||
      candidates
        .reduce(
          (total, l) =>
            total.plus(
              sharesAtOpening(l.id)
                .div(e.instrument.multiplier ?? "1")
                .floor(),
            ),
          new Decimal(0),
        )
        .lt(new Decimal(a.quantity).abs());
    // A confirmed call can reserve shares that previously made another call
    // reviewable. Keep that call pending until the user explicitly resolves it.
    const blockedByReservations =
      insufficientCoverage &&
      matchingLifecycles
        .reduce(
          (total, l) => total.plus(unreserved(l.id, e).div(multiplier).floor()),
          new Decimal(0),
        )
        .gte(new Decimal(a.quantity).abs());
    if (insufficientCoverage && !blockedByReservations) continue;
    draft.suggestions.push({
      id: `call:${a.strategyId}:${e.key}`,
      callOpening: {
        strategyId: a.strategyId,
        executionKey: a.executionKey,
        role: a.role,
      },
      quantity: a.quantity,
      candidateLifecycleIds: insufficientCoverage
        ? []
        : candidates.map((l) => l.id).sort(),
      sources: e.sources,
      reasons: blockedByReservations
        ? ["CONFIRM_COVERED_CALL", "SHARES_RESERVED_BY_OTHER_CALLS"]
        : ["CONFIRM_COVERED_CALL"],
    });
    draft.issues.push({
      key: `lifecycle:call:${a.strategyId}:${e.key}`,
      code: "PENDING_CALL_ATTACHMENT",
      sources: e.sources,
      severity: "warning",
    });
    for (const l of draft.lifecycles.filter(
      (l) => owners.includes(l.id) || candidates.some((c) => c.id === l.id),
    )) {
      l.reasons = [...new Set([...l.reasons, "PENDING_CALL_ATTACHMENT"])];
      l.status = "unresolved";
      l.complete = false;
      l.closeDate = null;
    }
  }
  if (originProjection) {
    const resolveFinal = allocationResolver(finalProjection.allocations);
    const finalRef = (
      ref: import("../../shared/lifecycles.js").AllocationRef,
    ) => {
      const a = resolveFinal({ ...ref, strategyId: mergedId(ref.strategyId) });
      if (!a)
        throw new Error(
          "Cannot resolve lifecycle source allocation after presentation grouping.",
        );
      return {
        strategyId: a.strategyId,
        executionKey: a.executionKey,
        role: a.role,
      };
    };
    draft.members = draft.members.map((m) => ({
      ...m,
      allocation: finalRef(m.allocation),
    }));
    draft.suggestions = draft.suggestions.map((s) => ({
      ...s,
      callOpening: finalRef(s.callOpening),
    }));
    // Presentation merges may combine two source slices. Repartition final
    // authoritative allocation amounts and coalesce identical owner references.
    const finalMembers = indexMembersByAllocation(draft.members);
    draft.members = finalProjection.allocations.flatMap((a) => {
      const rows = finalMembers.get(refKey(a)) ?? [];
      const byOwner = groupBy(rows, (m) => m.lifecycleId);
      const parts = partition(
        a,
        [...byOwner].map(([lifecycleId, members]) => ({
          lifecycleId,
          quantity: sum(members.map((m) => m.quantity)),
        })),
        exec.get(a.executionKey)?.sources ?? [],
      );
      // Accounting may first supply broker P&L on the final projection. In
      // that case use its apportioned amounts. Otherwise keep the evidence
      // for each owner, including FIFO lot basis, across presentation merges.
      if (
        byOwner.size === 1 ||
        a.brokerPnl === null ||
        rows.some((m) => m.brokerPnl === null) ||
        !new Decimal(sum(rows.map((m) => m.brokerPnl ?? "0"))).eq(a.brokerPnl)
      )
        return parts;
      return parts.map((part) => {
        const members = byOwner.get(part.lifecycleId) ?? [];
        const estimated = a.pnlEstimated || members.some((m) => m.estimated);
        const basis = members.some(
          (m) => m.pnlAttribution === "basis-reconciled",
        );
        return {
          ...part,
          brokerPnl: sum(members.map((m) => m.brokerPnl ?? "0")),
          estimated,
          pnlAttribution: estimated
            ? ("estimated" as const)
            : basis
              ? ("basis-reconciled" as const)
              : a.pnlAttribution,
        };
      });
    });
    const membersByLifecycle = groupBy(draft.members, (m) => m.lifecycleId);
    for (const l of draft.lifecycles)
      l.componentIds = [
        ...new Set(
          (membersByLifecycle.get(l.id) ?? []).map(
            (m) => m.allocation.strategyId,
          ),
        ),
      ];
  }
  const finalId = (id: string) => {
    let current = id;
    for (let hops = 0; hops < 64 && aliases.has(current); hops++)
      current = aliases.get(current) ?? current;
    return current;
  };
  const noted = new Set([...taxLotNotes].map(finalId));
  for (const l of draft.lifecycles)
    if (noted.has(l.id))
      l.reasons = [...new Set([...l.reasons, "IBKR_TAX_LOT_DIFFERS"])];
  draft.issues.sort((a, b) => a.key.localeCompare(b.key));
  return draft;
}
