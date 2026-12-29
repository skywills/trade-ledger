import { expect, it, vi } from "vitest";
import { activeBuildMeta } from "../../src/server/builds/service.js";
import { registerReviewRoutes } from "../../src/server/http/routes-review.js";
import { analyticsApp } from "../helpers/analytics-app.js";

it("pages a 10,000 issue queue without reading unrelated strategy, lifecycle or ledger rows", async () => {
  const t = await analyticsApp();
  try {
    await registerReviewRoutes(t.app, t.store);
    const { buildId } = activeBuildMeta(t.store);
    const insert = t.store.db.prepare(
      "INSERT INTO review_items(build_id,stable_issue_key,reason,source_references_json,candidate_json,severity) VALUES(?,?,?,'[]','{}','warning')",
    );
    t.store.db.transaction(() => {
      for (let i = 0; i < 10000; i++)
        insert.run(
          buildId,
          String(i).padStart(5, "0"),
          i % 2 ? "MISSING_OPENING" : "UNRESOLVED",
        );
    })();
    const sql = vi.spyOn(t.store.db, "prepare");
    const response = await t.app.inject("/api/review?page=100&pageSize=100");
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ total: 10000, buildId, page: 100 });
    expect(response.json().items[0].key).toBe("09900");
    expect(response.rawPayload.length).toBeLessThan(32000);
    expect(
      sql.mock.calls.filter(([q]) =>
        /strategy_views|lifecycle_member_views|transaction_revisions/.test(q),
      ),
    ).toHaveLength(0);
  } finally {
    await t.close();
  }
});
