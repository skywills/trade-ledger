import { validDay } from "../../shared/analytics.js";
import type {
  Allocation,
  Execution,
  Instrument,
  SourceRef,
  Strategy,
} from "../../shared/domain.js";
import {
  contractsLabel,
  type RollChain,
  type RollContract,
  type RollHop,
  type RollStep,
} from "../../shared/rolls.js";
import { underlyingSymbol } from "../../shared/symbols.js";
import { Money, sum } from "./performance.js";
import {
  type OrderedComponent,
  orderRollGraph,
  type RollEdge,
} from "./roll-chain-graph.js";
import type { AnalyticsSnapshot } from "./snapshot.js";

const MS_PER_DAY = 86_400_000;

interface Index {
  strategies: Map<string, Strategy>;
  executionBySource: Map<string, Execution>;
  executionByKey: Map<string, Execution>;
  instruments: Map<string, Instrument>;
  allocationsByExecution: Map<string, Allocation[]>;
  allocationsByStrategy: Map<string, Allocation[]>;
}

const sourceKey = (source: SourceRef) =>
  JSON.stringify([source.importId, source.rowNumber]);

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const rows = map.get(key);
  if (rows) rows.push(value);
  else map.set(key, [value]);
}

function indexSnapshot(snapshot: AnalyticsSnapshot): Index {
  const executions = snapshot.ledger?.executions ?? [];
  const allocationsByExecution = new Map<string, Allocation[]>();
  const allocationsByStrategy = new Map<string, Allocation[]>();
  for (const allocation of snapshot.projection?.allocations ?? []) {
    pushTo(allocationsByExecution, allocation.executionKey, allocation);
    pushTo(allocationsByStrategy, allocation.strategyId, allocation);
  }
  return {
    strategies: new Map(
      (snapshot.projection?.strategies ?? []).map((s) => [s.id, s]),
    ),
    executionBySource: new Map(
      executions.flatMap((e) => e.sources.map((s) => [sourceKey(s), e])),
    ),
    executionByKey: new Map(executions.map((e) => [e.key, e])),
    instruments: new Map(
      executions.map((e) => [e.instrument.key, e.instrument]),
    ),
    allocationsByExecution,
    allocationsByStrategy,
  };
}

function toContract(instrument: Instrument): RollContract {
  return {
    instrumentKey: instrument.key,
    underlying: underlyingSymbol(instrument),
    expiry: instrument.expiry,
    strike: instrument.strike,
    putCall: instrument.putCall,
  };
}

function distinctContracts(executions: readonly Execution[]): RollContract[] {
  const byKey = new Map(
    executions.map((e) => [e.instrument.key, toContract(e.instrument)]),
  );
  return [...byKey.values()].sort((a, b) =>
    a.instrumentKey.localeCompare(b.instrumentKey),
  );
}

function single<T>(values: readonly (T | null)[]): T | null {
  const unique = [...new Set(values)];
  const only = unique[0];
  return unique.length === 1 && only !== undefined ? only : null;
}

function daysBetween(
  from: readonly RollContract[],
  to: readonly RollContract[],
): number | null {
  const start = single(from.map((c) => c.expiry));
  const end = single(to.map((c) => c.expiry));
  if (!start || !end || !validDay(start) || !validDay(end)) return null;
  return Math.round((Date.parse(end) - Date.parse(start)) / MS_PER_DAY);
}

function strikeMove(
  from: readonly RollContract[],
  to: readonly RollContract[],
): string | null {
  const [a, b] = [from[0]?.strike, to[0]?.strike];
  if (from.length !== 1 || to.length !== 1 || !a || !b) return null;
  return new Money(b).minus(a).toFixed();
}

function orderOf(execution: Execution): string | null {
  const id =
    execution.brokerIds.BrokerageOrderID ?? execution.brokerIds.IBOrderID;
  return id === undefined
    ? null
    : JSON.stringify([execution.account, execution.currency, id]);
}

function hopKind(executions: readonly Execution[]): RollHop["kind"] {
  if (executions.length === 0) return "unknown";
  return single(executions.map(orderOf)) === null ? "legged" : "same-order";
}

function boundary(dates: readonly string[], pick: "min" | "max") {
  const sorted = [...dates].sort();
  return (pick === "min" ? sorted[0] : sorted[sorted.length - 1]) ?? null;
}

interface PricedSide {
  allocations: Allocation[];
  executions: Execution[];
}

/** The slices of the named fills that `strategyId` holds in the given role. */
function side(
  index: Index,
  named: readonly Execution[],
  strategyId: string,
  role: "open" | "close",
): PricedSide {
  const allocations = named.flatMap((execution) =>
    (index.allocationsByExecution.get(execution.key) ?? []).filter(
      (a) => a.strategyId === strategyId && a.role === role,
    ),
  );
  const keys = new Set(allocations.map((a) => a.executionKey));
  return { allocations, executions: named.filter((e) => keys.has(e.key)) };
}

type UnpricedHop = Omit<RollHop, "runningNet" | "runningPremium">;
interface HopDraft {
  hop: UnpricedHop;
  allocations: Allocation[];
}

function draftHop(index: Index, edge: RollEdge<SourceRef[]>): HopDraft {
  const named = [
    ...new Set(
      edge.data.flatMap((s) => index.executionBySource.get(sourceKey(s)) ?? []),
    ),
  ];
  const closing = side(index, named, edge.from, "close");
  const opening = side(index, named, edge.to, "open");
  const closeCash = sum(closing.allocations.map((a) => a.netCash));
  const openCash = sum(opening.allocations.map((a) => a.netCash));
  const fromContracts = distinctContracts(closing.executions);
  const toContracts = distinctContracts(opening.executions);
  return {
    allocations: [...closing.allocations, ...opening.allocations],
    hop: {
      from: edge.from,
      to: edge.to,
      date:
        boundary(
          opening.executions.map((e) => e.date),
          "min",
        ) ??
        boundary(
          closing.executions.map((e) => e.date),
          "max",
        ),
      kind: hopKind(named),
      fromContracts,
      toContracts,
      closeCash,
      openCash,
      netCash:
        closeCash === null || openCash === null
          ? null
          : sum([closeCash, openCash]),
      daysExtended: daysBetween(fromContracts, toContracts),
      strikeMoved: strikeMove(fromContracts, toContracts),
    },
  };
}

/**
 * Running roll net per hop. A fill shared by two hops (one close rolled into
 * two opens) is counted once, so the chain total never double counts it.
 */
function withRunningTotals(
  drafts: readonly HopDraft[],
  originalCredit: string | null,
): RollHop[] {
  const counted = new Set<string>();
  let running = new Money(0);
  return drafts.map(({ hop, allocations }) => {
    if (hop.netCash === null)
      return { ...hop, runningNet: null, runningPremium: null };
    for (const a of allocations) {
      const key = JSON.stringify([a.strategyId, a.executionKey, a.role]);
      if (counted.has(key)) continue;
      counted.add(key);
      running = running.plus(a.netCash);
    }
    const runningNet = running.toFixed();
    return {
      ...hop,
      runningNet,
      runningPremium:
        originalCredit === null ? null : sum([originalCredit, runningNet]),
    };
  });
}

function originalCreditOf(index: Index, roots: readonly string[]) {
  const perRoot = roots.map((id) =>
    sum(
      (index.allocationsByStrategy.get(id) ?? [])
        .filter((a) => a.role === "open")
        .map((a) => a.netCash),
    ),
  );
  return perRoot.length > 0 && perRoot.every((v) => v !== null)
    ? sum(perRoot)
    : null;
}

function stepLabel(id: string, hops: readonly UnpricedHop[]): string | null {
  const labels = [
    ...hops.filter((h) => h.to === id).map((h) => h.toContracts),
    ...hops.filter((h) => h.from === id).map((h) => h.fromContracts),
  ].map(contractsLabel);
  return labels.find((label) => label !== null) ?? null;
}

function heldLabel(index: Index, strategy: Strategy): string | null {
  const held = strategy.positions
    .filter((p) => /[1-9]/.test(p.quantity))
    .flatMap((p) => index.instruments.get(p.instrumentKey) ?? [])
    .map(toContract);
  return contractsLabel(held);
}

const isOpen = (status: Strategy["status"]) =>
  status === "open" || status === "partially_closed";

function chainStatus(members: readonly Strategy[]): RollChain["status"] {
  if (members.some((s) => s.status === "unresolved")) return "unresolved";
  return members.every((s) => s.status === "closed") ? "closed" : "open";
}

function realizedOf(members: readonly Strategy[]): RollChain["realized"] {
  const total = (values: (string | null)[]) => ({
    value: values.every((v) => v !== null) ? sum(values) : null,
    missing: values.filter((v) => v === null).length,
  });
  const broker = total(members.map((s) => s.brokerPnl));
  const reconstructed = total(members.map((s) => s.reconstructedPnl));
  return {
    broker: broker.value,
    brokerMissing: broker.missing,
    reconstructed: reconstructed.value,
    reconstructedMissing: reconstructed.missing,
  };
}

function memberExecutions(index: Index, ids: readonly string[]): Execution[] {
  return ids.flatMap((id) =>
    (index.allocationsByStrategy.get(id) ?? []).flatMap(
      (a) => index.executionByKey.get(a.executionKey) ?? [],
    ),
  );
}

const distinctSorted = (values: readonly string[]) =>
  [...new Set(values)].sort();

function toChain(
  index: Index,
  component: OrderedComponent<SourceRef[]>,
): RollChain {
  const members = component.nodes.flatMap(
    (id) => index.strategies.get(id) ?? [],
  );
  const drafts = component.edges.map((edge) => draftHop(index, edge));
  const rolledInto = new Set(component.edges.map((edge) => edge.to));
  const originalCredit = originalCreditOf(
    index,
    component.nodes.filter((id) => !rolledInto.has(id)),
  );
  const hops = withRunningTotals(drafts, originalCredit);
  const priced = hops.filter((h) => h.netCash !== null);
  const netCredit = priced[priced.length - 1]?.runningNet ?? null;
  const steps: RollStep[] = members.map((s) => ({
    strategyId: s.id,
    description: s.description,
    type: s.type,
    status: s.status,
    openingDate: s.openingDate,
    closeDate: s.closeDate,
    contractLabel: stepLabel(s.id, hops),
  }));
  const executions = memberExecutions(index, component.nodes);
  const status = chainStatus(members);
  return {
    id: component.nodes[0] ?? "",
    currency: members[0]?.currency ?? "",
    accounts: distinctSorted(executions.map((e) => e.account)),
    underlyings: distinctSorted(
      executions.map((e) => underlyingSymbol(e.instrument)),
    ),
    status,
    steps,
    hops,
    rolls: hops.length,
    rollsPriced: priced.length,
    netCredit,
    originalCredit,
    totalPremium:
      originalCredit !== null &&
      netCredit !== null &&
      priced.length === hops.length
        ? sum([originalCredit, netCredit])
        : null,
    realized: status === "closed" ? realizedOf(members) : null,
    openLegs: members
      .filter((s) => isOpen(s.status))
      .map((s) => ({
        strategyId: s.id,
        contractLabel:
          heldLabel(index, s) ??
          steps.find((step) => step.strategyId === s.id)?.contractLabel ??
          null,
      })),
    cycleBroken: component.cycleBroken,
  };
}

/**
 * Every roll chain in the active projection, earliest first. Same-order rolls
 * and manual lifecycle roll corrections both arrive as `roll` links. Merged trades retain
 * distinct origin steps and link to their current owner.
 */
export function buildRollChains(snapshot: AnalyticsSnapshot): RollChain[] {
  const projection = snapshot.rollOrigins?.projection ?? snapshot.projection;
  const index = indexSnapshot({ ...snapshot, projection });
  const edges = (projection?.links ?? [])
    .filter(
      (link) =>
        link.type === "roll" &&
        index.strategies.has(link.from) &&
        index.strategies.has(link.to),
    )
    .map((link) => ({ from: link.from, to: link.to, data: link.sources }));
  const rank = (id: string) => index.strategies.get(id)?.openingDate ?? "9999";
  const compare = (a: string, b: string) =>
    rank(a).localeCompare(rank(b)) || (a < b ? -1 : a > b ? 1 : 0);
  return orderRollGraph(edges, compare).map((component) => {
    const chain = toChain(index, component);
    for (const step of chain.steps) {
      const owner = snapshot.rollOrigins?.owners.get(step.strategyId);
      if (owner) step.ownerId = owner;
    }
    return chain;
  });
}

export function chainForStrategy(
  chains: readonly RollChain[],
  strategyId: string,
): RollChain | null {
  return (
    chains.find((chain) =>
      chain.steps.some(
        (step) => step.strategyId === strategyId || step.ownerId === strategyId,
      ),
    ) ?? null
  );
}

/** Chains touching any component strategy of the lifecycle; null if it is unknown. */
export function chainsForLifecycle(
  snapshot: AnalyticsSnapshot,
  chains: readonly RollChain[],
  lifecycleId: string,
): RollChain[] | null {
  const lifecycle = snapshot.projection?.lifecycles?.lifecycles.find(
    (l) => l.id === lifecycleId,
  );
  if (!lifecycle) return null;
  if (snapshot.rollOrigins) {
    // Presentation merges can give multiple independent lifecycles the same
    // owner. Recover original components from the allocations in this cycle.
    const { owners, projection } = snapshot.rollOrigins;
    const key = (
      a: { strategyId: string; executionKey: string; role: string },
      owner = a.strategyId,
    ) => JSON.stringify([owner, a.executionKey, a.role]);
    const refs = new Set(
      snapshot.projection?.lifecycles?.members
        .filter((m) => m.lifecycleId === lifecycleId)
        .map((m) => key(m.allocation)),
    );
    const original = new Set(
      projection.allocations
        .filter((a) => refs.has(key(a, owners.get(a.strategyId))))
        .map((a) => a.strategyId),
    );
    return chains.filter((chain) =>
      chain.steps.some((step) => original.has(step.strategyId)),
    );
  }
  const components = new Set(lifecycle.componentIds);
  return chains.filter((chain) =>
    chain.steps.some((step) => components.has(step.ownerId ?? step.strategyId)),
  );
}
