import { z } from "zod";

/**
 * Roll chains: strategies joined by `roll` links (a close and an open booked
 * in one order, or a manual lifecycle roll correction for a legged roll).
 *
 * Sign convention: every cash amount keeps the ledger sign, so a positive
 * value is a credit received and a negative value is a debit paid.
 *
 * Known limit: a `group_merge` correction collapses both ends of a roll into
 * one strategy, the link becomes a self-link and is dropped, so rolls inside a
 * merged strategy are not reported here.
 */
const Amount = z
  .string()
  .regex(/^-?\d+(\.\d+)?$/)
  .nullable();
const Count = z.number().int().nonnegative();

export const RollContractSchema = z.object({
  instrumentKey: z.string(),
  underlying: z.string(),
  expiry: z.string().nullable(),
  strike: z.string().nullable(),
  putCall: z.enum(["P", "C"]).nullable(),
});
export type RollContract = z.infer<typeof RollContractSchema>;

/** "XYZ 2026-10-16 100 P" for an option, the bare symbol otherwise. */
export function contractLabel(contract: RollContract): string {
  return [
    contract.underlying,
    contract.expiry,
    contract.strike,
    contract.putCall,
  ]
    .filter((part): part is string => part !== null && part !== "")
    .join(" ");
}

/** Several legs read as "A + B"; no legs is unavailable, never a blank. */
export function contractsLabel(
  contracts: readonly RollContract[],
): string | null {
  return contracts.length ? contracts.map(contractLabel).join(" + ") : null;
}

export const RollHopSchema = z.object({
  from: z.string(),
  to: z.string(),
  /** Date of the opening side, or the closing side when no opening is named. */
  date: z.string().nullable(),
  /** `same-order`: every named fill shares one order; `unknown`: no fill found. */
  kind: z.enum(["same-order", "legged", "unknown"]),
  fromContracts: z.array(RollContractSchema),
  toContracts: z.array(RollContractSchema),
  /** Cash of the closing fills named by the link that belong to `from`. */
  closeCash: Amount,
  /** Cash of the opening fills named by the link that belong to `to`. */
  openCash: Amount,
  /** closeCash + openCash; null unless both sides are known. */
  netCash: Amount,
  /** Chain roll net up to and including this hop; null when this hop is unpriced. */
  runningNet: Amount,
  /** originalCredit + runningNet; null when either is unavailable. */
  runningPremium: Amount,
  /** Calendar days between the two expiries; null unless each side has one expiry. */
  daysExtended: z.number().int().nullable(),
  /** to strike − from strike; null unless each side is a single contract. */
  strikeMoved: Amount,
});
export type RollHop = z.infer<typeof RollHopSchema>;

export const RollStepSchema = z.object({
  strategyId: z.string(),
  description: z.string(),
  type: z.string(),
  status: z.enum(["open", "partially_closed", "closed", "unresolved"]),
  openingDate: z.string().nullable(),
  closeDate: z.string().nullable(),
  contractLabel: z.string().nullable(),
});
export type RollStep = z.infer<typeof RollStepSchema>;

export const RollChainSchema = z.object({
  /** The earliest strategy in the chain. */
  id: z.string(),
  currency: z.string(),
  accounts: z.array(z.string()),
  underlyings: z.array(z.string()),
  status: z.enum(["open", "closed", "unresolved"]),
  /** Strategies in roll order (topological, then by date and id). */
  steps: z.array(RollStepSchema),
  hops: z.array(RollHopSchema),
  rolls: Count,
  /** Hops with both a close and an open amount; the coverage of `netCredit`. */
  rollsPriced: Count,
  /** Net cash of all priced rolls, each fill counted once; null when none is priced. */
  netCredit: Amount,
  /** Opening cash of the chain's first strategy (or strategies). */
  originalCredit: Amount,
  /** originalCredit + netCredit; null unless both are known and every roll is priced. */
  totalPremium: Amount,
  /**
   * Summed strategy results once every strategy is closed; null while open.
   * A basis is null when any strategy lacks it (see the `*Missing` count).
   */
  realized: z
    .object({
      broker: Amount,
      brokerMissing: Count,
      reconstructed: Amount,
      reconstructedMissing: Count,
    })
    .nullable(),
  openLegs: z.array(
    z.object({ strategyId: z.string(), contractLabel: z.string().nullable() }),
  ),
  /** True when the links formed a loop and one of them was ignored to order it. */
  cycleBroken: z.boolean(),
});
export type RollChain = z.infer<typeof RollChainSchema>;

const Provenance = {
  buildId: z.string().nullable(),
  stale: z.boolean(),
  generatedAt: z.string(),
};
export const StrategyRollChainResponseSchema = z.object({
  ...Provenance,
  chain: RollChainSchema.nullable(),
});
export type StrategyRollChainResponse = z.infer<
  typeof StrategyRollChainResponseSchema
>;
export const LifecycleRollChainResponseSchema = z.object({
  ...Provenance,
  chains: z.array(RollChainSchema),
});
export type LifecycleRollChainResponse = z.infer<
  typeof LifecycleRollChainResponseSchema
>;

export const RollOutcomeSchema = z.object({
  closed: Count,
  eligible: Count,
  missing: Count,
  wins: Count,
  losses: Count,
  breakeven: Count,
  pnl: Amount,
  winRatePct: Amount,
  averagePnl: Amount,
});
export type RollOutcome = z.infer<typeof RollOutcomeSchema>;

export const RollChainsQuerySchema = z
  .object({
    account: z.string().min(1).optional(),
    currency: z.string().min(1).optional(),
    basis: z.enum(["broker", "reconstructed"]).default("broker"),
    expectedBuildId: z.string().min(1).optional(),
  })
  .strict();
export type RollChainsQuery = z.infer<typeof RollChainsQuerySchema>;

export const RollChainSummarySchema = z.object({
  ...Provenance,
  basis: z.enum(["broker", "reconstructed"]),
  currency: z.string().nullable(),
  accounts: z.array(z.string()),
  currencies: z.array(z.string()),
  chains: Count,
  openChains: Count,
  closedChains: Count,
  unresolvedChains: Count,
  totalRolls: Count,
  rollsPriced: Count,
  longestChain: Count,
  /** Rolls per chain; null when there is no chain. */
  averageRolls: Amount,
  /** Net cash from every priced roll; null when none is priced. */
  netCredit: Amount,
  /** One unit per fully closed chain. */
  rolled: RollOutcomeSchema,
  /** One unit per closed derivative strategy that is in no chain. */
  unrolled: RollOutcomeSchema,
});
export type RollChainSummary = z.infer<typeof RollChainSummarySchema>;
