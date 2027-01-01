import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import {
  type LifecycleRollChainResponse,
  type RollChainSummary,
  RollChainsQuerySchema,
  type StrategyRollChainResponse,
} from "../../shared/rolls.js";
import { checkBuild } from "../analytics/details.js";
import { invalid } from "../analytics/query.js";
import { summarizeRollChains } from "../analytics/roll-chain-summary.js";
import {
  buildRollChains,
  chainsForLifecycle,
} from "../analytics/roll-chains.js";
import { withRollOrigins } from "../analytics/roll-origin.js";
import {
  type AnalyticsSnapshot,
  readAnalyticsSnapshot,
} from "../analytics/snapshot.js";
import type { Store } from "../storage/database.js";

const ParamsSchema = z.object({ id: z.string().min(1) });
const DetailQuerySchema = z.object({
  expectedBuildId: z.string().min(1).optional(),
});

function parseInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success)
    throw new AppError(
      "INVALID_INPUT",
      result.error.issues.map((issue) => issue.message).join(" "),
      400,
    );
  return result.data;
}

function provenance(snapshot: AnalyticsSnapshot) {
  return {
    buildId: snapshot.buildId,
    stale: snapshot.stale,
    generatedAt: snapshot.generatedAt,
  };
}

/** Roll-chain read models. All three follow the build/stale convention. */
export async function registerRollRoutes(
  app: FastifyInstance,
  store: Store,
): Promise<void> {
  const detailSnapshot = (params: unknown, query: unknown) => {
    const { id } = parseInput(ParamsSchema, params);
    const { expectedBuildId } = parseInput(DetailQuerySchema, query);
    const snapshot = readAnalyticsSnapshot(store);
    checkBuild(snapshot, expectedBuildId);
    return { id, snapshot: withRollOrigins(store, snapshot) };
  };

  app.get(
    "/api/strategies/:id/roll-chain",
    (request): StrategyRollChainResponse => {
      const { id, snapshot } = detailSnapshot(request.params, request.query);
      if (!snapshot.projection?.strategies.some((s) => s.id === id))
        throw new AppError(
          "STRATEGY_NOT_FOUND",
          `No strategy exists for id ${id} in the active build.`,
          404,
        );
      const chains = buildRollChains(snapshot).filter((c) =>
        c.steps.some((s) => (s.ownerId ?? s.strategyId) === id),
      );
      return {
        ...provenance(snapshot),
        chain: chains[0] ?? null,
        ...(chains.length > 1 ? { chains } : {}),
      };
    },
  );

  app.get(
    "/api/lifecycles/:id/roll-chain",
    (request): LifecycleRollChainResponse => {
      const { id, snapshot } = detailSnapshot(request.params, request.query);
      const chains = chainsForLifecycle(
        snapshot,
        buildRollChains(snapshot),
        id,
      );
      if (chains === null)
        throw new AppError(
          "LIFECYCLE_NOT_FOUND",
          "This lifecycle is not in the active build.",
          404,
        );
      return { ...provenance(snapshot), chains };
    },
  );

  app.get("/api/analytics/roll-chains", (request): RollChainSummary => {
    const parsed = RollChainsQuerySchema.safeParse(request.query);
    if (!parsed.success)
      invalid(parsed.error.issues.map((issue) => issue.message).join(" "));
    const snapshot = readAnalyticsSnapshot(store);
    checkBuild(snapshot, parsed.data.expectedBuildId);
    return summarizeRollChains(withRollOrigins(store, snapshot), parsed.data);
  });
}
