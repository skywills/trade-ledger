import { expect, it } from "vitest";
import {
  connectionGroups,
  connectionTimeline,
} from "../../src/web/lifecycles/connections.js";
import { call, execution } from "../fixtures/lifecycles.js";

it("indexes members once and orders comparable fills without quadratic rescans", () => {
  let reads = 0;
  const entries = Array.from({ length: 256 }, (_, i) => {
    const e = execution(String(i), call, "-1", "100", 1 + (i % 25), "open");
    const allocation = {
      strategyId: e.key,
      executionKey: e.key,
      role: "open" as const,
    };
    const member = {
      lifecycleId: e.key,
      get allocation() {
        reads++;
        return allocation;
      },
      quantity: "-1",
      netCash: "100",
      brokerPnl: null,
      estimated: false,
      sources: e.sources,
    };
    const suggestion = {
      id: e.key,
      callOpening: allocation,
      candidateLifecycleIds: [],
      quantity: "-1",
      sources: e.sources,
      reasons: [],
    };
    return { e, member, suggestion };
  });
  const members = entries.map((x) => x.member),
    executions = entries.map((x) => x.e);
  const groups = connectionGroups(
    entries.map((x) => x.suggestion),
    members,
    executions,
  );
  expect(groups).toHaveLength(entries.length);
  expect(groups.every((g) => g.members.length === 1)).toBe(true);
  expect(reads).toBeLessThan(20 * entries.length);
  let lookups = 0;
  const timed = executions.map((e) => ({
    ...e,
    get rawDateTime() {
      lookups++;
      return e.rawDateTime;
    },
  }));
  const result = connectionTimeline(members, timed);
  expect(result.uncertain).toBe(false);
  expect(result.rows.map((m) => m.lifecycleId)).toEqual(
    [...entries]
      .sort((a, b) => a.e.date.localeCompare(b.e.date))
      .map((x) => x.e.key),
  );
  expect(lookups).toBeLessThan(50 * entries.length);
});
