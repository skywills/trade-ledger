import type { FastifyInstance } from "fastify";
import { PositionBoardQuerySchema } from "../../shared/positions.js";
import { checkBuild } from "../analytics/details.js";
import { buildPositionBoard } from "../analytics/position-board.js";
import { invalid } from "../analytics/query.js";
import { readAnalyticsSnapshot } from "../analytics/snapshot.js";
import type { Store } from "../storage/database.js";

export async function registerPositionRoutes(
  app: FastifyInstance,
  store: Store,
): Promise<void> {
  app.get("/api/positions/board", (request) => {
    const parsed = PositionBoardQuerySchema.safeParse(request.query);
    if (!parsed.success)
      invalid(parsed.error.issues.map((issue) => issue.message).join(" "));
    const { expectedBuildId, ...query } = parsed.data;
    const snapshot = readAnalyticsSnapshot(store);
    checkBuild(snapshot, expectedBuildId);
    return buildPositionBoard(snapshot, query);
  });
}
