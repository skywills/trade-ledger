import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { validDay } from "../../shared/analytics.js";
import { parsePageParams } from "../../shared/api.js";
import { AppError } from "../../shared/errors.js";
import type { Quality } from "../../shared/insights.js";
import { importDigest } from "../analytics/digest.js";
import { navReport } from "../analytics/nav.js";
import { positionCheck } from "../analytics/position-check.js";
import { journalQuality } from "../analytics/quality.js";
import { listReviews, readReview, saveReview } from "../analytics/reviews.js";
import { readAnalyticsSnapshot } from "../analytics/snapshot.js";
import { weeklyReview } from "../analytics/weekly.js";
import { compareBuilds } from "../builds/compare.js";
import type { Store } from "../storage/database.js";

const DigestQuery = z
  .object({
    baseline: z.string().min(1).max(128).optional(),
    today: z
      .string()
      .refine(validDay, "Use a valid YYYY-MM-DD date.")
      .optional(),
  })
  .strict();

function parseDigestQuery(raw: unknown): z.infer<typeof DigestQuery> {
  const query = DigestQuery.safeParse(raw ?? {});
  if (!query.success)
    throw new AppError(
      "INVALID_INPUT",
      query.error.issues[0]?.message ?? "Check the digest query.",
      400,
    );
  return query.data;
}

export function registerInsightRoutes(app: FastifyInstance, store: Store) {
  app.get<{ Params: { id: string } }>(
    "/api/insights/compare/:id",
    async (req) => compareBuilds(store, req.params.id),
  );
  app.get<{ Params: { id: string } }>(
    "/api/insights/compare/:id/summary",
    async (req) => compareBuilds(store, req.params.id, "summary"),
  );
  app.get(
    "/api/insights/quality",
    async (): Promise<Quality> => journalQuality(readAnalyticsSnapshot(store)),
  );
  // Deterministic post-import summary; no model is called.
  app.get("/api/insights/digest", async (req) =>
    importDigest(store, parseDigestQuery(req.query)),
  );
  app.get("/api/insights/nav", (req) => navReport(store, req.query));
  app.get("/api/insights/positions", (req) => positionCheck(store, req.query));
  app.post("/api/insights/weekly", (req) => weeklyReview(store, req.body));
  app.get("/api/insights/reviews", async (req) =>
    listReviews(store, parsePageParams(req.query)),
  );
  app.get<{ Params: { id: string } }>("/api/insights/reviews/:id", (req) => {
    const item = readReview(store, req.params.id);
    if (!item)
      throw new AppError(
        "REVIEW_NOT_FOUND",
        "This saved review is unavailable.",
        404,
      );
    return item;
  });
  app.post("/api/insights/reviews", async (req, reply) => {
    const saved = await saveReview(store, req.body);
    reply.code(saved.created ? 201 : 200);
    return saved.item;
  });
}
