import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { previewTotals } from "../../src/server/ai/proposal-preview.js";
import { importDigest } from "../../src/server/analytics/digest.js";
import { journalQuality } from "../../src/server/analytics/quality.js";
import {
  listReviews,
  readReview,
  saveReview,
} from "../../src/server/analytics/reviews.js";
import { readAnalyticsSnapshot } from "../../src/server/analytics/snapshot.js";
import { activeProjection } from "../../src/server/builds/service.js";
import { registerReviewRoutes } from "../../src/server/http/routes-review.js";
import { lifecycleContext } from "../../src/server/lifecycles/list.js";
import { SPREAD_CANDIDATE } from "../../src/server/strategies/spread-suggestions.js";
import type { Issue, Projection } from "../../src/shared/domain.js";
import type { LifecycleProjection } from "../../src/shared/lifecycles.js";
import { ImportDigestSchema } from "../../src/web/insights/digest-api.js";
import {
  importAndBuild,
  optionLeg,
  spreadLegs,
  stockRow,
} from "../helpers/insight-fixtures.js";
import { createTestStore } from "../helpers/store.js";

let t: Awaited<ReturnType<typeof createTestStore>>;
let app: ReturnType<typeof Fastify>;
beforeEach(async () => {
  t = await createTestStore();
  app = Fastify();
  await registerReviewRoutes(app, t.store);
});
afterEach(async () => {
  await app.close();
  await t.dispose();
});

const projectionIssues = (): Issue[] =>
  activeProjection(t.store).projection?.issues ?? [];

describe("extracted quality handler", () => {
  it("serves exactly what journalQuality computes for the active snapshot", async () => {
    await importAndBuild(t.store, [
      stockRow("one", { FifoPnlRealized: "" }),
      ...spreadLegs,
    ]);
    const viaRoute = (await app.inject("/api/insights/quality")).json();
    const direct = journalQuality(readAnalyticsSnapshot(t.store));
    expect(viaRoute).toEqual(JSON.parse(JSON.stringify(direct)));
    expect(viaRoute.missing.length).toBeGreaterThan(0);
  });

  it("leaves spread suggestions out of the quality issue list", async () => {
    await importAndBuild(t.store, spreadLegs);
    const all = projectionIssues();
    expect(all.some((i) => i.code === SPREAD_CANDIDATE)).toBe(true);
    const quality = (await app.inject("/api/insights/quality")).json();
    expect(
      quality.issues.some((i: { code: string }) => i.code === SPREAD_CANDIDATE),
    ).toBe(false);
    expect(quality.issues).toHaveLength(
      all.filter((i) => i.code !== SPREAD_CANDIDATE).length,
    );
  });
});

describe("extracted review service", () => {
  const draft = (buildId: string) => ({
    buildId,
    filters: { currency: "USD", unit: "strategy", basis: "broker" },
    notes: "steady month",
    discipline: "followed",
    tags: ["patience"],
  });

  it("shares one identity between the service and the route", async () => {
    const buildId = await importAndBuild(t.store, [stockRow("one")]);
    const first = await saveReview(t.store, draft(buildId));
    expect(first.created).toBe(true);
    const again = await saveReview(t.store, draft(buildId));
    expect(again).toEqual({ created: false, item: first.item });
    const viaRoute = await app.inject({
      method: "POST",
      url: "/api/insights/reviews",
      payload: draft(buildId),
    });
    expect(viaRoute.statusCode).toBe(200);
    expect(viaRoute.json()).toEqual(first.item);
    expect(listReviews(t.store, { page: 1, pageSize: 25 })).toEqual({
      items: [first.item],
      total: 1,
    });
    expect((await app.inject("/api/insights/reviews")).json()).toEqual({
      items: [first.item],
      total: 1,
    });
    expect(readReview(t.store, first.item.id)).toEqual(first.item);
    expect(readReview(t.store, "missing")).toBeNull();
  });

  it("keeps the route's validation and stale-build responses", async () => {
    const buildId = await importAndBuild(t.store, [stockRow("one")]);
    const post = (payload: unknown) =>
      app.inject({ method: "POST", url: "/api/insights/reviews", payload });
    const empty = await post({ buildId, filters: {}, notes: "" });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toMatchObject({ code: "INVALID_INPUT" });
    const created = await post(draft(buildId));
    expect(created.statusCode).toBe(201);
    const stale = await post({ ...draft(buildId), buildId: "other" });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "BUILD_CHANGED" });
    await expect(saveReview(t.store, { buildId })).rejects.toMatchObject({
      code: "INVALID_INPUT",
      statusCode: 400,
    });
  });
});

describe("spread suggestions are not counted as data problems", () => {
  it("omits them from proposal-preview issue counts", () => {
    const projection = {
      strategies: [],
      lifecycles: undefined,
      issues: [
        { key: "a", code: SPREAD_CANDIDATE, sources: [], severity: "warning" },
        { key: "b", code: "MISSING_OPEN", sources: [], severity: "warning" },
        { key: "c", code: "MISSING_OPEN", sources: [], severity: "error" },
      ],
    } as unknown as Projection;
    expect(previewTotals(projection).issueCounts).toEqual([
      { code: "MISSING_OPEN", count: 2 },
    ]);
  });

  it("does not pull lifecycles into review context through a suggestion", () => {
    const source = { importId: "imp", rowNumber: 2 };
    const projection = {
      version: 1,
      campaigns: [],
      lifecycles: [{ id: "L1", componentIds: [] }],
      members: [
        {
          lifecycleId: "L1",
          sources: [source],
          allocation: { strategyId: "s", executionKey: "e", role: "open" },
        },
      ],
      suggestions: [],
      issues: [],
      valuations: [],
    } as unknown as LifecycleProjection;
    const issue = (code: string): Issue => ({
      key: `k:${code}`,
      code,
      sources: [source],
      severity: "warning",
    });
    const ids = (issues: Issue[]) =>
      lifecycleContext(projection, new Set(), issues).lifecycles.map(
        (l) => l.id,
      );
    expect(ids([issue("MISSING_OPEN")])).toEqual(["L1"]);
    expect(ids([issue(SPREAD_CANDIDATE)])).toEqual([]);
  });
});

describe("post-import digest", () => {
  const today = "2026-12-14";

  it("reports unavailable sections as null on an empty journal", () => {
    const digest = importDigest(t.store, { today });
    expect(digest).toMatchObject({
      buildId: null,
      asOf: today,
      latestImport: null,
      baselineBuildId: null,
      comparison: null,
      comparisonUnavailable: "NO_BUILD",
      issues: { total: 0, newCount: null, items: [] },
      spreadSuggestions: { total: 0, newCount: null, items: [] },
      expiring: { withinDays: 7, total: 0, items: [] },
    });
  });

  it("has no comparison or new-issue count without a retained baseline", async () => {
    const buildId = await importAndBuild(t.store, spreadLegs, "first.csv");
    const digest = importDigest(t.store, { today });
    expect(digest.buildId).toBe(buildId);
    expect(digest.latestImport).toMatchObject({ filename: "first.csv" });
    expect(digest.comparison).toBeNull();
    expect(digest.comparisonUnavailable).toBe("NO_BASELINE");
    expect(digest.issues.newCount).toBeNull();
    expect(digest.spreadSuggestions).toMatchObject({
      total: 1,
      newCount: null,
      items: [{ underlying: "TEST", expiry: "2026-12-18", legCount: 2 }],
    });
    expect(digest.expiring.total).toBe(2);
    expect(digest.expiring.items).toEqual([
      expect.objectContaining({
        underlying: "TEST",
        expiry: "2026-12-18",
        daysLeft: 4,
        netQuantity: "-1",
      }),
      expect.objectContaining({ daysLeft: 4, netQuantity: "1" }),
    ]);
  });

  it("compares against the previous retained build and separates what is new", async () => {
    const before = await importAndBuild(t.store, [stockRow("one")], "a.csv");
    const after = await importAndBuild(t.store, spreadLegs, "b.csv");
    const digest = importDigest(t.store, { today });
    expect(digest).toMatchObject({
      buildId: after,
      baselineBuildId: before,
      comparisonUnavailable: null,
      latestImport: { filename: "b.csv" },
      comparison: {
        before: { id: before },
        after: { id: after },
        changedExecutions: 2,
        breakdown: { added: 2 },
      },
      spreadSuggestions: { total: 1, newCount: 1 },
    });
    const real = projectionIssues().filter((i) => i.code !== SPREAD_CANDIDATE);
    expect(digest.issues.total).toBe(real.length);
    expect(digest.issues.newCount).toBe(real.length);
    expect(digest.issues.items.every((i) => i.code !== SPREAD_CANDIDATE)).toBe(
      true,
    );
    expect(importDigest(t.store, { today, baseline: after })).toMatchObject({
      comparison: null,
      comparisonUnavailable: "BUILD_CHANGED",
    });
    expect(importDigest(t.store, { today, baseline: "nope" })).toMatchObject({
      baselineBuildId: "nope",
      comparison: null,
      comparisonUnavailable: "BUILD_NOT_FOUND",
      issues: { newCount: null },
    });
  });

  it("only lists positions expiring inside the window and counts past expiries", async () => {
    await importAndBuild(t.store, [
      optionLeg("NEAR", { Strike: "100", Expiry: "2026-12-18" }),
      optionLeg("FAR", { Strike: "90", Expiry: "2027-01-15" }),
      optionLeg("PAST", { Strike: "80", Expiry: "2026-12-11" }),
      stockRow("stock"),
    ]);
    const { expiring } = importDigest(t.store, { today });
    expect(expiring.items.map((i) => i.expiry)).toEqual(["2026-12-18"]);
    expect(expiring).toMatchObject({ total: 1, pastExpiry: 1, unresolved: 0 });
    expect(
      importDigest(t.store, { today: "2026-12-18" }).expiring.items,
    ).toEqual([expect.objectContaining({ daysLeft: 0 })]);
  });

  it("serves the digest over HTTP in the shape the web client parses", async () => {
    const before = await importAndBuild(t.store, [stockRow("one")]);
    await importAndBuild(t.store, spreadLegs);
    const res = await app.inject(
      `/api/insights/digest?today=${today}&baseline=${before}`,
    );
    expect(res.statusCode).toBe(200);
    const parsed = ImportDigestSchema.parse(res.json());
    expect(parsed).toEqual(
      JSON.parse(
        JSON.stringify({
          ...importDigest(t.store, { today, baseline: before }),
          generatedAt: parsed.generatedAt,
        }),
      ),
    );
    expect(
      ImportDigestSchema.safeParse(
        (await app.inject("/api/insights/digest")).json(),
      ).success,
    ).toBe(true);
    for (const bad of ["today=2026-13-40", "baseline=", "extra=1"]) {
      const invalid = await app.inject(`/api/insights/digest?${bad}`);
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toMatchObject({ code: "INVALID_INPUT" });
    }
  });
});
