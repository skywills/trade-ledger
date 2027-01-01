import type { Strategy } from "../../shared/domain.js";
import type {
  RollChain,
  RollChainSummary,
  RollChainsQuery,
  RollOutcome,
} from "../../shared/rolls.js";
import { isDerivative } from "../strategies/matching.js";
import { divide, Money, sum } from "./performance.js";
import { invalid } from "./query.js";
import { buildRollChains } from "./roll-chains.js";
import type { AnalyticsSnapshot } from "./snapshot.js";

type SummaryQuery = Pick<RollChainsQuery, "basis" | "account" | "currency">;

function outcome(values: readonly (string | null)[]): RollOutcome {
  const eligible = values.filter((v): v is string => v !== null);
  const wins = eligible.filter((v) => new Money(v).gt(0)).length;
  const losses = eligible.filter((v) => new Money(v).lt(0)).length;
  const pnl = sum(eligible);
  return {
    closed: values.length,
    eligible: eligible.length,
    missing: values.length - eligible.length,
    wins,
    losses,
    breakeven: eligible.length - wins - losses,
    pnl,
    winRatePct: divide(String(wins * 100), eligible.length),
    averagePnl: divide(pnl, eligible.length),
  };
}

interface StrategyFacts {
  accounts: Set<string>;
  derivative: boolean;
}

function strategyFacts(snapshot: AnalyticsSnapshot) {
  const executions = new Map(
    (snapshot.ledger?.executions ?? []).map((e) => [e.key, e]),
  );
  const facts = new Map<string, StrategyFacts>();
  for (const allocation of snapshot.projection?.allocations ?? []) {
    const execution = executions.get(allocation.executionKey);
    if (!execution) continue;
    const entry = facts.get(allocation.strategyId) ?? {
      accounts: new Set<string>(),
      derivative: false,
    };
    entry.accounts.add(execution.account);
    entry.derivative ||= isDerivative(execution.instrument);
    facts.set(allocation.strategyId, entry);
  }
  return facts;
}

const distinctSorted = (values: readonly string[]) =>
  [...new Set(values)].sort();

function summarizeChains(chains: readonly RollChain[]) {
  const totalRolls = chains.reduce((total, c) => total + c.rolls, 0);
  return {
    chains: chains.length,
    openChains: chains.filter((c) => c.status === "open").length,
    closedChains: chains.filter((c) => c.status === "closed").length,
    unresolvedChains: chains.filter((c) => c.status === "unresolved").length,
    totalRolls,
    rollsPriced: chains.reduce((total, c) => total + c.rollsPriced, 0),
    longestChain: chains.reduce((max, c) => Math.max(max, c.rolls), 0),
    averageRolls: divide(String(totalRolls), chains.length),
    netCredit: sum(chains.map((c) => c.netCredit)),
  };
}

/**
 * Roll activity for one currency (and optionally one account). "Rolled" counts
 * each fully closed chain as one trade; "unrolled" counts closed strategies
 * that hold a derivative and sit in no chain, so stock-only trades do not
 * distort the comparison.
 */
export function summarizeRollChains(
  snapshot: AnalyticsSnapshot,
  query: SummaryQuery,
): RollChainSummary {
  const strategies = snapshot.projection?.strategies ?? [];
  const facts = strategyFacts(snapshot);
  const inAccount = (s: Strategy) =>
    !query.account || (facts.get(s.id)?.accounts.has(query.account) ?? false);
  const allCurrencies = distinctSorted(strategies.map((s) => s.currency));
  if (query.currency && !allCurrencies.includes(query.currency))
    invalid("Currency is not present in this snapshot.");
  const currencies = query.account
    ? distinctSorted(strategies.filter(inAccount).map((s) => s.currency))
    : allCurrencies;
  const currency = query.currency ?? currencies[0] ?? null;
  const allChains = buildRollChains(snapshot);
  const chained = new Set(
    allChains.flatMap((c) =>
      c.steps.map((step) => step.ownerId ?? step.strategyId),
    ),
  );
  const chains = allChains.filter(
    (c) =>
      c.currency === currency &&
      (!query.account || c.accounts.includes(query.account)),
  );
  const unrolled = strategies.filter(
    (s) =>
      s.status === "closed" &&
      s.currency === currency &&
      !chained.has(s.id) &&
      inAccount(s) &&
      (facts.get(s.id)?.derivative ?? false),
  );
  const pnlOf = (s: Strategy) =>
    query.basis === "broker" ? s.brokerPnl : s.reconstructedPnl;
  return {
    buildId: snapshot.buildId,
    stale: snapshot.stale,
    generatedAt: snapshot.generatedAt,
    basis: query.basis,
    currency,
    accounts: distinctSorted(
      (snapshot.ledger?.executions ?? []).map((e) => e.account),
    ),
    currencies,
    ...summarizeChains(chains),
    rolled: outcome(
      chains
        .filter((c) => c.status === "closed")
        .map((c) => c.realized?.[query.basis] ?? null),
    ),
    unrolled: outcome(unrolled.map(pnlOf)),
  };
}
