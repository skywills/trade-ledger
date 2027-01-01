import { createHash } from "node:crypto";
import { Decimal } from "decimal.js";
import type {
  Allocation,
  DecimalText,
  Decision,
  Execution,
  Id,
  Instrument,
  Issue,
  LedgerSnapshot,
  Projection,
  Strategy,
} from "../../shared/domain.js";
import {
  compareExecutionTime,
  latestExecutionBound,
} from "../../shared/execution-chronology.js";
import { groupBy } from "../../shared/group-by.js";
import { underlyingSymbol } from "../../shared/symbols.js";
import { classifyLegs, signOf } from "./matching.js";

/**
 * Multi-leg spread recognition for legs the broker reported under separate
 * orders. Opening grouping follows broker order identity only, so a short put
 * and a long put entered as two orders become two single-leg strategies. This
 * module proposes combining them; it never changes grouping by itself. The
 * user approves with a `group_merge` decision or dismisses with a `rejection`
 * decision whose `evidenceHash` is the suggestion key.
 */
export const SPREAD_CANDIDATE = "SPREAD_CANDIDATE";

const SINGLE_LEG_TYPES: ReadonlySet<string> = new Set([
  "long_put",
  "short_put",
  "long_call",
  "short_call",
]);

/** Shapes that can be proposed from same-day evidence alone. */
const SUGGESTED_SHAPES: ReadonlySet<string> = new Set([
  "long_put_calendar",
  "short_put_calendar",
  "long_call_calendar",
  "short_call_calendar",
  "long_put_diagonal",
  "short_put_diagonal",
  "long_call_diagonal",
  "short_call_diagonal",
  "bull_put_spread",
  "bear_put_spread",
  "bull_call_spread",
  "bear_call_spread",
  "long_straddle",
  "short_straddle",
  "long_strangle",
  "short_strangle",
  "iron_condor",
  "reverse_iron_condor",
  "iron_butterfly",
  "reverse_iron_butterfly",
]);

/** Bound on four-leg combinations examined per group of comparable legs. */
const MAX_FOUR_LEG_COMBINATIONS = 4096;

export interface SpreadSuggestionLeg {
  strategyId: Id;
  executionKeys: string[];
  symbol: string;
  putCall: "P" | "C";
  strike: DecimalText;
  expiry: string;
  quantity: DecimalText;
  netCash: DecimalText;
}

export interface SpreadSuggestion {
  key: string;
  shape: string;
  strategyIds: Id[];
  executionKeys: string[];
  account: string;
  currency: string;
  underlying: string;
  openingDate: string;
  expiry: string;
  /** Signed opening cash of every leg: positive is a net credit. */
  premium: DecimalText;
  legs: SpreadSuggestionLeg[];
  openedTogether?: string | undefined;
  closedTogether?: string | undefined;
}

export interface SpreadDetectionInput {
  executions: readonly Execution[];
  strategies: readonly Strategy[];
  allocations: readonly Allocation[];
  dismissedKeys: ReadonlySet<string>;
}

interface CandidateLeg {
  strategyId: Id;
  account: string;
  currency: string;
  underlying: string;
  openingDate: string;
  instrument: Instrument;
  quantity: Decimal;
  netCash: Decimal;
  openedAt: number;
  openings: Execution[];
  fullExit: Execution[];
  executionKeys: string[];
}

interface Combination {
  evidenceOrder: string;
  key: string;
  shape: string;
  legs: CandidateLeg[];
  span: number;
  width: Decimal;
}

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Stable issue key for one set of strategies, independent of their order. */
export function spreadSuggestionKey(strategyIds: readonly Id[]): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([...strategyIds].sort()))
    .digest("hex");
  return `strategy:${SPREAD_CANDIDATE}:${digest}`;
}

function candidateLeg(
  strategy: Strategy,
  allocations: readonly Allocation[],
  executions: ReadonlyMap<string, Execution>,
): CandidateLeg | null {
  if (!SINGLE_LEG_TYPES.has(strategy.type)) return null;
  if (strategy.status === "unresolved" || strategy.openingDate === null)
    return null;
  const openings = allocations.filter((a) => a.role === "open");
  const fills = openings
    .map((allocation) => ({
      allocation,
      execution: executions.get(allocation.executionKey),
    }))
    .sort((a, b) =>
      compareText(a.allocation.executionKey, b.allocation.executionKey),
    );
  const first = fills[0]?.execution;
  if (first === undefined) return null;
  const { instrument } = first;
  const oneContract = fills.every(
    ({ execution }) =>
      execution !== undefined &&
      execution.account === first.account &&
      execution.instrument.key === instrument.key,
  );
  if (!oneContract || instrument.assetClass !== "OPT") return null;
  if (instrument.expiry === null || instrument.strike === null) return null;
  if (instrument.putCall === null) return null;
  const sum = (field: "quantity" | "netCash") =>
    fills.reduce(
      (total, { allocation }) => total.plus(allocation[field]),
      new Decimal(0),
    );
  const quantity = sum("quantity");
  if (quantity.isZero()) return null;
  const closes = allocations.filter((a) => a.role === "close");
  const flat = closes
    .reduce((net, a) => net.plus(a.quantity), quantity)
    .isZero();
  const exits = closes.flatMap((a) => executions.get(a.executionKey) ?? []);
  const times = fills.map(({ execution }) =>
    execution ? latestExecutionBound(execution) : Number.NaN,
  );
  return {
    strategyId: strategy.id,
    account: first.account,
    currency: strategy.currency,
    underlying: underlyingSymbol(instrument),
    openingDate: strategy.openingDate,
    instrument,
    quantity,
    netCash: sum("netCash"),
    openings: fills.flatMap((f) => f.execution ?? []),
    fullExit: flat && exits.length === closes.length ? exits : [],
    openedAt: times.some(Number.isNaN) ? Number.NaN : Math.min(...times),
    executionKeys: fills.map(({ allocation }) => allocation.executionKey),
  };
}

function candidateLegs(input: SpreadDetectionInput): CandidateLeg[] {
  const executions = new Map(input.executions.map((e) => [e.key, e]));
  const byStrategy = groupBy(
    input.allocations,
    (allocation) => allocation.strategyId,
  );
  return input.strategies
    .map((strategy) =>
      candidateLeg(strategy, byStrategy.get(strategy.id) ?? [], executions),
    )
    .filter((leg): leg is CandidateLeg => leg !== null)
    .sort((a, b) => compareText(a.strategyId, b.strategyId));
}

/** Legs that could offset one another: same book, day and multiplier. */
function comparableKey(leg: CandidateLeg): string {
  return JSON.stringify([
    leg.account,
    leg.currency,
    leg.underlying,
    leg.openingDate,
    leg.instrument.multiplier,
  ]);
}

function pairsOf(legs: readonly CandidateLeg[]): CandidateLeg[][] {
  return legs.flatMap((left, index) =>
    legs.slice(index + 1).map((right) => [left, right]),
  );
}

/** One long and one short of each right: the only iron condor/butterfly mix. */
function fourLegSetsOf(legs: readonly CandidateLeg[]): CandidateLeg[][] {
  const pick = (putCall: "P" | "C", sign: number) =>
    legs.filter(
      (leg) =>
        leg.instrument.putCall === putCall &&
        signOf(leg.quantity.toFixed()) === sign,
    );
  const corners = [pick("P", 1), pick("P", -1), pick("C", -1), pick("C", 1)];
  const total = corners.reduce((count, corner) => count * corner.length, 1);
  if (total === 0 || total > MAX_FOUR_LEG_COMBINATIONS) return [];
  return corners.reduce<CandidateLeg[][]>(
    (sets, corner) => sets.flatMap((set) => corner.map((leg) => [...set, leg])),
    [[]],
  );
}

function simultaneous(rows: Execution[]) {
  const first = rows[0];
  // Duplicate exports can bridge otherwise unrelated local clocks.
  if (
    first?.timezone === null &&
    !/(?:Z|[+-]\d{2}:?\d{2})$/.test(first.rawDateTime.trim()) &&
    !first.sources.some(({ importId }) =>
      rows.every((r) => r.sources.some((s) => s.importId === importId)),
    )
  )
    return undefined;
  return first && rows.every((e) => compareExecutionTime(e, first) === 0)
    ? first.rawDateTime
    : undefined;
}

// Enumerate only small contemporaneous groups. An oversized group still
// gets ordinary vertical and iron spread matching.
function synchronizedSets(legs: readonly CandidateLeg[]) {
  const sets: CandidateLeg[][] = [];
  for (const group of groupBy(legs, (l) => l.openedAt).values()) {
    for (const size of [3, 4]) {
      let count = 1;
      for (let i = 1; i <= size; i++) count *= (group.length - i + 1) / i;
      if (!count || count > MAX_FOUR_LEG_COMBINATIONS) continue;
      function pick(start: number, chosen: CandidateLeg[]) {
        if (chosen.length === size) {
          if (
            size === 3 ||
            chosen.every(
              (l) => l.instrument.putCall === chosen[0]?.instrument.putCall,
            )
          )
            sets.push(chosen);
          return;
        }
        for (let i = start; i < group.length; i++) {
          const leg = group[i];
          if (leg) pick(i + 1, [...chosen, leg]);
        }
      }
      pick(0, []);
    }
  }
  return sets;
}

function combinationOf(legs: readonly CandidateLeg[]): Combination | null {
  if (
    new Set(legs.map((l) => l.instrument.key)).size !== legs.length ||
    legs.some((a) => legs.some((b) => a !== b && exitedBefore(a, b)))
  )
    return null;
  const shape = classifyLegs(
    legs.map((leg) => ({
      instrument: leg.instrument,
      quantity: leg.quantity.toFixed(),
    })),
  );
  if (
    !SUGGESTED_SHAPES.has(shape) &&
    (shape === "custom" ||
      shape === "unresolved" ||
      !simultaneous(legs.flatMap((l) => l.openings)))
  )
    return null;
  const ordered = [...legs].sort((a, b) =>
    compareText(a.strategyId, b.strategyId),
  );
  const times = ordered.map((leg) => leg.openedAt);
  const strikes = ordered.map((leg) => new Decimal(leg.instrument.strike ?? 0));
  return {
    // Registry UUIDs differ between fresh journals. Resolve economic ties
    // from the opening evidence before resorting to the retained issue key.
    evidenceOrder: JSON.stringify(
      ordered
        .map((l) =>
          JSON.stringify([
            l.instrument.symbol,
            l.quantity.toFixed(),
            l.netCash.toFixed(),
            l.executionKeys,
          ]),
        )
        .sort(),
    ),
    key: spreadSuggestionKey(ordered.map((leg) => leg.strategyId)),
    shape,
    legs: ordered,
    span: times.some(Number.isNaN)
      ? Number.POSITIVE_INFINITY
      : Math.max(...times) - Math.min(...times),
    width: Decimal.max(...strikes).minus(Decimal.min(...strikes)),
  };
}

/** Tighter first: closest open times, then more legs, then narrower strikes. */
function compareCombinations(left: Combination, right: Combination): number {
  if (left.span !== right.span) return left.span < right.span ? -1 : 1;
  return (
    right.legs.length - left.legs.length ||
    left.width.comparedTo(right.width) ||
    compareText(left.evidenceOrder, right.evidenceOrder) ||
    compareText(left.key, right.key)
  );
}

/** A tie or uncertain timestamp cannot prove that the trades were disjoint. */
function exitedBefore(first: CandidateLeg, other: CandidateLeg) {
  return (
    first.fullExit.length > 0 &&
    first.fullExit.every((close) =>
      other.openings.every((open) => compareExecutionTime(close, open) === -1),
    )
  );
}

function selectCombinations(
  legs: readonly CandidateLeg[],
  dismissedKeys: ReadonlySet<string>,
  mixed = false,
): Combination[] {
  const candidates = mixed
    ? pairsOf(legs).filter(
        ([a, b]) =>
          a &&
          b &&
          a.instrument.expiry !== b.instrument.expiry &&
          !exitedBefore(a, b) &&
          !exitedBefore(b, a),
      )
    : [
        ...pairsOf(legs),
        ...synchronizedSets(legs),
        ...[
          ...groupBy(legs, (l) => l.quantity.abs().toFixed()).values(),
        ].flatMap(fourLegSetsOf),
      ];
  const ranked = candidates
    .map(combinationOf)
    .filter(
      (combination): combination is Combination =>
        combination !== null && !dismissedKeys.has(combination.key),
    )
    .sort(compareCombinations);
  const used = new Set<Id>();
  return ranked.filter((combination) => {
    if (combination.legs.some((leg) => used.has(leg.strategyId))) return false;
    for (const leg of combination.legs) used.add(leg.strategyId);
    return true;
  });
}

function suggestionOf(combination: Combination): SpreadSuggestion {
  const first = combination.legs[0];
  if (first === undefined) throw new Error("Empty spread combination");
  return {
    key: combination.key,
    shape: combination.shape,
    openedTogether: simultaneous(combination.legs.flatMap((l) => l.openings)),
    closedTogether: combination.legs.every((l) => l.fullExit.length)
      ? simultaneous(combination.legs.flatMap((l) => l.fullExit))
      : undefined,
    strategyIds: combination.legs.map((leg) => leg.strategyId),
    executionKeys: combination.legs.flatMap((leg) => leg.executionKeys).sort(),
    account: first.account,
    currency: first.currency,
    underlying: first.underlying,
    openingDate: first.openingDate,
    expiry: [...new Set(combination.legs.map((l) => l.instrument.expiry))]
      .sort()
      .join(" / "),
    premium: combination.legs
      .reduce((total, leg) => total.plus(leg.netCash), new Decimal(0))
      .toFixed(),
    legs: combination.legs.map((leg) => ({
      strategyId: leg.strategyId,
      executionKeys: leg.executionKeys,
      symbol: leg.instrument.symbol,
      putCall: leg.instrument.putCall ?? "P",
      strike: leg.instrument.strike ?? "0",
      expiry: leg.instrument.expiry ?? "",
      quantity: leg.quantity.toFixed(),
      netCash: leg.netCash.toFixed(),
    })),
  };
}

function compareSuggestions(
  left: SpreadSuggestion,
  right: SpreadSuggestion,
): number {
  return (
    compareText(left.account, right.account) ||
    compareText(left.currency, right.currency) ||
    compareText(left.underlying, right.underlying) ||
    compareText(left.openingDate, right.openingDate) ||
    compareText(
      left.strategyIds.join("\u0000"),
      right.strategyIds.join("\u0000"),
    )
  );
}

/**
 * Proposes combinations of single-leg option strategies that together form a
 * recognised shape. Pure and independent of input order; a
 * strategy appears in at most one suggestion.
 */
export function detectSpreadSuggestions(
  input: SpreadDetectionInput,
): SpreadSuggestion[] {
  const groups = groupBy(candidateLegs(input), comparableKey);
  return [...groups.values()]
    .flatMap((legs) => {
      const matched = [
        ...groupBy(legs, (l) => l.instrument.expiry).values(),
      ].flatMap((group) => selectCombinations(group, input.dismissedKeys));
      const used = new Set(
        matched.flatMap((m) => m.legs.map((l) => l.strategyId)),
      );
      const remaining = legs.filter(
        (l) =>
          !used.has(l.strategyId) &&
          l.instrument.expiry &&
          l.instrument.expiry >= l.openingDate,
      );
      return [
        ...matched,
        ...selectCombinations(remaining, input.dismissedKeys, true),
      ];
    })
    .map(suggestionOf)
    .sort(compareSuggestions);
}

/** Suggestion keys the user dismissed through a retained `rejection`. */
export function dismissedSpreadKeys(
  decisions: readonly Pick<Decision, "kind" | "payload">[],
): Set<string> {
  const prefix = `strategy:${SPREAD_CANDIDATE}:`;
  const keys = decisions
    .filter((decision) => decision.kind === "rejection")
    .map((decision) => decision.payload.evidenceHash)
    .filter(
      (hash): hash is string =>
        typeof hash === "string" && hash.startsWith(prefix),
    );
  return new Set(keys);
}

/**
 * Review items for the current suggestions. They are advisory: no strategy is
 * marked unresolved or incomplete, and nothing is applied without a decision.
 * `sources` stays empty on purpose: review consumers attribute an issue's
 * source rows to lifecycles and quarantine findings, and a suggestion is not a
 * defect in any row. The legs' executions are named in the metadata instead.
 */
export function spreadSuggestionIssues(
  ledger: Pick<LedgerSnapshot, "executions">,
  projection: Pick<Projection, "strategies" | "allocations">,
  decisions: readonly Pick<Decision, "kind" | "payload">[],
): Issue[] {
  return detectSpreadSuggestions({
    executions: ledger.executions,
    strategies: projection.strategies,
    allocations: projection.allocations,
    dismissedKeys: dismissedSpreadKeys(decisions),
  }).map(({ key, ...candidateMetadata }) => ({
    key,
    code: SPREAD_CANDIDATE,
    sources: [],
    severity: "warning" as const,
    candidateMetadata,
  }));
}
