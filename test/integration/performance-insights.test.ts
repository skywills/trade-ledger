import { expect, it } from "vitest";
import { activeProjection } from "../../src/server/builds/service.js";
import { registerReviewRoutes } from "../../src/server/http/routes-review.js";
import { analyticsApp } from "../helpers/analytics-app.js";

it("pins analytics to the expected build, reports holding periods and keeps reviews scoped", async () => {
  const t = await analyticsApp();
  try {
    await registerReviewRoutes(t.app, t.store);
    const buildId = activeProjection(t.store).buildId;
    for (const [account, mistake, notes] of [
      ["", "Late", "First"],
      ["", " late ", "Second"],
      ["B", "late", "Other account"],
    ]) {
      const payload = {
        buildId,
        notes,
        mistake,
        discipline: "partial",
        filters: {
          unit: "strategy",
          currency: "USD",
          to: "2026-09-30",
          ...(account ? { account } : {}),
        },
      };
      const r = await t.app.inject({
        method: "POST",
        url: "/api/insights/reviews",
        payload,
      });
      expect(r.statusCode).toBe(201);
    }
    const url = "/api/analytics/insights?unit=strategy&currency=USD";
    const result = await t.app.inject(url + "&expectedBuildId=" + buildId);
    expect(result.statusCode).toBe(200);
    const report = result.json();
    expect(report.buildId).toBe(buildId);
    expect(report.duration).toMatchObject({ averageDays: "19", undated: 0 });
    expect(
      report.duration.buckets.find(
        (b: { label: string }) => b.label === "8–30 days",
      ),
    ).toMatchObject({ closed: 679, eligible: 679, wins: 481, losses: 198 });
    expect(report.reviews.months).toEqual([
      {
        month: "2026-09",
        total: 2,
        partial: 2,
        followed: 0,
        missed: 0,
        unrated: 0,
      },
    ]);
    expect(report.reviews.mistakes).toEqual([{ label: "Late", count: 2 }]);
    expect((await t.app.inject(url + "&expectedBuildId=old")).statusCode).toBe(
      409,
    );
    const empty = (
      await t.app.inject(url + "&from=2026-10-01&expectedBuildId=" + buildId)
    ).json();
    expect(empty.duration.averageDays).toBeNull();
    expect(empty.payoffRatio).toBeNull();
    expect(empty.reviews.months).toEqual([]);
  } finally {
    await t.close();
  }
});
