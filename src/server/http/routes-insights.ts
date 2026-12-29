import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { parsePageParams } from "../../shared/api.js";
import { AppError } from "../../shared/errors.js";
import {
  type Quality,
  ReviewInput,
  SavedReview,
} from "../../shared/insights.js";
import { summarizePerformance } from "../analytics/performance.js";
import { resolveScope } from "../analytics/scope.js";
import { readAnalyticsSnapshot } from "../analytics/snapshot.js";
import { compareBuilds, evidence } from "../builds/compare.js";
import { reconciliationFindings } from "../review/reconciliation.js";
import { type Store, write } from "../storage/database.js";

export function registerInsightRoutes(app: FastifyInstance, store: Store) {
  app.get<{ Params: { id: string } }>(
    "/api/insights/compare/:id",
    async (req) => compareBuilds(store, req.params.id),
  );
  app.get<{ Params: { id: string } }>(
    "/api/insights/compare/:id/summary",
    async (req) => compareBuilds(store, req.params.id, "summary"),
  );
  app.get("/api/insights/quality", async (): Promise<Quality> => {
    const { buildId, stale, ledger, projection } = readAnalyticsSnapshot(store);
    const rows = ledger?.executions ?? [];
    const cycles = projection?.lifecycles;
    const allocations: Quality["allocations"] = [];
    const flags = new Map<string, Set<string>>();
    for (const m of cycles?.members ?? []) {
      const reason = m.estimated
        ? "Estimated"
        : m.pnlAttribution === "basis-reconciled"
          ? "Basis reconciled"
          : null;
      if (!reason) continue;
      const reasons = flags.get(m.lifecycleId) ?? new Set<string>();
      reasons.add(reason);
      flags.set(m.lifecycleId, reasons);
    }
    for (const l of cycles?.lifecycles ?? []) {
      const reasons = flags.get(l.id) ?? new Set<string>();
      if (!l.complete || l.status === "unresolved") reasons.add("Incomplete");
      if (reasons.size)
        allocations.push({
          id: l.id,
          description: l.description,
          reason: [...reasons].join(", "),
        });
    }
    return {
      buildId,
      stale,
      reconciliations: reconciliationFindings(projection?.issues ?? [], rows),
      missing: rows.filter((e) => e.brokerPnl === null).map(evidence),
      overlap: rows
        .filter((e) => new Set(e.sources.map((s) => s.importId)).size > 1)
        .map(evidence),
      issues: (projection?.issues ?? []).map(({ code, sources }) => ({
        code,
        sources,
      })),
      allocations,
    };
  });
  app.get("/api/insights/reviews", async (req) => {
    const { page, pageSize } = parsePageParams(req.query);
    const json = store.db
      .prepare(
        "SELECT review_json FROM report_reviews ORDER BY rowid DESC LIMIT ? OFFSET ?",
      )
      .pluck()
      .all(pageSize, (page - 1) * pageSize) as string[];
    return {
      items: json.map((s) => SavedReview.parse(JSON.parse(s))),
      total: store.db
        .prepare("SELECT count(*) FROM report_reviews")
        .pluck()
        .get(),
    };
  });
  app.post("/api/insights/reviews", async (req, reply) => {
    const input = ReviewInput.safeParse(req.body);
    if (!input.success)
      throw new AppError(
        "INVALID_INPUT",
        input.error.issues[0]?.message ?? "Check review fields.",
        400,
      );
    const saved = await write(store, () => {
      const snapshot = readAnalyticsSnapshot(store);
      if (snapshot.buildId !== input.data.buildId)
        throw new AppError(
          "BUILD_CHANGED",
          "Refresh the report before saving.",
          409,
        );
      const scope = resolveScope(snapshot, input.data.filters);
      // Canonical field order and the resolved scope give identical retries the
      // same identity, even when two requests arrive before either is acknowledged.
      const review = ReviewInput.parse({ ...input.data, filters: scope.query });
      const id = createHash("sha256")
        .update(JSON.stringify(review))
        .digest("hex");
      const prior = store.db
        .prepare("SELECT review_json FROM report_reviews WHERE id=?")
        .pluck()
        .get(id);
      if (typeof prior === "string")
        return { created: false, item: SavedReview.parse(JSON.parse(prior)) };
      const { closed, pnl, missing } = summarizePerformance(scope);
      const item = SavedReview.parse({
        id,
        savedAt: new Date().toISOString(),
        review,
        closed,
        pnl,
        missing,
      });
      store.db
        .prepare(
          "INSERT INTO report_reviews(id,build_id,saved_at,review_json) VALUES(?,?,?,?)",
        )
        .run(item.id, snapshot.buildId, item.savedAt, JSON.stringify(item));
      return { created: true, item };
    });
    reply.code(saved.created ? 201 : 200);
    return saved.item;
  });
}
