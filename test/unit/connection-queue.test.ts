import { expect, it, vi } from "vitest";
import { projectLifecycles } from "../../src/server/lifecycles/project.js";
import type { ConnectionPlan } from "../../src/shared/lifecycles.js";
import {
  type ConnectionData,
  type ConnectionSection,
  connectionSections,
} from "../../src/web/lifecycles/connection-batch.js";
import {
  applyAllRecommended,
  focusFromHash,
  pendingConnectionCount,
  plural,
  queueSummary,
  recommendedPositions,
  recommendedTotals,
  sectionAnchor,
  stepSections,
} from "../../src/web/lifecycles/connection-queue.js";
import {
  type ConnectionGroup,
  reviewLabel,
} from "../../src/web/lifecycles/connections.js";
import { call, execution, fixture, stock } from "../fixtures/lifecycles.js";

function group(key: string, affected: string[]): ConnectionGroup {
  return { key, affectedIds: affected } as unknown as ConnectionGroup;
}
function section(underlying: string, count: number, account = "A") {
  return {
    key: JSON.stringify([underlying, account, "USD"]),
    underlying,
    account,
    currency: "USD",
    groups: Array.from({ length: count }, (_, i) =>
      group(`${underlying}:${account}:${i}`, [`${underlying}-shares`]),
    ),
  } satisfies ConnectionSection;
}

it("pluralises counts, including decimal strings and irregular forms", () => {
  expect(plural(1, "connection")).toBe("1 connection");
  expect(plural(0, "connection")).toBe("0 connections");
  expect(plural(54, "connection")).toBe("54 connections");
  expect(plural("1", "contract")).toBe("1 contract");
  expect(plural("-1", "contract")).toBe("-1 contract");
  expect(plural("2.5", "share")).toBe("2.5 shares");
  expect(plural(2, "entry", "entries")).toBe("2 entries");
});

it("summarises the queue by underlying without rendering any row", () => {
  const sections = [
    section("AAA", 3),
    section("BBB", 1),
    section("AAA", 2, "B"),
  ];
  const summary = queueSummary(sections);
  expect(summary.total).toBe(6);
  expect(summary.affected).toBe(2);
  expect(summary.underlyings).toEqual([
    { key: sections[0]?.key, label: "AAA (A)", count: 3 },
    { key: sections[1]?.key, label: "BBB", count: 1 },
    { key: sections[2]?.key, label: "AAA (B)", count: 2 },
  ]);
});

it("steps the queue by connection count, cutting a long underlying", () => {
  const sections = [section("AAA", 7), section("BBB", 30), section("CCC", 17)];
  const first = stepSections(sections, null, 10);
  expect(
    first.visible.map((v) => [v.section.underlying, v.groups.length]),
  ).toEqual([
    ["AAA", 7],
    ["BBB", 3],
  ]);
  expect(first.remaining).toBe(44);
  const all = stepSections(sections, null, 60);
  expect(all.remaining).toBe(0);
  expect(all.visible).toHaveLength(3);
});

it("limits the queue to one underlying when focused and ignores a resolved focus", () => {
  const sections = [section("AAA", 7), section("BBB", 30)];
  const focused = stepSections(sections, sections[1]?.key ?? null, 10);
  expect(focused.visible.map((v) => v.section.underlying)).toEqual(["BBB"]);
  expect(focused.remaining).toBe(20);
  expect(stepSections(sections, "gone", 10).visible).toHaveLength(2);
});

it("resolves a deep-link hash to the queue or one underlying", () => {
  const sections = [section("AAA", 1), section("BRK B", 1)];
  expect(focusFromHash("", sections)).toBeNull();
  expect(focusFromHash("#other", sections)).toBeNull();
  expect(focusFromHash("#connections", sections)).toEqual({ key: null });
  const anchor = sectionAnchor(sections[1] as ConnectionSection);
  expect(anchor).toBe("connections-BRK%20B-A-USD");
  expect(focusFromHash(`#${anchor}`, sections)).toEqual({
    key: sections[1]?.key,
  });
  expect(focusFromHash("#connections-AAA", sections)).toEqual({
    key: sections[0]?.key,
  });
  expect(focusFromHash("#connections-ZZZ", sections)).toEqual({ key: null });
});

function queueData(plans: Record<string, Omit<ConnectionPlan, "lifecycleId">>) {
  const { ledger, projection } = fixture([
    ["shares", execution("shares", stock, "100", "-10000", 1, "open")],
    [
      "late",
      execution(
        "late",
        { ...call, key: "late", conid: "4" },
        "-1",
        "80",
        4,
        "open",
      ),
    ],
    ["early", execution("early", call, "-1", "70", 2, "open")],
  ]);
  const p = projectLifecycles(ledger, projection, []);
  const target = p.suggestions[0]?.candidateLifecycleIds[0] ?? "";
  return {
    buildId: "build",
    ledgerId: ledger.id,
    stale: false,
    watermark: 0,
    generatedAt: "",
    rebuildRequired: false,
    lifecycles: {
      ...p,
      suggestions: p.suggestions.map((s) => {
        const plan = plans[s.callOpening.executionKey];
        return plan ? { ...s, plan: { lifecycleId: target, ...plan } } : s;
      }),
    },
    connectionExecutions: ledger.executions,
  } as ConnectionData;
}
const covered = { action: "connect", reason: "COVERED" } as const;
const kept = { action: "separate", reason: "HELD_BY_EARLIER_CALL" } as const;
const manual = { action: "manual", reason: "PARTIAL" } as const;

it("collects every unblocked recommendation and totals its impact", () => {
  const data = queueData({ early: covered, late: kept });
  const { ready, waiting } = recommendedPositions(
    connectionSections(data),
    data,
  );
  expect(ready).toHaveLength(1);
  expect(waiting).toBe(0);
  expect(pendingConnectionCount(data)).toBe(2);
  expect(pendingConnectionCount({ ...data, lifecycles: null })).toBe(0);
  expect(recommendedTotals(ready)).toEqual({
    connect: 1,
    separate: 1,
    underlyings: 1,
    lifecycles: new Set(ready[0]?.groups.flatMap((g) => g.affectedIds)).size,
  });
});

it("leaves blocked and needs-your-choice connections out of apply all", () => {
  const data = queueData({ early: manual, late: covered });
  const { ready, waiting } = recommendedPositions(
    connectionSections(data),
    data,
  );
  expect(ready).toHaveLength(0);
  expect(waiting).toBe(2);
});

it("applies each confirmed position in order on the latest journal state", async () => {
  const data = queueData({ early: covered, late: kept });
  const { ready } = recommendedPositions(connectionSections(data), data);
  const next = { ...data, watermark: 2 };
  const applyOne = vi.fn().mockResolvedValue(next);
  const progress = vi.fn();
  await applyAllRecommended(
    data,
    [...ready, ...ready],
    undefined,
    progress,
    undefined,
    applyOne,
  );
  expect(applyOne).toHaveBeenCalledTimes(2);
  expect(applyOne.mock.calls[0]?.[0]).toBe(data);
  expect(applyOne.mock.calls[1]?.[0]).toBe(next);
  applyOne.mock.calls[1]?.[3]("Saving");
  expect(progress).toHaveBeenLastCalledWith("Position 2 of 2 · XYZ: Saving");
});

it("stops when a later recommendation no longer matches what was confirmed", async () => {
  const data = queueData({ early: covered, late: kept });
  const { ready } = recommendedPositions(connectionSections(data), data);
  const changed = queueData({ early: covered, late: covered });
  const applyOne = vi.fn().mockResolvedValue(changed);
  await expect(
    applyAllRecommended(
      data,
      [...ready, ...ready],
      undefined,
      undefined,
      undefined,
      applyOne,
    ),
  ).rejects.toThrow("recommendation for XYZ changed");
  expect(applyOne).toHaveBeenCalledTimes(1);
});

it("labels review reasons in plain language instead of raw codes", () => {
  expect(reviewLabel(["PENDING_CALL_ATTACHMENT"])).toBe(
    "Confirm whether these calls belong to your shares",
  );
  expect(reviewLabel(["MISSING_PRICE", "unresolved"])).toBe(
    "Missing price · Unresolved",
  );
});
