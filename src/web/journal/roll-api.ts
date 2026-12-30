import {
  LifecycleRollChainResponseSchema,
  RollChainSummarySchema,
  type RollChainsQuery,
  StrategyRollChainResponseSchema,
} from "../../shared/rolls.js";
import { queryString, useResource } from "../dashboard/api.js";

function withQuery(path: string, query: object): string {
  const search = queryString(query);
  return search ? `${path}?${search}` : path;
}

export function strategyRollChainPath(
  strategyId: string,
  expectedBuildId?: string | null,
): string {
  return withQuery(
    `/api/strategies/${encodeURIComponent(strategyId)}/roll-chain`,
    { expectedBuildId },
  );
}

export function lifecycleRollChainPath(
  lifecycleId: string,
  expectedBuildId?: string | null,
): string {
  return withQuery(
    `/api/lifecycles/${encodeURIComponent(lifecycleId)}/roll-chain`,
    { expectedBuildId },
  );
}

/** Filters accepted by `GET /api/analytics/roll-chains`; blanks are dropped. */
export type RollChainSummaryQuery = {
  [K in keyof RollChainsQuery]?: RollChainsQuery[K] | null | undefined;
};

export function rollChainSummaryPath(query: RollChainSummaryQuery): string {
  return withQuery("/api/analytics/roll-chains", query);
}

/** The chain containing a strategy; `data.chain` is null when it has none. */
export function useStrategyRollChain(
  strategyId: string,
  expectedBuildId?: string | null,
) {
  return useResource(
    strategyRollChainPath(strategyId, expectedBuildId),
    StrategyRollChainResponseSchema,
  );
}

export function useLifecycleRollChains(
  lifecycleId: string,
  expectedBuildId?: string | null,
) {
  return useResource(
    lifecycleRollChainPath(lifecycleId, expectedBuildId),
    LifecycleRollChainResponseSchema,
  );
}

export function useRollChainSummary(query: RollChainSummaryQuery) {
  return useResource(rollChainSummaryPath(query), RollChainSummarySchema);
}
