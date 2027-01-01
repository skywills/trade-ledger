import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ALGORITHM_VERSION,
  activeProjection,
  rebuild,
} from "../../src/server/builds/service.js";
import { appendDecision } from "../../src/server/decisions/service.js";
import { registerRollRoutes } from "../../src/server/http/routes-rolls.js";
import {
  commitImport,
  previewImport,
} from "../../src/server/imports/service.js";
import type { AppError } from "../../src/shared/errors.js";
import {
  LifecycleRollChainResponseSchema,
  RollChainSummarySchema,
  StrategyRollChainResponseSchema,
} from "../../src/shared/rolls.js";
import { fixtures } from "../fixtures/scenarios.js";
import { createTestStore, type TestStore } from "../helpers/store.js";

/** Only the roll routes, with the error envelope the real app produces. */
async function rollApp(t: TestStore): Promise<FastifyInstance> {
  const app = Fastify();
  app.setErrorHandler((e, _request, reply) => {
    const error = e as AppError;
    reply
      .code(error.statusCode ?? 500)
      .send({ code: error.code, message: error.message });
  });
  await registerRollRoutes(app, t.store);
  return app;
}

describe("roll chain HTTP", () => {
  let t: TestStore;
  let app: FastifyInstance;
  beforeEach(async () => {
    t = await createTestStore();
    app = await rollApp(t);
  });
  afterEach(async () => {
    await app.close();
    await t.dispose();
  });

  function active() {
    const { buildId, projection } = activeProjection(t.store);
    if (!buildId || !projection) throw new Error("Synthetic build failed");
    return { buildId, projection };
  }

  async function importRoll(): Promise<void> {
    const preview = await previewImport(t.store, {
      filename: "roll.csv",
      bytes: fixtures.roll,
      timezone: "UTC",
    });
    await commitImport(t.store, preview.id);
    await rebuild(t.store, {
      mode: "full",
      parserVersion: "flex-v1",
      algorithmVersion: ALGORITHM_VERSION,
      signal: new AbortController().signal,
    });
  }

  it("serves the chain of a same-order roll from either strategy", async () => {
    await importRoll();
    const { buildId, projection } = active();
    const ids = projection.strategies.map((s) => s.id);
    expect(ids).toHaveLength(2);
    const responses = await Promise.all(
      ids.map((id) =>
        app.inject(`/api/strategies/${encodeURIComponent(id)}/roll-chain`),
      ),
    );
    const bodies = responses.map((r) => {
      expect(r.statusCode).toBe(200);
      return StrategyRollChainResponseSchema.parse(r.json());
    });
    expect(bodies[0]?.chain).toEqual(bodies[1]?.chain);
    const body = bodies[0];
    expect(body).toMatchObject({ buildId, stale: false });
    const chain = body?.chain;
    expect(chain?.steps.map((s) => s.contractLabel)).toEqual([
      "XYZ 2026-10-16 100 P",
      "XYZ 2026-11-20 95 P",
    ]);
    // Buy to close for -200 and sell to open for +300 in ORDER-ROLL.
    expect(chain?.hops).toEqual([
      expect.objectContaining({
        date: "2026-09-03",
        kind: "same-order",
        closeCash: "-200",
        openCash: "300",
        netCash: "100",
        runningNet: "100",
        daysExtended: 35,
        strikeMoved: "-5",
      }),
    ]);
    expect(chain).toMatchObject({
      currency: "USD",
      accounts: ["SIM-C"],
      underlyings: ["XYZ"],
      rolls: 1,
      rollsPriced: 1,
      netCredit: "100",
      // The export never shows the first put being opened.
      originalCredit: null,
      totalPremium: null,
      realized: null,
      cycleBroken: false,
    });
    expect(chain?.openLegs).toEqual([
      {
        strategyId: chain?.steps[1]?.strategyId,
        contractLabel: "XYZ 2026-11-20 95 P",
      },
    ]);
  });

  it("retains the same priced hop after combining both ends", async () => {
    await importRoll();
    const link = active().projection.links.find((l) => l.type === "roll");
    if (!link) throw new Error("Expected a roll");
    const { from, to } = link;
    await appendDecision(
      t.store,
      {
        author: "user",
        clientRequestId: "merge",
        kind: "group_merge",
        payload: { chosenStrategyId: from, mergedStrategyIds: [to] },
      },
      0,
    );
    await rebuild(t.store, {
      mode: "full",
      parserVersion: "flex-v1",
      algorithmVersion: ALGORITHM_VERSION,
      signal: new AbortController().signal,
    });
    expect(active().projection.strategies).toHaveLength(1);
    const response = await app.inject(`/api/strategies/${from}/roll-chain`);
    const body = StrategyRollChainResponseSchema.parse(response.json());
    expect(body.chain).toMatchObject({
      rolls: 1,
      netCredit: "100",
      steps: [{ strategyId: from }, { strategyId: to, ownerId: from }],
    });
    expect(
      (await app.inject("/api/analytics/roll-chains")).json(),
    ).toMatchObject({ chains: 1, totalRolls: 1, netCredit: "100" });
  });
  it("serves the chains inside a lifecycle", async () => {
    await importRoll();
    const cycles = active().projection.lifecycles?.lifecycles ?? [];
    expect(cycles.length).toBeGreaterThan(0);
    for (const cycle of cycles) {
      const response = await app.inject(
        `/api/lifecycles/${encodeURIComponent(cycle.id)}/roll-chain`,
      );
      expect(response.statusCode).toBe(200);
      const body = LifecycleRollChainResponseSchema.parse(response.json());
      expect(body.chains).toHaveLength(1);
      expect(
        body.chains[0]?.steps.some((s) =>
          cycle.componentIds.includes(s.strategyId),
        ),
      ).toBe(true);
    }
  });

  it("summarises chains with account and currency filters", async () => {
    await importRoll();
    const response = await app.inject("/api/analytics/roll-chains");
    expect(response.statusCode).toBe(200);
    const summary = RollChainSummarySchema.parse(response.json());
    expect(summary).toMatchObject({
      stale: false,
      basis: "broker",
      currency: "USD",
      accounts: ["SIM-C"],
      chains: 1,
      totalRolls: 1,
      rollsPriced: 1,
      averageRolls: "1",
      netCredit: "100",
    });
    expect(summary.rolled).toMatchObject({ closed: 0, pnl: null });
    const other = await app.inject(
      "/api/analytics/roll-chains?account=NOBODY&basis=reconstructed",
    );
    expect(other.json()).toMatchObject({
      basis: "reconstructed",
      currency: null,
      chains: 0,
      netCredit: null,
    });
    expect(
      (await app.inject("/api/analytics/roll-chains?currency=JPY")).statusCode,
    ).toBe(400);
    expect(
      (await app.inject("/api/analytics/roll-chains?surprise=1")).json(),
    ).toMatchObject({ code: "INVALID_ANALYTICS_QUERY" });
  });

  it("refuses a changed build and unknown ids, and returns null without a chain", async () => {
    const empty = await app.inject("/api/analytics/roll-chains");
    expect(empty.json()).toMatchObject({ buildId: null, chains: 0 });
    await importRoll();
    const { buildId, projection } = active();
    const id = encodeURIComponent(projection.strategies[0]?.id ?? "");
    for (const url of [
      `/api/strategies/${id}/roll-chain?expectedBuildId=old`,
      "/api/analytics/roll-chains?expectedBuildId=old",
    ]) {
      const changed = await app.inject(url);
      expect(changed.statusCode).toBe(409);
      expect(changed.json().code).toBe("ANALYTICS_BUILD_CHANGED");
    }
    const current = await app.inject(
      `/api/strategies/${id}/roll-chain?expectedBuildId=${buildId}`,
    );
    expect(current.statusCode).toBe(200);
    const missing = await app.inject("/api/strategies/nope/roll-chain");
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe("STRATEGY_NOT_FOUND");
    const noCycle = await app.inject("/api/lifecycles/nope/roll-chain");
    expect(noCycle.statusCode).toBe(404);
    expect(noCycle.json().code).toBe("LIFECYCLE_NOT_FOUND");
    expect(
      (await app.inject(`/api/strategies/${id}/roll-chain?expectedBuildId=`))
        .statusCode,
    ).toBe(400);
  });
});
