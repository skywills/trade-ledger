import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/web/api.js";
import { InteractionCard } from "../../src/web/chat/InteractionCard.js";
import { ImportsPage } from "../../src/web/imports/ImportsPage.js";
import { JournalFilterBar } from "../../src/web/journal/JournalFilterBar.js";
import { JournalPage } from "../../src/web/journal/JournalPage.js";
import { readJournalView } from "../../src/web/journal/query.js";
import { StrategyNotes } from "../../src/web/journal/StrategyNotes.js";
import {
  BackupsPanel,
  Verify,
} from "../../src/web/maintenance/BackupsPanel.js";
import { ModelsPanel } from "../../src/web/maintenance/ModelsPanel.js";
import { ResetJournal } from "../../src/web/maintenance/ResetJournal.js";
import { DecisionEditor } from "../../src/web/review/DecisionEditor.js";
import { decisionKindLabel } from "../../src/web/review/decision-input.js";
import { TransactionsPage } from "../../src/web/transactions/TransactionsPage.js";

const api = vi.hoisted(() => ({
  remote: vi.fn(),
  reload: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  upload: vi.fn(),
  poll: vi.fn(),
  query: vi.fn(),
  navigate: vi.fn(),
  options: vi.fn(),
  saved: vi.fn(),
}));
vi.mock("../../src/web/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/web/api.js")>()),
  useJson: api.remote,
  request: api.read,
  requestJson: api.write,
  requestMultipart: api.upload,
  pollJob: api.poll,
  useJobSignal: () => () => new AbortController().signal,
}));
vi.mock("../../src/web/navigation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/web/navigation.js")>()),
  useQuery: api.query,
  navigate: api.navigate,
}));
// The digest has its own tests; here the shared `useJson` stub would feed it
// the comparison response.
vi.mock("../../src/web/insights/ImportDigest.js", () => ({
  ImportDigest: () => null,
}));
vi.mock("../../src/web/review/useDecisionOptions.js", () => ({
  useDecisionOptions: api.options,
}));
vi.mock("../../src/web/review/DecisionHistory.js", () => ({
  notifyDecisionSaved: api.saved,
}));

// Retain hook values between shallow renders so the tests can exercise the
// returned event handlers. Nested elements use normal React server rendering.
const hooks = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  active: false,
}));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  function state(initial: unknown) {
    const i = hooks.cursor++;
    const slots = hooks.slots;
    if (!(i in slots))
      slots[i] = typeof initial === "function" ? initial() : initial;
    return [
      slots[i],
      (next: unknown) => {
        slots[i] = typeof next === "function" ? next(slots[i]) : next;
      },
    ];
  }
  return {
    ...react,
    get useState() {
      return hooks.active ? state : react.useState;
    },
    get useRef() {
      return hooks.active
        ? (current: unknown) => state({ current })[0]
        : react.useRef;
    },
    get useEffect() {
      return hooks.active ? () => undefined : react.useEffect;
    },
  };
});
type Control = {
  children?: ReactNode;
  "aria-label"?: string;
  disabled?: boolean;
  value?: string;
  onClick?: () => unknown;
  onSubmit?: (event: { preventDefault: () => void }) => void;
  onChange?: (event: { target: { value: string } }) => void;
  onDrop?: (event: {
    preventDefault: () => void;
    dataTransfer: { files: File[] };
  }) => void;
};
function* controls(tree: ReactNode): Generator<ReactElement<Control>> {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<Control>(child)) continue;
    yield child;
    yield* controls(child.props.children);
  }
}
function form(component: () => ReactElement) {
  function render() {
    hooks.cursor = 0;
    hooks.active = true;
    try {
      return component();
    } finally {
      hooks.active = false;
    }
  }
  function find(name: string) {
    const element = Array.from(controls(render())).find(
      ({ type, props }) =>
        props["aria-label"] === name ||
        type === name ||
        (type === "button" && props.children === name),
    );
    if (!element) throw new Error(`Missing ${name}`);
    return element.props;
  }
  return {
    html: () => renderToStaticMarkup(render()),
    find,
    click: (name: string) => {
      const c = find(name);
      expect(c.disabled).toBeFalsy();
      return c.onClick?.();
    },
    change: (name: string, value: string) =>
      find(name).onChange?.({ target: { value } }),
    submit: () => find("form").onSubmit?.({ preventDefault: vi.fn() }),
  };
}
function ready(data: unknown) {
  return { status: "ready", data, error: null, reload: api.reload };
}
beforeEach(() => {
  vi.resetAllMocks();
  hooks.slots = [];
  api.query.mockReturnValue(new URLSearchParams());
});
describe("CSV imports", () => {
  const first = {
    id: "file/a",
    committable: true,
    counts: { executions: 5, lots: 1, cashTransactions: 2, quarantined: 1 },
    capabilities: ["trades"],
    issues: [{ key: "warning", severity: "warning", code: "MISSING_DATE" }],
    accounts: ["SIM-A"],
    activity: { from: "2026-08-14", to: "2026-09-30" },
  };
  const second = { ...first, id: "b", accounts: [], activity: null };
  function upload() {
    api.remote.mockImplementation((url: string) =>
      url.endsWith("/summary")
        ? ready({
            before: {
              id: "old/build",
              groups: [
                { account: "A", currency: "USD", brokerPnl: "0.1000001" },
                { account: "B", currency: "MYR", brokerPnl: null },
              ],
            },
            after: {
              id: "new",
              groups: [
                { account: "A", currency: "USD", brokerPnl: "0.3000002" },
                { account: "C", currency: "EUR", brokerPnl: "-2.50" },
              ],
            },
            changedExecutions: 2,
            breakdown: {
              added: 1,
              removed: 0,
              revised: 0,
              allocation: 1,
              evidence: 0,
            },
          })
        : ready({ page: 1, items: [], total: 0, buildId: "new" }),
    );
    api.read.mockResolvedValue({ buildId: "old/build" });
    api.upload.mockResolvedValue({ previews: [first, second] });
    const page = ImportsPage();
    const view = form(() => page.type(page.props));
    const drop = (...files: File[]) =>
      view
        .find("Upload area")
        .onDrop?.({ preventDefault: vi.fn(), dataTransfer: { files } });
    drop(new File(["bad"], "skip.txt"));
    expect(view.html()).toContain("Only .csv");
    drop(
      new File(["a"], "one.CSV"),
      new File([new Uint8Array(1024)], "two.csv"),
    );
    return view;
  }
  it("commits each validated file before rebuilding once and links the prior build", async () => {
    const view = upload();
    api.write
      .mockResolvedValueOnce({ duplicate: true })
      .mockResolvedValueOnce({ duplicate: false })
      .mockResolvedValueOnce({ jobId: "job" });
    api.poll.mockResolvedValue({ status: "complete" });
    expect(view.html()).toContain("1.0 KB");
    const done = view.click("Confirm import");
    expect(view.html()).toContain("Uploading and validating");
    await done;
    expect(
      api.upload.mock.calls[0]?.[2].getAll("files").map((f: File) => f.name),
    ).toEqual(["one.CSV", "two.csv"]);
    expect(api.write.mock.calls.map(([url]) => url)).toEqual([
      "/api/imports/file%2Fa/commit",
      "/api/imports/b/commit",
      "/api/builds",
    ]);
    expect(api.poll).toHaveBeenCalledWith("job", undefined, {
      signal: expect.any(AbortSignal),
    });
    expect(view.html()).toContain(
      "Import complete. New files: 1. Already imported: 1. Build complete.",
    );
    expect(view.html()).toContain(
      "/maintenance?compare=old%2Fbuild&amp;expectedBuildId=new",
    );
    expect(view.html()).toContain("2 executions changed");
    expect(view.html()).toContain(
      "1 new · 1 existing re-evaluated (1 regrouped). This count covers the whole journal",
    );
    expect(view.html()).toContain(
      'Account SIM-A · Activity <time dateTime="2026-08-14/2026-09-30">',
    );
    expect(view.html()).toContain(
      "Account not found in file · No dated activity found",
    );
    expect(view.html()).toContain("Quarantined rows are lines the importer");
    expect(view.html()).toContain(
      'A · USD</dt><dd><span title="Exact: 0.2000001">+0.20</span>',
    );
    expect(view.html()).toContain("B · MYR</dt><dd>Unavailable");
    expect(view.html()).toContain("C · EUR</dt><dd>-2.50</dd>");
    expect(api.reload).toHaveBeenCalledOnce();
  });
  it("stops the whole batch when one preview is invalid", async () => {
    const view = upload();
    api.upload.mockResolvedValue({
      previews: [first, { ...second, committable: false }],
    });
    await view.click("Confirm import");
    expect(api.write).not.toHaveBeenCalled();
    expect(view.html()).toContain("No files were committed");
    expect(view.html()).toContain("Warning: Missing date");
  });
  it("identifies the failed file after a partial commit", async () => {
    const view = upload();
    api.write
      .mockResolvedValueOnce({ duplicate: false })
      .mockRejectedValueOnce(new Error("offline"));
    await view.click("Confirm import");
    expect(view.html()).toContain(
      "Could not confirm two.csv. offline Retry the import",
    );
    expect(api.poll).not.toHaveBeenCalled();
  });
  it("keeps both pagination parameters through row drilldown and hides empty fields", () => {
    const query = new URLSearchParams("import=a%2Fb&listPage=2&page=3");
    api.query.mockReturnValue(query);
    const row = {
      id: "r",
      rowNumber: 110,
      kind: "execution",
      section: "Trades",
      fields: { symbol: "ABC", unused: "" },
      issues: [{ key: "1", severity: "warning", code: "NO_DATE" }],
    };
    api.remote.mockImplementation((path: string) =>
      ready(
        path.endsWith("/110")
          ? row
          : path.includes("rows?")
            ? { items: [row], page: 3, total: 110, pageSize: 50 }
            : { filename: "flex.csv" },
      ),
    );
    expect(renderToStaticMarkup(<ImportsPage />)).toContain(
      "import=a%2Fb&amp;page=3&amp;listPage=2&amp;row=110",
    );
    query.set("row", "110");
    const html = renderToStaticMarkup(<ImportsPage />);
    expect(html).toContain("Warning · No date");
    expect(html).toContain("<dd>ABC</dd>");
    expect(html).not.toContain("unused");
    expect(html).toContain("page=3&amp;listPage=2");
  });
});
const strategy = {
  id: "s",
  description: "ABC call",
  currency: "USD",
  status: "partially_closed",
  positions: [{ quantity: "3" }],
  brokerPnl: "1.25",
  openingAmount: "-5",
  reconstructedPnl: null,
};
describe("manual decisions", () => {
  const runSummary = {
    id: "run-1",
    status: "complete",
    createdAt: "2026-01-01T00:00:00Z",
    threadId: null,
    pendingProposals: 2,
  };
  function editor(props: { advancedOnly?: boolean } = {}) {
    const executions = ["ABC", "XYZ"].map((symbol, i) => ({
      key: symbol,
      instrument: { symbol },
      quantity: "3",
      netCash: "-9",
      brokerPnl: null,
      sources: [{ importId: "file", rowNumber: i + 2 }],
    }));
    api.options.mockImplementation((url: string) => ({
      status: "ready",
      reload: api.reload,
      items: url.includes("transactions")
        ? executions
        : url.includes("imports")
          ? [{ id: "file", filename: "flex.csv" }]
          : url.includes("analysis")
            ? [runSummary]
            : [strategy, { ...strategy, id: "t", description: "XYZ put" }],
    }));
    return form(() => DecisionEditor({ fixedStrategyId: "s", ...props }));
  }
  it.each([
    [
      "manual_allocation",
      {
        "Source execution": "ABC",
        "Allocated quantity": "2",
        "Allocated cash": "-6",
      },
      "Allocate 2 of ABC (cash -6) to ABC call",
    ],
    [
      "identity_binding",
      {
        "Source execution": "ABC",
        "Matching label": "new",
        "Expected quantity": "5",
      },
      "Match ABC (qty 5) under the label new",
    ],
    ["group_explicit", { "Source execution": "ABC" }, "Move ABC into ABC call"],
    [
      "lifecycle",
      {
        "Source execution": "ABC",
        "Target execution": "XYZ",
        "Lifecycle event": "roll",
      },
      "Roll from ABC to XYZ",
    ],
    [
      "import_exclusion",
      { Import: "file" },
      "Leave out imported file flex.csv",
    ],
    ["import_inclusion", { Import: "file" }, "Restore imported file flex.csv"],
    [
      "rejection",
      { "Evidence reference": " abc ", Reason: "duplicate" },
      "Dismiss suggestions based on evidence abc",
    ],
  ] as const)(
    "requires confirmation before saving %s",
    async (kind, fields, summary) => {
      const view = editor();
      view.change("What do you want to do?", kind);
      for (const [name, value] of Object.entries(fields))
        view.change(name, value);
      view.click("Preview change");
      expect(view.html()).toContain(summary);
      expect(api.write).not.toHaveBeenCalled();
      api.write.mockResolvedValue({ decision: { sequence: 8, kind } });
      view.click("Confirm change");
      await Promise.resolve();
      expect(api.write).toHaveBeenCalledWith(
        "/api/decisions",
        expect.anything(),
        "POST",
        expect.objectContaining({ author: "user", kind }),
      );
      expect(view.html()).toContain(
        `Saved · ${decisionKindLabel(kind)} · decision #8`,
      );
      expect(api.saved).toHaveBeenCalledOnce();
    },
  );
  it("prevents double submissions and reuses the request id for the same note after a timeout", async () => {
    const view = editor();
    view.click("Save note");
    expect(view.html()).toContain("Please enter note text");
    view.change("Notes", "  reviewed ");
    api.write
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ decision: { sequence: 2, kind: "notes" } });
    const button = view.find("Save note");
    button.onClick?.();
    button.onClick?.();
    await Promise.resolve();
    expect(api.write).toHaveBeenCalledOnce();
    expect(view.html()).toContain("timeout");
    view.click("Save note");
    await Promise.resolve();
    expect(api.write.mock.calls[1]?.[3]).toEqual(api.write.mock.calls[0]?.[3]);
    expect(api.write.mock.calls[1]?.[3]).toMatchObject({
      clientRequestId: expect.any(String),
      payload: { strategyId: "s", text: "reviewed" },
    });
    view.change("What do you want to do?", "stop_loss");
    view.change("Stop loss price", "bad");
    view.click("Save stop price");
    expect(view.html()).toContain("numeric stop loss");
    view.change("Stop loss price", "14.00");
    api.write.mockRejectedValueOnce(
      new ApiError("STALE_INPUT", "conflict", 409),
    );
    view.click("Save stop price");
    await Promise.resolve();
    expect(api.write.mock.calls[2]?.[3]).toMatchObject({
      expectedWatermark: 2,
      payload: { price: "14.00" },
    });
    expect(api.reload).toHaveBeenCalledTimes(3);
    expect(view.html()).toContain("Inputs changed");
  });
  it("previews a merge only with a survivor and a selected strategy", () => {
    const view = editor();
    view.change("What do you want to do?", "group_merge");
    view.change("Surviving strategy", "t");
    view.click("Preview change");
    expect(view.html()).toContain("Select at least one strategy");
    view.change("input", "");
    view.click("Preview change");
    expect(view.html()).toContain("Merge 1 strategy into XYZ put");
    view.click("Cancel");
    expect(api.write).not.toHaveBeenCalled();
  });
  it("names every correction in plain words, in the picker and in the result", () => {
    const html = editor().html();
    for (const label of [
      "Add a note",
      "Set a stop price",
      "Move a transaction into a strategy",
      "Match duplicate transactions",
      "Leave out an imported file",
      "Dismiss a suggestion",
    ])
      expect(html).toContain(label);
    for (const jargon of [
      "Manual decisions",
      "Decision kind",
      "Record decision",
      "Stable references",
      "Identity binding",
      "Evidence hash",
      "strategies available",
    ])
      expect(html).not.toContain(jargon);
    expect(html).toContain("<summary>Technical details</summary>");
    expect(decisionKindLabel("lifecycle_attachment")).toBe(
      "Lifecycle attachment",
    );
  });
  it("offers only corrections, without a strategy picker, on a strategy page", () => {
    const view = editor({ advancedOnly: true });
    const html = view.html();
    expect(html).toContain('aria-label="Advanced corrections"');
    expect(html).not.toContain("Add a note");
    expect(html).not.toContain("Set a stop price");
    expect(html).not.toContain('aria-label="Strategy"');
    expect(view.find("What do you want to do?").value).toBe("group_explicit");
    expect(html).toContain("summary to confirm before anything is saved");
  });
  it("fills in the matching label and quantity from the picked transaction", () => {
    const view = editor();
    view.change("What do you want to do?", "identity_binding");
    view.change("Source execution", "ABC");
    expect(view.find("Matching label").value).toBe("ABC 3");
    expect(view.find("Expected quantity").value).toBe("3");
    view.click("Preview change");
    expect(view.html()).toContain("Match ABC (qty 3) under the label ABC 3");
  });
  it("dismisses a suggestion picked from a list instead of a typed hash", async () => {
    const view = editor();
    view.change("What do you want to do?", "rejection");
    view.click("Preview change");
    expect(view.html()).toContain("Choose the suggestion to dismiss");
    api.read.mockResolvedValue({
      run: { evidence: { contentHash: "hash-1" } },
    });
    view.change("Suggestion to dismiss", "run-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.read).toHaveBeenCalledWith(
      "/api/analysis/run-1",
      expect.anything(),
    );
    expect(view.html()).toContain("2 open suggestions");
    view.click("Preview change");
    expect(view.html()).toContain(
      "Dismiss suggestions based on evidence hash-1",
    );
  });
  it("only offers to load more of the list the chosen correction picks from", () => {
    const view = editor();
    api.options.mockImplementation(() => ({
      status: "ready",
      reload: api.reload,
      items: [],
      data: { total: 1871 },
      busy: false,
      moreError: null,
      loadMore: vi.fn(),
    }));
    expect(view.html()).not.toContain("Load more");
    view.change("What do you want to do?", "group_merge");
    expect(view.html()).toContain("Showing the first 0 of 1871 strategies");
    expect(view.html()).not.toContain("Load more imports");
    view.change("What do you want to do?", "import_exclusion");
    expect(view.html()).toContain("Load more imports");
    expect(view.html()).not.toContain("Load more strategies");
  });
});

describe("strategy notes", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  function notes(onSaved = vi.fn()) {
    return form(() =>
      StrategyNotes({ strategyId: "s", notes: null, stopLoss: null, onSaved }),
    );
  }
  const send = (view: ReturnType<typeof form>, name: string) =>
    view.find(name).onSubmit?.({ preventDefault: vi.fn() });

  it("keeps a typed note and explains a failed save, then saves it on retry", async () => {
    const onSaved = vi.fn();
    const view = notes(onSaved);
    expect(view.html()).toContain("Add note");
    expect(view.html()).not.toContain("Decision kind");
    send(view, "Note form");
    expect(view.html()).toContain("Please enter note text");
    view.change("Note", "took profit early");
    expect(view.html()).toContain("Not saved yet");
    api.write
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ decision: { sequence: 4, kind: "notes" } });
    send(view, "Note form");
    await settle();
    expect(view.html()).toContain("Could not save: offline");
    expect(view.find("Note").value).toBe("took profit early");
    expect(onSaved).not.toHaveBeenCalled();
    send(view, "Note form");
    await settle();
    expect(api.write.mock.calls[1]?.[3]).toEqual(api.write.mock.calls[0]?.[3]);
    expect(api.write.mock.calls[0]?.[3]).toMatchObject({
      author: "user",
      kind: "notes",
      strategyIds: ["s"],
      clientRequestId: expect.any(String),
      payload: { strategyId: "s", text: "took profit early" },
    });
    expect(view.html()).toContain("Note saved.");
    expect(view.html()).toContain("Save note");
    expect(onSaved).toHaveBeenCalledOnce();
    expect(api.saved).toHaveBeenCalledOnce();
  });

  it("validates and saves a stop price bound to the same strategy", async () => {
    const view = notes();
    view.change("Stop price", "cheap");
    send(view, "Stop price form");
    expect(view.html()).toContain("Enter a numeric stop loss price");
    expect(api.write).not.toHaveBeenCalled();
    view.change("Stop price", " 14.50 ");
    api.write.mockRejectedValueOnce(
      new ApiError("STALE_INPUT", "conflict", 409),
    );
    send(view, "Stop price form");
    await settle();
    expect(view.html()).toContain("Nothing was lost");
    expect(view.find("Stop price").value).toBe(" 14.50 ");
    api.write.mockResolvedValueOnce({
      decision: { sequence: 9, kind: "stop_loss" },
    });
    send(view, "Stop price form");
    await settle();
    expect(api.write.mock.calls[1]?.[3]).toMatchObject({
      kind: "stop_loss",
      payload: { strategyId: "s", price: "14.50" },
    });
    expect(view.html()).toContain("Stop price saved.");
  });
});

describe("journal and chat", () => {
  const journalPage = (items: unknown[] = [strategy]) =>
    ready({
      items,
      currencies: ["USD", "EUR"],
      types: ["iron_condor", "long_call"],
      underlyings: ["ABC", "XYZ"],
      unresolved: 2,
      buildId: "build/2",
      page: 2,
      total: 101,
      pageSize: 100,
      stale: false,
    });
  const journalRow = {
    ...strategy,
    type: "long_call",
    openingDate: "2026-01-05",
    closeDate: null,
    expiry: null,
    expiryYear: null,
    complete: true,
    cashflow: null,
    reasons: [],
    positions: [{ instrumentKey: "k", quantity: "3" }],
  };
  it("opens newest first and retains the build, sort and filters in its links", () => {
    api.remote.mockReturnValue(journalPage([journalRow]));
    api.query.mockReturnValue(new URLSearchParams());
    expect(form(JournalPage).html()).toContain('aria-sort="descending"');
    expect(api.remote).toHaveBeenLastCalledWith(
      "/api/journal?pageSize=100&page=1&sort=openingDate&order=desc",
      expect.anything(),
    );
    api.query.mockReturnValue(
      new URLSearchParams("page=2&q=ABC&sort=brokerPnl&order=desc"),
    );
    const html = form(JournalPage).html();
    expect(html).toContain("without conversion");
    expect(html).toContain('aria-sort="descending"');
    expect(html).toContain("/strategies/s?expectedBuildId=build%2F2");
    expect(html).toContain("Partially closed");
    expect(html).toContain("Unavailable");
    expect(html).toContain("Long call");
    expect(html).toContain("101 matching strategies");
    expect(html).toContain(
      "/journal?page=1&amp;q=ABC&amp;sort=brokerPnl&amp;order=desc",
    );
  });
  it("flags unresolved rows with a name and a reason and links to all of them", () => {
    api.remote.mockReturnValue(
      journalPage([
        {
          ...journalRow,
          status: "unresolved",
          description: "ORPH",
          reviewReason: "The opening trade is not in the imported files.",
        },
      ]),
    );
    api.query.mockReturnValue(new URLSearchParams("q=ABC"));
    const html = form(JournalPage).html();
    expect(html).toContain(
      "Needs review: The opening trade is not in the imported files.",
    );
    expect(html).toContain("2 positions need review");
    expect(html).toContain('href="/journal?q=ABC&amp;status=unresolved"');
    api.query.mockReturnValue(new URLSearchParams("status=unresolved"));
    expect(form(JournalPage).html()).not.toContain("positions need review");
  });
  it("writes each journal filter to the URL and clears them together", () => {
    const onChange = vi.fn();
    const view = form(() =>
      JournalFilterBar({
        view: readJournalView(
          new URLSearchParams("q=ABC&type=iron_condor&underlying=GONE"),
        ),
        choices: {
          currencies: ["USD"],
          types: ["iron_condor", "long_call"],
          underlyings: ["ABC"],
        },
        total: 3,
        updating: false,
        compact: false,
        onChange,
        onSort: vi.fn(),
      }),
    );
    const html = view.html();
    expect(html).toContain("3 matching strategies");
    expect(html).toContain(">Iron condor</option>");
    expect(html).toContain(">GONE</option>");
    expect(html).not.toContain("Sort by");
    view.change("Search strategies", "X Y");
    expect(onChange).toHaveBeenLastCalledWith({ q: "X Y" }, true);
    view.change("Strategy type", "long_call");
    expect(onChange).toHaveBeenLastCalledWith({ type: "long_call" });
    view.change("Underlying", "ABC");
    expect(onChange).toHaveBeenLastCalledWith({ underlying: "ABC" });
    view.change("Opened from", "2026-01-01");
    expect(onChange).toHaveBeenLastCalledWith({ from: "2026-01-01" });
    view.click("Clear filters");
    expect(onChange).toHaveBeenLastCalledWith({
      q: "",
      currency: "",
      status: "",
      type: "",
      underlying: "",
      from: "",
      to: "",
      tag: "",
    });
  });
  it("lists transactions newest first with commission, a count and sortable headers", () => {
    const execution = {
      key: "k1",
      account: "A",
      instrument: {
        key: "i",
        assetClass: "OPT",
        symbol: "ABC 1",
        underlying: "ABC",
        conid: null,
        expiry: null,
        strike: null,
        putCall: null,
        multiplier: null,
      },
      date: "2026-09-03",
      rawDateTime: "2026-09-03T10:00:00",
      timezone: null,
      quantity: "-1",
      price: "5",
      currency: "USD",
      netCash: "499.35",
      proceeds: null,
      commission: "-0.65",
      taxes: null,
      basis: null,
      brokerPnl: null,
      action: "open",
      event: "trade",
      brokerIds: {},
      codes: [],
      sources: [{ importId: "import-12345", rowNumber: 7 }],
    };
    api.remote.mockReturnValue(
      ready({
        items: [execution],
        assetClasses: ["OPT", "STK"],
        page: 1,
        pageSize: 100,
        total: 3888,
        buildId: "b",
        stale: false,
      }),
    );
    const html = form(TransactionsPage).html();
    expect(api.remote).toHaveBeenLastCalledWith(
      "/api/transactions?pageSize=100&page=1&sort=date&order=desc",
      expect.anything(),
    );
    expect(html).toContain("3,888 transactions");
    expect(html).toContain('<th aria-sort="descending">');
    expect(html).toContain("Commission");
    expect(html).toContain('data-column="commission">-0.65');
    expect(html).toContain(">Option</option>");
    expect(html).toContain("/transactions?page=2");
    expect(html).not.toContain("Clear filters");
    api.query.mockReturnValue(
      new URLSearchParams("q=abc&side=sell&sort=amount&order=asc&page=3"),
    );
    const filtered = form(TransactionsPage).html();
    expect(api.remote).toHaveBeenLastCalledWith(
      "/api/transactions?pageSize=100&page=3&sort=amount&order=asc&q=abc&side=sell",
      expect.anything(),
    );
    expect(filtered).toContain("3,888 matching transactions");
    expect(filtered).toContain("Clear filters");
    expect(filtered).toContain(
      "/transactions?q=abc&amp;side=sell&amp;sort=amount&amp;order=asc&amp;page=2",
    );
  });
  const pending = {
    requestId: "r",
    text: "Approve?",
    tool: "lookup",
    expiresAt: "2099-01-01T00:00:00Z",
  };
  it("shows a recoverable approval error and supports denial", async () => {
    const onAnswer = vi.fn().mockRejectedValueOnce(new Error("private"));
    const view = form(() =>
      InteractionCard({ pending: { ...pending, kind: "approval" }, onAnswer }),
    );
    expect(view.html()).toContain("lookup");
    view.click("Allow");
    expect(view.find("Deny").disabled).toBe(true);
    await Promise.resolve();
    expect(view.html()).toContain("Could not send your answer");
    view.click("Deny");
    expect(onAnswer.mock.calls).toEqual([
      [{ decision: "allow" }],
      [{ decision: "deny" }],
    ]);
  });
  it("rejects blank answers and submits the entered reply", () => {
    const onAnswer = vi.fn().mockResolvedValue(null);
    const view = form(() =>
      InteractionCard({ pending: { ...pending, kind: "question" }, onAnswer }),
    );
    view.change("Your answer", "  ");
    view.submit();
    expect(onAnswer).not.toHaveBeenCalled();
    view.change("Your answer", "ABC");
    view.submit();
    expect(onAnswer).toHaveBeenCalledWith({ text: "ABC" });
  });
});

describe("maintenance", () => {
  it("requires an exact confirmation and preserves the reset form on failure", async () => {
    const onReset = vi.fn();
    const view = form(() => ResetJournal({ onReset }));
    api.read.mockResolvedValue({
      imports: 2,
      decisions: 4,
      conversations: 1,
      builds: 3,
    });
    view.click("Reset journal data");
    await Promise.resolve();
    expect(view.html()).toContain("2 imports, 1 conversations, 4 decisions");
    view.change("input", "reset");
    view.submit();
    expect(api.write).not.toHaveBeenCalled();
    view.change("input", "RESET");
    api.write
      .mockRejectedValueOnce(new Error("job running"))
      .mockResolvedValueOnce({});
    view.submit();
    await Promise.resolve();
    expect(view.html()).toContain("job running");
    expect(onReset).not.toHaveBeenCalled();
    view.submit();
    await Promise.resolve();
    expect(api.write).toHaveBeenLastCalledWith(
      "/api/maintenance/reset",
      expect.anything(),
      "POST",
      { confirmation: "RESET" },
    );
    expect(onReset).toHaveBeenCalledOnce();
    expect(view.html()).toContain("Model profiles and backups were kept");
  });
  it("separates incomplete archives and reloads only after a successful start", async () => {
    const archive = { id: "backup", createdAt: "2025-01-01" };
    api.remote.mockReturnValue(
      ready({
        archives: [archive],
        unverifiedArchives: [{ ...archive, id: "partial" }],
        latest: { status: "failed", error: "disk full" },
      }),
    );
    const view = form(BackupsPanel);
    expect(view.html()).toContain("/api/maintenance/backups/backup/download");
    expect(view.html()).toContain("Download unverified file");
    expect(view.html()).toContain("disk full");
    api.write
      .mockRejectedValueOnce(new Error("in progress"))
      .mockResolvedValueOnce({});
    view.click("Create backup");
    await Promise.resolve();
    expect(view.html()).toContain("in progress");
    expect(api.reload).not.toHaveBeenCalled();
    view.click("Create backup");
    await Promise.resolve();
    expect(api.reload).toHaveBeenCalledOnce();
  });
  it("reports archive verification counts and watermark", async () => {
    const view = form(() => Verify({ id: "backup" }));
    api.write.mockResolvedValue({
      createdAt: "2025-01-01",
      importCount: 6,
      decisionWatermark: 15,
    });
    view.click("Verify backup");
    expect(view.html()).toContain("Checking archive");
    await Promise.resolve();
    expect(api.write).toHaveBeenCalledWith(
      "/api/maintenance/backups/backup/verify",
      expect.anything(),
      "GET",
    );
    expect(view.html()).toContain("6 imports · Decision 15");
  });
  const profile = {
    id: "model",
    name: "Cloud",
    mode: "cloud",
    provider: "openai",
    protocol: "openai-completions",
    endpoint: "https://example.test",
    modelId: "cloud",
    revision: 4,
    enabled: true,
    thinkingLevels: ["off"],
    contextWindow: 8192,
    maxTokens: 1024,
    timeoutSeconds: 30,
    supportsTools: true,
    credential: { configured: true, kind: "env", label: "KEY" },
    credentialRef: "env:KEY",
    compatibility: { status: "verified" },
  };
  it("retains the profile revision when editing and disabling, and explicitly confirms a cloud default", async () => {
    api.remote.mockReturnValue(ready({ profiles: [profile] }));
    api.write.mockResolvedValue({});
    const view = form(ModelsPanel);
    view.click("Edit");
    view.change("input", "Revised");
    view.submit();
    await Promise.resolve();
    expect(api.write).toHaveBeenCalledWith(
      "/api/models/model",
      expect.anything(),
      "PUT",
      expect.objectContaining({
        expectedRevision: 4,
        name: "Revised",
        credentialRef: "env:KEY",
        thinkingLevels: ["off"],
        maxTokens: 1024,
      }),
    );
    expect(view.html()).toContain("Updated profile Revised");
    view.click("Make default");
    await Promise.resolve();
    expect(api.write).toHaveBeenLastCalledWith(
      "/api/models/default",
      expect.anything(),
      "POST",
      { id: "model", confirmCloud: true },
    );
    view.click("Disable");
    await Promise.resolve();
    expect(api.write).toHaveBeenLastCalledWith(
      "/api/models/model",
      expect.anything(),
      "PUT",
      expect.objectContaining({ enabled: false, expectedRevision: 4 }),
    );
    expect(view.html()).toContain("retained for provenance");
  });
  it("shows a failed compatibility reason without selecting a default", async () => {
    api.remote.mockReturnValue(ready({ profiles: [profile] }));
    api.write.mockResolvedValue({
      result: { status: "failed", reason: "unsupported" },
    });
    const view = form(ModelsPanel);
    view.click("Test");
    await Promise.resolve();
    expect(view.html()).toContain("Check failed: unsupported.");
    expect(api.write).toHaveBeenCalledOnce();
    expect(api.reload).toHaveBeenCalledOnce();
  });
});
