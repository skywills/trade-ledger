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
import { JournalPage } from "../../src/web/journal/JournalPage.js";
import {
  BackupsPanel,
  Verify,
} from "../../src/web/maintenance/BackupsPanel.js";
import { ModelsPanel } from "../../src/web/maintenance/ModelsPanel.js";
import { ResetJournal } from "../../src/web/maintenance/ResetJournal.js";
import { DecisionEditor } from "../../src/web/review/DecisionEditor.js";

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
  };
  const second = { ...first, id: "b" };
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
    expect(view.html()).toContain("A · USD</dt><dd>+0.2000001");
    expect(view.html()).toContain("B · MYR</dt><dd>Unavailable");
    expect(view.html()).toContain("C · EUR</dt><dd>-2.5");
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
    expect(view.html()).toContain("MISSING_DATE");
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
    expect(html).toContain("warning · NO DATE");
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
  function editor() {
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
          : [strategy, { ...strategy, id: "t", description: "XYZ put" }],
    }));
    return form(() => DecisionEditor({ fixedStrategyId: "s" }));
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
        "Canonical identity": "new",
        "Expected quantity": "5",
      },
      "Bind ABC (qty 5) to new",
    ],
    [
      "group_explicit",
      { "Source execution": "ABC" },
      "Group ABC into ABC call",
    ],
    [
      "lifecycle",
      {
        "Source execution": "ABC",
        "Target execution": "XYZ",
        "Lifecycle event": "roll",
      },
      "roll from ABC to XYZ",
    ],
    ["import_exclusion", { Import: "file" }, "Exclude import flex.csv"],
    ["import_inclusion", { Import: "file" }, "Reinstate import flex.csv"],
    [
      "rejection",
      { "Evidence hash": " abc ", Reason: "duplicate" },
      "Reject evidence abc",
    ],
  ] as const)(
    "requires confirmation before saving %s",
    async (kind, fields, summary) => {
      const view = editor();
      view.change("Decision kind", kind);
      for (const [name, value] of Object.entries(fields))
        view.change(name, value);
      view.click("Preview decision");
      expect(view.html()).toContain(summary);
      expect(api.write).not.toHaveBeenCalled();
      api.write.mockResolvedValue({ decision: { sequence: 8, kind } });
      view.click("Confirm decision");
      await Promise.resolve();
      expect(api.write).toHaveBeenCalledWith(
        "/api/decisions",
        expect.anything(),
        "POST",
        expect.objectContaining({ author: "user", kind }),
      );
      expect(view.html()).toContain(`Sequence 8 · ${kind} recorded`);
      expect(api.saved).toHaveBeenCalledOnce();
    },
  );
  it("prevents double submissions and reuses the request id for the same note after a timeout", async () => {
    const view = editor();
    view.click("Record decision");
    expect(view.html()).toContain("Please enter note text");
    view.change("Notes", "  reviewed ");
    api.write
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ decision: { sequence: 2, kind: "notes" } });
    const button = view.find("Record decision");
    button.onClick?.();
    button.onClick?.();
    await Promise.resolve();
    expect(api.write).toHaveBeenCalledOnce();
    expect(view.html()).toContain("timeout");
    view.click("Record decision");
    await Promise.resolve();
    expect(api.write.mock.calls[1]?.[3]).toEqual(api.write.mock.calls[0]?.[3]);
    expect(api.write.mock.calls[1]?.[3]).toMatchObject({
      clientRequestId: expect.any(String),
      payload: { strategyId: "s", text: "reviewed" },
    });
    view.change("Decision kind", "stop_loss");
    view.change("Stop loss price", "bad");
    view.click("Record decision");
    expect(view.html()).toContain("numeric stop loss");
    view.change("Stop loss price", "14.00");
    api.write.mockRejectedValueOnce(
      new ApiError("STALE_INPUT", "conflict", 409),
    );
    view.click("Record decision");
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
    view.change("Decision kind", "group_merge");
    view.change("Surviving strategy", "t");
    view.click("Preview decision");
    expect(view.html()).toContain("Select at least one strategy");
    view.change("input", "");
    view.click("Preview decision");
    expect(view.html()).toContain("Merge 1 strategy into XYZ put");
    view.click("Cancel");
    expect(api.write).not.toHaveBeenCalled();
  });
});

describe("journal and chat", () => {
  it("retains the build and sort when opening a filtered journal or clearing the search", () => {
    api.remote.mockReturnValue(
      ready({
        items: [strategy],
        currencies: ["USD", "EUR"],
        buildId: "build/2",
        page: 2,
        total: 101,
        pageSize: 100,
      }),
    );
    api.query.mockReturnValue(
      new URLSearchParams("page=2&q=ABC&sort=brokerPnl&order=desc"),
    );
    const view = form(JournalPage);
    const html = view.html();
    expect(html).toContain("without conversion");
    expect(html).toContain('aria-sort="descending"');
    expect(html).toContain("/strategies/s?expectedBuildId=build%2F2");
    expect(html).toContain("Partially closed");
    expect(html).toContain("Unavailable");
    view.change("Search strategies", "X Y");
    expect(api.navigate).toHaveBeenCalledWith(
      "/journal?q=X+Y&sort=brokerPnl&order=desc",
      { replace: true },
    );
    view.click("Clear filters");
    expect(api.navigate).toHaveBeenCalledWith(
      "/journal?sort=brokerPnl&order=desc",
      { replace: false },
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
