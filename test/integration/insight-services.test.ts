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

it("freezes a weekly queue, rejects stale previews and versions the entry rules", async () => {
  const buildId = await importAndBuild(t.store, spreadLegs);
  const filters = {
    unit: "strategy",
    currency: "USD",
    basis: "broker",
    from: "2026-08-31",
    to: "2026-09-06",
  };
  const rules = { minDays: 20, maxDays: 60, setups: ["premium"], thesis: true };
  const preview = async (ruleset = rules) =>
    app.inject({
      method: "POST",
      url: "/api/insights/weekly",
      payload: { buildId, filters, rules: ruleset },
    });
  const response = await preview();
  expect(response.statusCode).toBe(200);
  const first = response.json();
  expect(first.items).toContainEqual(
    expect.objectContaining({ category: "Spread", state: "New" }),
  );
  expect(first.entries).toHaveLength(2);
  expect(first.entries[0].checks).toMatchObject([
    { result: "Fail" },
    { result: "Unknown" },
    { result: "Fail" },
  ]);
  const body = {
    buildId,
    filters,
    notes: "",
    weekly: { rules, token: first.token },
  };
  await expect(
    saveReview(t.store, { ...body, weekly: { rules, token: "a".repeat(64) } }),
  ).rejects.toMatchObject({ code: "STALE_INPUT" });
  const parallelRules = { ...rules, maxDays: 100 };
  const parallel = (await preview(parallelRules)).json();
  const saved = await saveReview(t.store, body);
  await expect(
    saveReview(t.store, {
      ...body,
      weekly: { rules: parallelRules, token: parallel.token },
    }),
  ).rejects.toMatchObject({ code: "STALE_INPUT" });
  expect(saved.item.weekly).toEqual(first);
  const history = (await app.inject("/api/insights/reviews")).json();
  expect(history.items[0].weekly).toBeUndefined();
  expect(history.items[0].review.weekly.rules).toEqual(first.rules);
  expect(
    (await app.inject(`/api/insights/reviews/${saved.item.id}`)).json().weekly,
  ).toEqual(first);
  expect((await app.inject("/api/insights/reviews/unknown")).statusCode).toBe(
    404,
  );
  expect((await saveReview(t.store, body)).created).toBe(false);
  const fresh = (await preview()).json();
  expect(fresh.previousFailures).toEqual([]);
  expect(
    await saveReview(t.store, {
      ...body,
      weekly: { rules, token: fresh.token },
    }),
  ).toEqual({ created: false, item: saved.item });
  const next = (await preview({ ...rules, maxDays: 150 })).json();
  expect(next.version).not.toBe(first.version);
  expect(next.entries[0].checks[0].result).toBe("Pass");
  expect(
    next.items.some((r: { state: string }) => r.state === "Outstanding"),
  ).toBe(true);
  expect(readReview(t.store, saved.item.id)?.weekly).toEqual(first);
  expect(
    (
      await saveReview(t.store, {
        ...body,
        notes: "Revision",
        weekly: { rules, token: fresh.token },
      })
    ).created,
  ).toBe(true);
  const later = (
    await app.inject({
      method: "POST",
      url: "/api/insights/weekly",
      payload: {
        buildId,
        filters: { ...filters, from: "2026-09-07", to: "2026-09-13" },
        rules,
      },
    })
  ).json();
  expect(later.previousFailures).toContain("Entry DTE");
});

it("keeps broker NAV periods distinct from transactions and flags overlaps", async () => {
  const { previewImport, commitImport } = await import(
    "../../src/server/imports/service.js"
  );
  const csv = [
    "ClientAccountID,FromDate,ToDate,BaseCurrency,StartingValue,EndingValue,DepositsWithdrawals,MarkToMarket,Commissions,TWR",
    "SIM-S,20260901,20260930,EUR,1000,1150,100,55,-5,5.00%",
    "SIM-S,20260901,20260930,EUR,1000,1150,100,55,-5,5.00%",
    "SIM-S,2026-09-20,2026-10-10,EUR,1100,1200,,100,0,",
    "SIM-S,20260931,20261031,EUR,0,1,0,1,0,1",
    "SIM-S,20261101,20261130,EUR,1,000,1150,100,55,-5,5%",
    "SIM-S,20261201,20261231,EUR,1000,1100,100,0,0",
  ].join("\n");
  const preview = await previewImport(t.store, {
    filename: "nav.csv",
    timezone: "UTC",
    bytes: Buffer.from(csv),
  });
  await commitImport(t.store, preview.id);
  const buildId = await importAndBuild(t.store, [stockRow("one")]);
  const r = await app.inject(`/api/insights/nav?expectedBuildId=${buildId}`);
  expect(r.statusCode).toBe(200);
  expect(r.json()).toMatchObject({
    invalid: 3,
    rejected: [
      { rowNumber: 5 },
      { rowNumber: 6, importId: expect.any(String) },
      { rowNumber: 7 },
    ],
    duplicates: 1,
    rows: [
      { overlap: true, residual: null, twr: null },
      {
        currency: "EUR",
        opening: "1000",
        closing: "1150",
        flows: "100",
        residual: "0",
        twr: "5",
        overlap: true,
      },
    ],
  });
  expect(readAnalyticsSnapshot(t.store).ledger?.executions).toHaveLength(1);
});

it("tracks an unreviewed prior week through resolution and ignores other accounts", async () => {
  const buildId = await importAndBuild(t.store, [
    optionLeg("earlier", { Expiry: "2026-09-04" }),
    stockRow("other", {
      ClientAccountID: "OTHER",
      TradeDate: "2026-09-30",
      DateTime: "2026-09-30 10:00:00",
    }),
  ]);
  const filters = {
    currency: "USD",
    account: "SIM-S",
    basis: "broker",
    unit: "strategy",
    from: "2026-09-07",
    to: "2026-09-13",
  };
  const preview = async () =>
    (
      await app.inject({
        method: "POST",
        url: "/api/insights/weekly",
        payload: { buildId, filters },
      })
    ).json();
  const first = await preview();
  expect(first.latest).toBe("2026-09-03");
  expect(first.items).toContainEqual(
    expect.objectContaining({ category: "Expiring" }),
  );
  expect(first.items).toContainEqual(
    expect.objectContaining({ category: "Missing review", state: "New" }),
  );
  await saveReview(t.store, {
    buildId,
    filters,
    notes: "",
    weekly: { rules: first.rules, token: first.token },
  });
  await saveReview(t.store, {
    buildId,
    filters: { ...filters, from: "2026-08-31", to: "2026-09-06" },
    notes: "Reviewed.",
  });
  const next = await preview();
  expect(next.items).toContainEqual(
    expect.objectContaining({ category: "Missing review", state: "Resolved" }),
  );
  expect(next.items).toContainEqual(
    expect.objectContaining({ category: "Expiring", state: "Outstanding" }),
  );
});

it("keeps expiry reminders anchored to each account's own evidence", async () => {
  const buildId = await importAndBuild(t.store, [
    optionLeg("soon", { Expiry: "2026-09-04" }),
    stockRow("later", {
      ClientAccountID: "OTHER",
      TradeDate: "2026-09-30",
      DateTime: "2026-09-30 10:00:00",
    }),
  ]);
  const report = (
    await app.inject({
      method: "POST",
      url: "/api/insights/weekly",
      payload: {
        buildId,
        filters: {
          currency: "USD",
          unit: "strategy",
          from: "2026-08-31",
          to: "2026-09-06",
        },
      },
    })
  ).json();
  expect(report.items).toContainEqual(
    expect.objectContaining({ category: "Expiring" }),
  );
});

it("uses retained leg notes for a closed spread and preserves their actual dates", async () => {
  const { appendDecision } = await import(
    "../../src/server/decisions/service.js"
  );
  const { notesInput, groupMergeInput, stopLossInput } = await import(
    "../../src/server/decisions/schemas.js"
  );
  const { rebuild, ALGORITHM_VERSION } = await import(
    "../../src/server/builds/service.js"
  );
  const { LEDGER_PARSER_VERSION } = await import(
    "../../src/server/ledger/normalize.js"
  );
  await importAndBuild(t.store, [
    ...spreadLegs,
    optionLeg("cover", {
      Quantity: "1",
      "Notes/Codes": "C",
      DateTime: "2026-09-03 13:00:00",
      NetCash: "-100",
      FifoPnlRealized: "150",
    }),
    optionLeg("exit", {
      Strike: "95",
      Quantity: "-1",
      "Notes/Codes": "C",
      DateTime: "2026-09-03 13:05:00",
      NetCash: "70",
      FifoPnlRealized: "-30",
    }),
  ]);
  const strategies = activeProjection(t.store).projection?.strategies ?? [];
  const first = strategies.find((s) => s.type === "short_put"),
    second = strategies.find((s) => s.type === "long_put");
  if (!first || !second) throw Error("Missing legs");
  await appendDecision(
    t.store,
    stopLossInput({ strategyId: first.id, price: "1.2" }),
    0,
  );
  const note = await appendDecision(
    t.store,
    notesInput({ strategyId: second.id, text: "planned thesis" }),
    1,
  );
  const merge = groupMergeInput({
    chosenStrategyId: first.id,
    mergedStrategyIds: [second.id],
  });
  await appendDecision(
    t.store,
    {
      ...merge,
      payload: {
        ...merge.payload,
        legRecords: strategies.map((s) => ({
          strategyId: s.id,
          label: s.description,
        })),
      },
    },
    2,
  );
  await rebuild(t.store, {
    mode: "projection",
    parserVersion: LEDGER_PARSER_VERSION,
    algorithmVersion: ALGORITHM_VERSION,
    signal: new AbortController().signal,
  });
  const buildId = activeProjection(t.store).buildId;
  const r = (
    await app.inject({
      method: "POST",
      url: "/api/insights/weekly",
      payload: {
        buildId,
        filters: {
          unit: "strategy",
          currency: "USD",
          from: "2026-08-31",
          to: "2026-09-06",
        },
        rules: { minDays: null, maxDays: null, thesis: true, setups: [] },
      },
    })
  ).json();
  expect(r.items.map((i: { category: string }) => i.category)).not.toContain(
    "Missing note",
  );
  expect(r.entries[0].checks[0]).toMatchObject({
    result: note.createdAt.slice(0, 10) < "2026-09-03" ? "Pass" : "Unknown",
    evidence: expect.stringContaining(note.createdAt.slice(0, 10)),
  });
});
it.each([
  ["10:05:00", 0, 1],
  ["10:05:00", 1, 2],
  ["14:05:00", 1, 1],
  ["14:00:00", 1, 1],
] as const)(
  "after a cover at %s expects %i calendars for %i initial contracts",
  async (close, count, size) => {
    await importAndBuild(t.store, [
      optionLeg("near", { Quantity: String(-size) }),
      optionLeg("cover", {
        Quantity: "1",
        "Notes/Codes": "C",
        DateTime: `2026-09-03 ${close}`,
        NetCash: "-100",
        FifoPnlRealized: "100",
      }),
      optionLeg("far", {
        DateTime: "2026-09-03 14:00:00",
        Quantity: String(size),
        NetCash: "-210",
        Expiry: "2027-01-15",
        Conid: "5678",
      }),
    ]);
    expect(
      projectionIssues().filter((i) => i.code === SPREAD_CANDIDATE),
    ).toHaveLength(count);
  },
);
