import type { FastifyInstance } from "fastify";
import { IncomeQuerySchema } from "../../shared/income.js";
import { incomeAnalytics } from "../analytics/income.js";
import { invalid } from "../analytics/query.js";
import { readAnalyticsSnapshot } from "../analytics/snapshot.js";
import type { Store } from "../storage/database.js";

export async function registerIncomeRoutes(
  app: FastifyInstance,
  store: Store,
): Promise<void> {
  app.get("/api/analytics/income", (request) => {
    const query = IncomeQuerySchema.safeParse(request.query);
    if (!query.success)
      invalid(query.error.issues.map((issue) => issue.message).join(" "));
    return incomeAnalytics(readAnalyticsSnapshot(store), query.data);
  });
}
