import type { FastifyInstance } from "fastify";
import { aggregateAnalytics } from "../analytics/aggregate.js";
import { performanceAttribution } from "../analytics/attribution.js";
import { serializeAnalyticsCsv } from "../analytics/csv.js";
import { checkBuild, selectAnalyticsDetails } from "../analytics/details.js";
import { performanceInsights } from "../analytics/insights.js";
import { premiumReport } from "../analytics/premiums.js";
import {
  invalid,
  parseAnalyticsQuery,
  parseDetailQuery,
  parseExportQuery,
} from "../analytics/query.js";
import { withRollOrigins } from "../analytics/roll-origin.js";
import { resolveScope } from "../analytics/scope.js";
import { readAnalyticsSnapshot } from "../analytics/snapshot.js";
import type { Store } from "../storage/database.js";
export async function registerAnalyticsRoutes(
  app: FastifyInstance,
  store: Store,
): Promise<void> {
  app.get("/api/analytics", (request) => {
    const q = parseAnalyticsQuery(request.query);
    return aggregateAnalytics(readAnalyticsSnapshot(store), q);
  });
  function scoped(query: unknown, origins = false) {
    const { expectedBuildId, ...raw } = query as Record<string, unknown>;
    const q = parseAnalyticsQuery(raw);
    if (typeof expectedBuildId !== "string" || !expectedBuildId)
      invalid("Supply the expected build ID.");
    const snapshot = readAnalyticsSnapshot(store);
    checkBuild(snapshot, expectedBuildId);
    return resolveScope(
      origins ? withRollOrigins(store, snapshot) : snapshot,
      q,
    );
  }
  app.get("/api/analytics/attribution", (request) =>
    performanceAttribution(scoped(request.query, true)),
  );
  app.get("/api/analytics/insights", (request) =>
    performanceInsights(store, scoped(request.query)),
  );
  app.get("/api/analytics/premiums", (request) =>
    premiumReport(scoped(request.query)),
  );
  app.get("/api/analytics/details", (request) => {
    const q = parseDetailQuery(request.query);
    return selectAnalyticsDetails(readAnalyticsSnapshot(store), q);
  });
  app.get("/api/analytics/export", (request, reply) => {
    const q = parseExportQuery(request.query);
    const result = serializeAnalyticsCsv(readAnalyticsSnapshot(store), q);
    return reply
      .type("text/csv; charset=utf-8")
      .header(
        "Content-Disposition",
        `attachment; filename="${result.filename}"`,
      )
      .send(result.csv);
  });
}
