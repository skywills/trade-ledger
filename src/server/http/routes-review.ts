import type { FastifyInstance } from "fastify";
import { z } from "zod";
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

const MAX_FILTER_CODES = 20;
const IssueCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const CodeListSchema = z
  .string()
  .transform((value) => value.split(","))
  .pipe(z.array(IssueCodeSchema).min(1).max(MAX_FILTER_CODES));

/** `code` keeps only the listed issue codes; `excludeCode` leaves them out. */
const ReviewFilterSchema = z
  .object({
    code: CodeListSchema.optional(),
    excludeCode: CodeListSchema.optional(),
  })
  .refine(
    (filter) => filter.code === undefined || filter.excludeCode === undefined,
  );

/** Which review entries a request asked for; everything when unfiltered. */
function parseCodeFilter(query: unknown): (code: string) => boolean {
  const record = (query ?? {}) as Record<string, unknown>;
  const parsed = ReviewFilterSchema.safeParse({
    code: record.code,
    excludeCode: record.excludeCode,
  });
  if (!parsed.success)
    throw new AppError(
      "INVALID_INPUT",
      "code and excludeCode take up to 20 comma-separated issue codes; send only one of them.",
      400,
    );
  const { code, excludeCode } = parsed.data;
  if (code !== undefined) {
    const wanted = new Set(code);
    return (candidate) => wanted.has(candidate);
  }
  if (excludeCode !== undefined) {
    const unwanted = new Set(excludeCode);
    return (candidate) => !unwanted.has(candidate);
  }
  return () => true;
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
    const wanted = parseCodeFilter(request.query);
    const { active, issues } = store.db.transaction(() => {
      const active = activeBuildMeta(store);
      return {
        active,
        issues: active.buildId
          ? loadReviewIssues(store.db, active.buildId)
          : [],
      };
    })();
    // Filter before paging so `total` and the page numbers describe exactly
    // the entries the caller asked for.
    const entries = groupReviewIssues(issues).filter((entry) =>
      wanted(entry.code),
    );
    const all = sortWithAllowlist(entries, sort, {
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
