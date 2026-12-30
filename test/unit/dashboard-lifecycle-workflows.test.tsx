import {
  Children,
  isValidElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { aggregateAnalytics } from "../../src/server/analytics/aggregate.js";
import { projectLifecycles } from "../../src/server/lifecycles/project.js";
import { ExportQuerySchema } from "../../src/shared/analytics.js";
import { ApiError, request, requestJson, useJson } from "../../src/web/api.js";
import { ExportButton } from "../../src/web/dashboard/ExportButton.js";
import { ReviewNotebook } from "../../src/web/insights/ReviewNotebook.js";
import { ApplyRecommendedDialog } from "../../src/web/lifecycles/ApplyRecommendedDialog.js";
import { rebuildLifecycles } from "../../src/web/lifecycles/api.js";
import { BatchConnectionDialog } from "../../src/web/lifecycles/BatchConnectionDialog.js";
import { ConnectionDialog } from "../../src/web/lifecycles/ConnectionDialog.js";
import {
  applyRecommended,
  connectionSections,
  runConnectionBatch,
} from "../../src/web/lifecycles/connection-batch.js";
import { recommendedPositions } from "../../src/web/lifecycles/connection-queue.js";
import { LifecycleIssues } from "../../src/web/lifecycles/LifecycleIssues.js";
import {
  MembershipEditor,
  SourcePartitionEditor,
} from "../../src/web/lifecycles/MembershipEditor.js";
import { snapshot, execution as trade } from "../fixtures/analytics.js";
import { call, execution, fixture, stock } from "../fixtures/lifecycles.js";

vi.mock("react", async (original) => ({
  ...(await original<object>()),
  useState: vi.fn(),
  useRef: vi.fn(),
  useEffect: vi.fn(),
  useId: () => "field",
}));
vi.mock("../../src/web/api.js", async (original) => ({
  ...(await original<object>()),
  request: vi.fn(),
  requestJson: vi.fn(),
  useJson: vi.fn(),
}));
vi.mock("../../src/web/lifecycles/api.js", async (original) => ({
  ...(await original<object>()),
  rebuildLifecycles: vi.fn(),
}));
vi.mock("../../src/web/lifecycles/connection-batch.js", async (original) => ({
  ...(await original<object>()),
  runConnectionBatch: vi.fn(),
  applyRecommended: vi.fn(),
}));
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(useJson).mockReturnValue({
    status: "loading",
    data: null,
    error: null,
    reload: vi.fn(),
  });
});
afterEach(() => vi.unstubAllGlobals());

// Drive one component's handlers in Node. Keep state and refs across reads,
// running mount effects once for tests with fixed props.
function panel(render: () => ReactNode) {
  let index = 0;
  const values: unknown[] = [];
  function slot(initial: unknown) {
    const i = index++;
    if (i === values.length)
      values.push(typeof initial === "function" ? initial() : initial);
    return i;
  }
  vi.mocked(useState).mockImplementation(
    (initial?: unknown): [unknown, (next: unknown) => void] => {
      const i = slot(initial);
      return [
        values[i],
        (next: unknown) => {
          values[i] = typeof next === "function" ? next(values[i]) : next;
        },
      ];
    },
  );
  vi.mocked(useRef).mockImplementation(
    (initial) => values[slot({ current: initial })] as { current: unknown },
  );
  const cleanup: Array<() => void> = [];
  vi.mocked(useEffect).mockImplementation((effect) => {
    const dispose = effect();
    if (dispose) cleanup.push(dispose);
  });
  render();
  vi.mocked(useEffect).mockImplementation(() => {});
  function read() {
    index = 0;
    return render();
  }
  function control(tag: string, label?: string, n = 0) {
    type Props = {
      children?: ReactNode;
      disabled?: boolean;
      onClick?: () => void;
      onChange?: (e: { target: { value: string } }) => void;
    };
    const matches: Props[] = [];
    function visit(node: ReactNode) {
      Children.forEach(node, (child) => {
        if (!isValidElement<Props>(child)) return;
        if (child.type === tag && (!label || child.props.children === label))
          matches.push(child.props);
        visit(child.props.children);
      });
    }
    visit(read());
    const props = matches[n];
    if (!props || props.disabled)
      throw Error(`Missing or disabled ${label ?? tag}`);
    return props;
  }
  return {
    html: () => renderToStaticMarkup(read()),
    click: (name: string) => control("button", name).onClick?.(),
    change: (tag: string, n: number, value: string) =>
      control(tag, undefined, n).onChange?.({ target: { value } }),
    dispose: () => {
      for (const fn of cleanup) fn();
    },
  };
}
function setup() {
  const { ledger, projection } = fixture([
    ["stock", execution("shares", stock, "200", "-20000", 1, "open")],
    ["calls", execution("opening", call, "-2", "160", 2, "open")],
    ["calls", execution("partial", call, "1", "-30", 3, "close")],
  ]);
  const p = projectLifecycles(ledger, projection, []);
  const data = {
    lifecycles: p,
    connectionExecutions: ledger.executions,
    watermark: 5,
    buildId: "build",
    generatedAt: "",
    ledgerId: ledger.id,
    stale: false,
    rebuildRequired: false,
  };
  const groups = connectionSections(data)[0]?.groups ?? [];
  const group = groups[0];
  const suggestion = p.suggestions[0];
  const target = group?.candidateIds[0];
  const source = group?.members[0]?.lifecycleId;
  if (!group || !suggestion || !target || !source)
    throw Error("Expected a suggested call attachment");
  const props = {
    executions: ledger.executions,
    disabled: false,
    candidates: p.lifecycles,
    save: vi.fn(),
  };
  return { data, groups, group, suggestion, target, source, props };
}
it("splits short contracts with signed quantities and holds back a fractional close", () => {
  const { group, props, suggestion, target, source } = setup();
  const view = panel(() =>
    MembershipEditor({
      ...props,
      suggestion,
      callMembers: group.members,
      openingCash: "160",
    }),
  );
  view.click("Split contracts");
  view.change("select", 1, target);
  view.click("Preview attachment");
  expect(view.html()).toContain("different lifecycle");
  view.change("select", 1, source);
  view.change("input", 0, "0.5");
  view.click("Preview attachment");
  expect(view.html()).toContain("positive whole number");
  view.change("input", 0, "1");
  view.click("Preview attachment");
  expect(view.html()).toContain("partial · 1 contract · cash -30 USD");
  expect(
    view
      .html()
      .match(
        /100 shares reserved · opening cash 80 USD · cash moving now 80 USD/g,
      ),
  ).toHaveLength(2);
  view.click("Accept attachment and rebuild");
  expect(props.save).toHaveBeenCalledWith("lifecycle_attachment", {
    opening: suggestion.callOpening,
    targets: [
      { lifecycleId: target, quantity: "-1" },
      { lifecycleId: source, quantity: "-1" },
    ],
  });
});
it("validates a complete source partition before saving only the selected source", () => {
  const { props, group, target, source } = setup();
  const view = panel(() =>
    SourcePartitionEditor({ ...props, members: group.members }),
  );
  view.change("select", 0, "1");
  expect(view.html()).toContain("Allocate all 1 units");
  view.change("select", 0, "0");
  view.click("Add allocation");
  view.change("select", 2, target);
  view.change("input", 1, "1");
  view.click("Preview membership");
  expect(view.html()).toContain("must equal the complete source quantity");
  view.change("input", 0, "1");
  view.click("Preview membership");
  expect(view.html().match(/1 units; cash 80/g)).toHaveLength(2);
  view.click("Save membership and rebuild");
  expect(props.save).toHaveBeenCalledWith("lifecycle_membership", {
    assignments: [source, target].map((lifecycleId) => ({
      lifecycleId,
      quantity: "-1",
      allocation: group.members[0]?.allocation,
    })),
  });
});
it("links allocation and source owners, falling back to strategy, decision and raw keys", () => {
  const { data, source } = setup();
  const issue = {
    severity: "warning" as const,
    code: "CONSERVATION",
    sources: [],
  };
  const issues = [
    { ...issue, key: 'lifecycle:conservation:["calls","opening","open"]' },
    { ...issue, key: 'lifecycle:conservation:["old/id","missing","open"]' },
    { ...issue, key: "lifecycle:conservation:broken" },
    { ...issue, key: "lifecycle:decision:rev/1" },
    { ...issue, key: "source", sources: [{ importId: "imp", rowNumber: 2 }] },
    { ...issue, key: `lifecycle:campaign-conflict:${source}` },
  ];
  const html = renderToStaticMarkup(
    <LifecycleIssues
      projection={{ ...data.lifecycles, issues }}
      buildId="b/1"
    />,
  );
  expect(
    html.split(
      `/lifecycles/${encodeURIComponent(source)}?expectedBuildId=b%2F1`,
    ),
  ).toHaveLength(4);
  expect(html).toContain("/strategies/old%2Fid?expectedBuildId=b%2F1");
  expect(html).toContain("/review?decisionId=rev%2F1");
  expect(html).toContain("/imports?import=imp&amp;row=2");
  expect(html).toContain("lifecycle:conservation:broken");
});
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
it.each([6, 7])(
  "retries a failed rebuild without writing twice and checks undo at watermark %i",
  async (watermark) => {
    const { data, group } = setup();
    const context = {
      ...data,
      ...data.lifecycles,
      executions: data.connectionExecutions,
      group,
    };
    const onDismiss = vi.fn();
    vi.mocked(request)
      .mockResolvedValueOnce({ valid: true, watermark: 5 })
      .mockResolvedValue({ ...data, watermark });
    vi.mocked(requestJson).mockResolvedValue({
      decision: { id: "saved", sequence: 6 },
    });
    vi.mocked(rebuildLifecycles).mockRejectedValueOnce(Error("offline"));
    const view = panel(() => ConnectionDialog({ context, onDismiss }));
    await settle();
    view.click("Confirm connection");
    await settle();
    expect(view.html()).toContain("Your decision was saved");
    view.click("Retry journal update");
    await settle();
    expect(view.html()).toContain("Connection confirmed");
    view.click("Undo connection");
    await settle();
    if (watermark !== 6) {
      expect(view.html()).toContain("Other changes were saved");
      expect(requestJson).toHaveBeenCalledTimes(1);
      view.dispose();
      return;
    }
    expect(requestJson).toHaveBeenLastCalledWith(
      "/api/decisions",
      expect.anything(),
      "POST",
      expect.objectContaining({
        supersedesId: "saved",
        kind: "rejection",
        expectedWatermark: 6,
      }),
    );
    expect(view.html()).toContain("Connection undone");
    view.click("Done");
    expect(onDismiss).toHaveBeenCalledWith(undefined, true, false);
    view.dispose();
  },
);
it("retains the saved batch on retry and reports completed keys when dismissed", async () => {
  const { data, groups, group } = setup();
  const onDismiss = vi.fn();
  vi.mocked(runConnectionBatch)
    .mockImplementationOnce(async (batch, _, progress) => {
      progress?.("Updating");
      for (const item of batch.items) {
        item.status = "saved";
        item.receipt = { id: "saved", sequence: 6 };
      }
      throw Error("offline");
    })
    .mockImplementationOnce(async (batch) => {
      for (const item of batch.items) item.status = "complete";
    });
  const view = panel(() =>
    BatchConnectionDialog({ data, groups, separate: false, onDismiss }),
  );
  view.click("Confirm connections");
  await settle();
  expect(view.html()).toContain("Saved · journal update pending");
  view.click("Retry remaining connections");
  await settle();
  expect(vi.mocked(runConnectionBatch).mock.calls[1]?.[0]).toBe(
    vi.mocked(runConnectionBatch).mock.calls[0]?.[0],
  );
  expect(view.html()).toContain("1 of 1 connections resolved");
  view.click("Done");
  expect(onDismiss).toHaveBeenCalledWith(true, [group.key]);
  view.dispose();
});
it("refreshes after a stale recommendation and cancels observation on close", async () => {
  const { data, groups, target } = setup();
  const position = {
    title: "XYZ shares",
    lifecycleId: target,
    groups,
    applicable: { connect: groups, separate: [] },
    blockedBy: null,
  };
  const onDismiss = vi.fn();
  vi.mocked(applyRecommended).mockRejectedValue(
    new ApiError("STALE_BUILD", "stale", 409),
  );
  const view = panel(() =>
    ApplyRecommendedDialog({ data, position, onDismiss }),
  );
  view.click("Confirm");
  await settle();
  expect(view.html()).toContain("Your journal changed");
  expect(view.html()).toContain("completed decisions remain saved");
  view.click("Done");
  expect(onDismiss).toHaveBeenCalledWith(true);
  view.dispose();
  expect(vi.mocked(applyRecommended).mock.calls[0]?.[4]?.aborted).toBe(true);
});
it("shows the total impact of apply-all and applies each position only after confirmation", async () => {
  const { data: plain, target } = setup();
  const data = {
    ...plain,
    lifecycles: {
      ...plain.lifecycles,
      suggestions: plain.lifecycles.suggestions.map((s) => ({
        ...s,
        plan: {
          action: "connect" as const,
          reason: "COVERED" as const,
          lifecycleId: target,
        },
      })),
    },
  };
  const positions = recommendedPositions(connectionSections(data), data).ready;
  expect(positions).toHaveLength(1);
  const onDismiss = vi.fn();
  vi.mocked(applyRecommended).mockResolvedValue(data);
  const view = panel(() =>
    ApplyRecommendedDialog({ data, positions, onDismiss }),
  );
  expect(view.html()).toContain("Apply all recommended: connect 1");
  expect(view.html()).toContain(
    "This saves 1 decision across 1 underlying: 1 connection connected, 0 kept separate.",
  );
  expect(view.html()).toContain(`XYZ · ${positions[0]?.title}`);
  expect(applyRecommended).not.toHaveBeenCalled();
  view.click("Confirm");
  await settle();
  expect(applyRecommended).toHaveBeenCalledTimes(1);
  expect(vi.mocked(applyRecommended).mock.calls[0]?.[1].lifecycleId).toBe(
    target,
  );
  expect(view.html()).toContain("The trade history is updated.");
  view.click("Done");
  expect(onDismiss).toHaveBeenCalledWith(true);
  view.dispose();
});
it("saves trimmed, unique review tags and keeps a scoped draft after a failed save", async () => {
  const journal = snapshot();
  journal.ledger.executions.push(trade());
  const data = aggregateAnalytics(journal, {
    currency: "USD",
    basis: "broker",
    unit: "strategy",
  });
  const drafts = new Map<string, string>();
  const review = {
    buildId: "previous",
    notes: "Check timing",
    filters: data.filters,
    tags: ["exit"],
    discipline: "partial",
  };
  vi.mocked(useJson).mockReturnValue({
    status: "ready",
    data: {
      items: [
        {
          id: "r",
          review,
          savedAt: "2026-01-01",
          closed: 1,
          missing: 0,
          pnl: "35",
        },
      ],
      total: 12,
    },
    error: null,
    reload: vi.fn(),
  });
  const view = panel(() =>
    ReviewNotebook({ data, notes: "", drafts, scope: "USD" }),
  );
  view.click("Save review");
  expect(view.html()).toContain("Add a review first");
  expect(requestJson).not.toHaveBeenCalled();
  view.change("input", 3, " timing , exit, timing, ");
  view.change("select", 0, "followed");
  vi.mocked(requestJson).mockRejectedValueOnce(Error("Could not save notes"));
  view.click("Save review");
  await settle();
  expect(view.html()).toContain("Could not save notes");
  expect(JSON.parse(drafts.get("fields:USD") ?? "{}")).toMatchObject({
    discipline: "followed",
  });
  view.click("Save review");
  await settle();
  expect(requestJson).toHaveBeenLastCalledWith(
    "/api/insights/reviews",
    expect.anything(),
    "POST",
    expect.objectContaining({
      tags: ["timing", "exit"],
      buildId: data.buildId,
      filters: data.filters,
    }),
  );
  expect(view.html()).toContain("Review saved.");
  expect(view.html()).toContain("preset=all");
  expect(view.html()).toContain("Older reviews");
  expect(view.html()).toContain("Check timing");
});
it("clears drill filters when exporting another dataset and offers refresh on stale builds", async () => {
  const query = ExportQuerySchema.parse({
    dataset: "strategies",
    currency: "USD",
    expectedBuildId: "old",
    scope: "current-open",
    outcome: "loss",
    groupBy: "underlying",
    group: "XYZ",
  });
  const onRefresh = vi.fn();
  const fetch = vi
    .fn()
    .mockResolvedValue(
      Response.json(
        { code: "ANALYTICS_BUILD_CHANGED", message: "Build changed" },
        { status: 409 },
      ),
    );
  vi.stubGlobal("fetch", fetch);
  const view = panel(() =>
    ExportButton({ query, dataset: query.dataset, onRefresh }),
  );
  view.change("select", 0, "transactions");
  await view.click("Export CSV");
  expect(
    Object.fromEntries(
      new URL(fetch.mock.calls[0]?.[0], "https://example.test").searchParams,
    ),
  ).toEqual({
    unit: "lifecycle",
    currency: "USD",
    basis: "broker",
    scope: "closed",
    dataset: "transactions",
    expectedBuildId: "old",
  });
  expect(view.html()).toContain("Build changed");
  view.click("Refresh analytics");
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(view.html()).not.toContain("Build changed");
});
