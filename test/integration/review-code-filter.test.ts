import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { activeBuildMeta } from "../../src/server/builds/service.js";
import { registerReviewRoutes } from "../../src/server/http/routes-review.js";
import { analyticsApp } from "../helpers/analytics-app.js";

type TestApp = Awaited<ReturnType<typeof analyticsApp>>;

const REASONS = [
  "MISSING_OPENING",
  "SPREAD_CANDIDATE",
  "UNRESOLVED",
  "SPREAD_CANDIDATE",
  "SPREAD_CANDIDATE",
];

describe("GET /api/review code filter", () => {
  let t: TestApp;

  beforeEach(async () => {
    t = await analyticsApp();
    await registerReviewRoutes(t.app, t.store);
    const { buildId } = activeBuildMeta(t.store);
    const insert = t.store.db.prepare(
      "INSERT INTO review_items(build_id,stable_issue_key,reason,source_references_json,candidate_json,severity) VALUES(?,?,?,'[]','{}','warning')",
    );
    REASONS.forEach((reason, index) => {
      insert.run(buildId, `k${index}`, reason);
    });
  });

  afterEach(async () => {
    await t.close();
  });

  async function codes(query: string) {
    const response = await t.app.inject(`/api/review${query}`);
    expect(response.statusCode).toBe(200);
    const body = response.json();
    return {
      total: body.total as number,
      codes: (body.items as Array<{ code: string }>).map((item) => item.code),
    };
  }

  it("returns every code without a filter", async () => {
    expect((await codes("")).total).toBe(5);
  });

  it("keeps only the requested code and counts only those", async () => {
    expect(await codes("?code=SPREAD_CANDIDATE&pageSize=2")).toEqual({
      total: 3,
      codes: ["SPREAD_CANDIDATE", "SPREAD_CANDIDATE"],
    });
    expect(await codes("?code=SPREAD_CANDIDATE&pageSize=2&page=2")).toEqual({
      total: 3,
      codes: ["SPREAD_CANDIDATE"],
    });
  });

  it("leaves the excluded code out of the items and the total", async () => {
    expect(await codes("?excludeCode=SPREAD_CANDIDATE")).toEqual({
      total: 2,
      codes: ["MISSING_OPENING", "UNRESOLVED"],
    });
  });

  it("accepts several comma-separated codes", async () => {
    expect((await codes("?code=UNRESOLVED,MISSING_OPENING")).total).toBe(2);
    expect(
      (await codes("?excludeCode=UNRESOLVED,SPREAD_CANDIDATE")).codes,
    ).toEqual(["MISSING_OPENING"]);
  });

  it.each([
    "?code=",
    "?code=bad%20code",
    "?excludeCode=A,,B",
    "?code=A&excludeCode=B",
    `?code=${"A".repeat(65)}`,
  ])("rejects %s", async (query) => {
    const response = await t.app.inject(`/api/review${query}`);
    expect(response.statusCode).toBe(400);
    expect(response.json().code).toBe("INVALID_INPUT");
  });
});
