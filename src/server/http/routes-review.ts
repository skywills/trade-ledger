import type { FastifyInstance } from "fastify";
import {
  pageSlice,
  parsePageParams,
  parseSortSpec,
  sortWithAllowlist,
  toEnvelope,
} from "../../shared/api.js";
import { AppError } from "../../shared/errors.js";
import { loadReviewIssues } from "../builds/read-model.js";
import { activeBuildMeta } from "../builds/service.js";
import { selectDecisionHistory } from "../decisions/history.js";
import { appendDecision, decisionWatermark } from "../decisions/service.js";
import { groupReviewIssues } from "../review/group-issues.js";
import type { Store } from "../storage/database.js";
import { registerInsightRoutes } from "./routes-insights.js";

function readExpectedWatermark(store: Store, body: unknown): number {
  if (typeof body !== "object" || body === null)
    return decisionWatermark(store);
  const value = (body as Record<string, unknown>).expectedWatermark;
  if (value === undefined) return decisionWatermark(store);
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  throw new AppError(
    "INVALID_INPUT",
    "expectedWatermark must be a non-negative integer.",
    400,
  );
}

/**
 * Review items and decision append routes. Decisions are validated against the
 * Task 6 schemas; stale or conflicting appends surface as 409 and duplicate
 * client request ids return the original decision.
 */
export async function registerReviewRoutes(
  app: FastifyInstance,
  store: Store,
): Promise<void> {
  registerInsightRoutes(app, store);
  app.get("/api/review", async (request) => {
    const params = parsePageParams(request.query);
    const sort = parseSortSpec(
      request.query,
      ["key", "code", "severity"],
      "key",
    );
    const { active, issues } = store.db.transaction(() => {
      const active = activeBuildMeta(store);
      return {
        active,
        issues: active.buildId
          ? loadReviewIssues(store.db, active.buildId)
          : [],
      };
    })();
    const all = sortWithAllowlist(groupReviewIssues(issues), sort, {
      key: (entry) => entry.key,
      code: (entry) => entry.code,
      severity: (entry) => entry.severity,
    });
    return toEnvelope(
      pageSlice(all, params),
      params,
      all.length,
      active.buildId,
      active.stale,
    );
  });

  app.get("/api/decisions", async (request) => {
    const params = parsePageParams(request.query);
    const { strategyId, decisionId } = request.query as {
      strategyId?: unknown;
      decisionId?: unknown;
    };
    if (decisionId !== undefined && typeof decisionId !== "string")
      throw new AppError("INVALID_INPUT", "Expected a decision ID.", 400);
    if (strategyId !== undefined && typeof strategyId !== "string")
      throw new AppError("INVALID_INPUT", "Expected a strategy ID.", 400);
    const history = selectDecisionHistory(store, decisionWatermark(store), {
      strategyId,
      decisionId,
      offset: (params.page - 1) * params.pageSize,
      limit: params.pageSize,
    });
    return toEnvelope(history.items, params, history.total, null, false);
  });

  app.post("/api/decisions", async (request, reply) => {
    const expected = readExpectedWatermark(store, request.body);
    try {
      const decision = await appendDecision(store, request.body, expected);
      reply.code(201);
      return { decision };
    } catch (error) {
      if (
        error instanceof AppError &&
        (error.code === "STALE_INPUT" || error.code === "ALLOCATION_CONFLICT")
      ) {
        throw new AppError(error.code, error.message, 409);
      }
      throw error;
    }
  });
}
