import { expect, it, vi } from "vitest";
import { persistProjection } from "../../src/server/builds/repository.js";
import { activeProjection } from "../../src/server/builds/service.js";
import { registerLifecycleRoutes } from "../../src/server/http/routes-lifecycles.js";
import { LifecycleListSchema } from "../../src/web/lifecycles/api.js";
import { strategy } from "../fixtures/analytics.js";
import { analyticsApp } from "../helpers/analytics-app.js";

it("pages lifecycles without sending unrelated owners, pins builds and preserves the legacy projection", async () => {
  const t = await analyticsApp();
  try {
    const { buildId, projection } = activeProjection(t.store);
    if (!buildId || !projection) throw new Error("no build");
    const cycles = Array.from({ length: 52 }, (_, i) => ({
      ...strategy({ id: `cycle-${i}` }),
      account: "A",
      underlyingKey: `SYM${i}`,
      originStrategyType: "stock",
      stage: "closed" as const,
      campaignId: null,
      coveredShares: "0",
      uncoveredShares: "0",
      componentIds: [`s${i}`],
    }));
    await persistProjection(
      t.store,
      buildId,
      projection.ledgerId,
      {
        ...projection,
        strategies: [],
        lifecycles: {
          version: 1,
          lifecycles: cycles,
          issues: [],
          valuations: [],
          members: [],
          campaigns: [],
          suggestions: [],
        },
      },
      new Date().toISOString(),
    );
    await registerLifecycleRoutes(t.app, t.store);
    const get = async (q: string) => t.app.inject(`/api/lifecycles${q}`);
    const original = (await get("")).json().lifecycles.lifecycles;
    expect(original).toHaveLength(52);
    const sql = vi.spyOn(t.store.db, "prepare");
    const result = (
      await get(`?page=2&pageSize=25&expectedBuildId=${buildId}`)
    ).json();
    expect(
      sql.mock.calls.some(([q]) => q.includes("lifecycle_member_views")),
    ).toBe(false);
    sql.mockRestore();
    expect(result).toMatchObject({ total: 52, page: 2, pageSize: 25 });
    expect(result.items).toEqual(original.slice(25, 50));
    expect(result.lifecycles.lifecycles).toHaveLength(0);
    LifecycleListSchema.parse(result);
    expect((await get("?page=3")).json().items).toHaveLength(2);
    expect((await get("?page=4")).json().items).toEqual([]);
    expect((await get("?pageSize=101")).statusCode).toBe(400);
    expect((await get("?page=2&expectedBuildId=stale")).statusCode).toBe(409);
    expect(
      (await get("?strategyId=s8"))
        .json()
        .lifecycles.lifecycles.map((x: { id: string }) => x.id),
    ).toEqual(["cycle-8"]);
    expect(
      (await get("?relatedId=cycle-1")).json().lifecycles.lifecycles,
    ).toHaveLength(1);
    expect((await get("?page=1&scope=review")).statusCode).toBe(400);
    expect((await get("?scope=unknown")).statusCode).toBe(400);
    // A global issue must remain actionable even if the owner is off-page.
    const issue = {
      key: "lifecycle:campaign-conflict:cycle-9",
      code: "CAMPAIGN_CONFLICT",
      severity: "warning",
      sources: [],
    };
    t.store.db
      .prepare(
        "UPDATE lifecycle_projection_views SET projection_json=json_set(projection_json,'$.issues',json(?)) WHERE build_id=?",
      )
      .run(JSON.stringify([issue]), buildId);
    const fallback = LifecycleListSchema.parse(
      (await get("?page=1&pageSize=1")).json(),
    );
    expect(fallback.items?.map((l) => l.id)).toEqual(["cycle-0"]);
    expect(fallback.lifecycles?.lifecycles.map((l) => l.id)).toEqual([
      "cycle-9",
    ]);
    expect(fallback.lifecycles?.issues).toEqual([issue]);
  } finally {
    await t.close();
  }
});
