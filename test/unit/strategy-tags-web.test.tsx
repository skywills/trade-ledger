import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { JournalFilterBar } from "../../src/web/journal/JournalFilterBar.js";
import {
  JournalCards,
  JournalTable,
} from "../../src/web/journal/JournalRows.js";
import {
  CLEARED_JOURNAL_FILTERS,
  hasJournalFilters,
  journalApiPath,
  readJournalView,
} from "../../src/web/journal/query.js";
import {
  StrategyTags,
  StrategyTagsForm,
} from "../../src/web/journal/StrategyTags.js";
import { TagInput } from "../../src/web/journal/TagInput.js";
import {
  commitPending,
  draftLabels,
  draftOf,
  removeLabel,
  sameLabels,
  splitLabels,
  strategyTagsDecision,
  type TagListDraft,
} from "../../src/web/journal/tags.js";
import { strategy } from "../fixtures/analytics.js";

const api = vi.hoisted(() => ({
  remote: vi.fn(),
  reload: vi.fn(),
  write: vi.fn(),
  saved: vi.fn(),
  guard: vi.fn(),
}));
vi.mock("../../src/web/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/web/api.js")>()),
  useJson: api.remote,
  requestJson: api.write,
  useJobSignal: () => () => new AbortController().signal,
}));
vi.mock("../../src/web/review/DecisionHistory.js", () => ({
  notifyDecisionSaved: api.saved,
}));
vi.mock("../../src/web/unsaved.js", () => ({ useUnsavedGuard: api.guard }));

// Retain hook values between shallow renders so the returned handlers can be
// exercised without a DOM, as the other web form tests do.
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
  };
});

type Props = Record<string, unknown> & { children?: ReactNode };
function* elements(tree: ReactNode): Generator<ReactElement<Props>> {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<Props>(child)) continue;
    yield child;
    yield* elements(child.props.children);
  }
}
function mount(component: () => ReactElement) {
  function render() {
    hooks.cursor = 0;
    hooks.active = true;
    try {
      return component();
    } finally {
      hooks.active = false;
    }
  }
  function find(match: (element: ReactElement<Props>) => boolean) {
    const element = Array.from(elements(render())).find(match);
    if (!element) throw new Error("Element not found");
    return element.props;
  }
  return {
    html: () => renderToStaticMarkup(render()),
    labelled: (name: string) => find((e) => e.props["aria-label"] === name),
    byId: (id: string) => find((e) => e.props.id === id),
    submit: () =>
      (find((e) => e.type === "form").onSubmit as (event: unknown) => void)({
        preventDefault: vi.fn(),
      }),
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const labels = (patch = {}) => ({
  setup: null,
  mistakes: [] as string[],
  tags: [] as string[],
  ...patch,
});
const vocabulary = {
  setups: ["breakout", "wheel"],
  mistakes: ["fomo"],
  tags: ["earnings", "swing"],
};

beforeEach(() => {
  vi.resetAllMocks();
  hooks.slots = [];
});

describe("tag draft helpers", () => {
  it("splits typed text on commas into normalised labels", () => {
    expect(splitLabels(" FOMO, Moved  Stop ,,")).toEqual([
      "fomo",
      "moved stop",
    ]);
  });

  it("adds typed text as chips without duplicating one", () => {
    expect(commitPending({ values: ["fomo"], pending: "Fomo, late" })).toEqual({
      values: ["fomo", "late"],
      pending: "",
    });
  });

  it("removes one chip and leaves the typed text alone", () => {
    expect(removeLabel({ values: ["a", "b"], pending: "c" }, "a")).toEqual({
      values: ["b"],
      pending: "c",
    });
  });

  it("counts typed-but-unadded text as part of the draft", () => {
    const draft = {
      setup: " Wheel ",
      mistakes: { values: [], pending: "fomo" },
      tags: { values: ["a"], pending: "" },
    };
    expect(draftLabels(draft)).toEqual({
      setup: "wheel",
      mistakes: ["fomo"],
      tags: ["a"],
    });
    expect(draftLabels(draftOf(labels()))).toEqual(labels());
  });

  it("compares labels regardless of order", () => {
    expect(
      sameLabels(labels({ tags: ["a", "b"] }), labels({ tags: ["b", "a"] })),
    ).toBe(true);
    expect(sameLabels(labels({ setup: "x" }), labels())).toBe(false);
  });

  it("builds a decision that supersedes the stored one", () => {
    expect(
      strategyTagsDecision("s", labels({ setup: "wheel", tags: ["a"] }), "d-1"),
    ).toEqual({
      kind: "strategy_tags",
      sources: [],
      strategyIds: ["s"],
      supersedesId: "d-1",
      payload: { strategyId: "s", setup: "wheel", mistakes: [], tags: ["a"] },
    });
  });

  it("explains labels the journal would reject", () => {
    expect(() =>
      strategyTagsDecision("s", labels({ tags: ["x".repeat(61)] }), null),
    ).toThrow(/too long/);
    const many = Array.from({ length: 21 }, (_, i) => `t${i}`);
    expect(() =>
      strategyTagsDecision("s", labels({ tags: many }), null),
    ).toThrow("Use at most 20 tags.");
    expect(() =>
      strategyTagsDecision("s", labels({ mistakes: many }), null),
    ).toThrow("Use at most 20 mistake categories.");
    expect(() =>
      strategyTagsDecision("s", labels({ tags: ["__untagged__"] }), null),
    ).toThrow("That tag name is reserved.");
    expect(() => strategyTagsDecision("", labels(), null)).toThrow(
      "Select a strategy first.",
    );
  });
});

describe("TagInput", () => {
  function input(list: TagListDraft) {
    const onChange = vi.fn();
    const view = mount(() =>
      TagInput({
        id: "t",
        label: "Tags",
        hint: "hint",
        list,
        suggestions: ["earnings", "swing"],
        onChange,
      }),
    );
    return { view, onChange };
  }

  it("suggests labels already in use, except the ones already added", () => {
    const { view } = input({ values: ["earnings"], pending: "" });
    const html = view.html();
    expect(html).toContain(
      '<datalist id="t-suggestions"><option value="swing">',
    );
    expect(html).not.toContain('<option value="earnings"');
    expect(html).toContain('aria-label="Remove earnings"');
  });

  it("turns typed text into a chip on Enter without submitting the form", () => {
    const { view, onChange } = input({ values: [], pending: "Swing" });
    const preventDefault = vi.fn();
    (view.byId("t").onKeyDown as (event: unknown) => void)({
      key: "Enter",
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalled();
    expect(onChange).toHaveBeenCalledWith({ values: ["swing"], pending: "" });
  });

  it("lets Enter submit the form when nothing is typed", () => {
    const { view, onChange } = input({ values: ["a"], pending: "" });
    const preventDefault = vi.fn();
    (view.byId("t").onKeyDown as (event: unknown) => void)({
      key: "Enter",
      preventDefault,
    });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("turns a comma into a chip and Backspace removes the last chip", () => {
    const { view, onChange } = input({ values: ["a"], pending: "" });
    (view.byId("t").onChange as (event: unknown) => void)({
      target: { value: "b," },
    });
    expect(onChange).toHaveBeenLastCalledWith({
      values: ["a", "b"],
      pending: "",
    });
    (view.byId("t").onKeyDown as (event: unknown) => void)({
      key: "Backspace",
      preventDefault: vi.fn(),
    });
    expect(onChange).toHaveBeenLastCalledWith({ values: [], pending: "" });
    (view.labelled("Remove a").onClick as () => void)();
    expect(onChange).toHaveBeenLastCalledWith({ values: [], pending: "" });
  });
});

describe("strategy tag editor", () => {
  function editor(
    onSaved = vi.fn(),
    stored = labels(),
    decisionId: string | null = null,
  ) {
    return mount(() =>
      StrategyTagsForm({
        strategyId: "s",
        stored,
        decisionId,
        vocabulary,
        onSaved,
      }),
    );
  }
  const change = (
    view: ReturnType<typeof mount>,
    name: string,
    value: string,
  ) =>
    (view.labelled(name).onChange as (event: unknown) => void)({
      target: { value },
    });
  const setList = (
    view: ReturnType<typeof mount>,
    id: string,
    list: TagListDraft,
  ) => (view.byId(id).onChange as (next: TagListDraft) => void)(list);

  it("offers setups, mistakes and tags already in use", () => {
    const html = editor().html();
    expect(html).toContain("Setup, mistakes and tags");
    expect(html).toContain('<option value="wheel">');
    expect(html).toContain('<option value="fomo">');
    expect(html).toContain('<option value="earnings">');
    expect(api.guard).toHaveBeenLastCalledWith(false);
  });

  it("keeps the input and explains a failed save, then saves on retry", async () => {
    const onSaved = vi.fn();
    const view = editor(onSaved, labels({ tags: ["old"] }), "d-0");
    change(view, "Setup", "Breakout");
    setList(view, "strategy-mistakes", { values: ["fomo"], pending: "" });
    setList(view, "strategy-tags", { values: ["old"], pending: "Earnings" });
    expect(view.html()).toContain("Not saved yet");
    expect(api.guard).toHaveBeenLastCalledWith(true);

    api.write
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        decision: { sequence: 7, kind: "strategy_tags" },
      });
    view.submit();
    await settle();
    expect(view.html()).toContain("Could not save: offline");
    expect(view.labelled("Setup").value).toBe("Breakout");
    expect(view.byId("strategy-tags").list).toEqual({
      values: ["old"],
      pending: "Earnings",
    });
    expect(onSaved).not.toHaveBeenCalled();
    expect(view.html()).not.toContain("Tags saved.");

    view.submit();
    await settle();
    expect(api.write.mock.calls[1]?.[3]).toEqual(api.write.mock.calls[0]?.[3]);
    expect(api.write.mock.calls[1]?.[3]).toMatchObject({
      author: "user",
      kind: "strategy_tags",
      strategyIds: ["s"],
      supersedesId: "d-0",
      clientRequestId: expect.any(String),
      payload: {
        strategyId: "s",
        setup: "breakout",
        mistakes: ["fomo"],
        tags: ["old", "earnings"],
      },
    });
    const html = view.html();
    expect(html).toContain("Tags saved.");
    expect(html).toContain("after the next rebuild");
    expect(html).toContain("Rebuild journal");
    // The typed text became a chip and the form is clean again.
    expect(view.byId("strategy-tags").list).toEqual({
      values: ["old", "earnings"],
      pending: "",
    });
    expect(api.guard).toHaveBeenLastCalledWith(false);
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("refuses over-long labels before calling the journal", async () => {
    const view = editor();
    setList(view, "strategy-tags", { values: ["x".repeat(61)], pending: "" });
    view.submit();
    await settle();
    expect(view.html()).toContain("is too long");
    expect(api.write).not.toHaveBeenCalled();
  });

  it("clears the labels with an empty save", async () => {
    const view = editor(vi.fn(), labels({ setup: "wheel" }), "d-1");
    change(view, "Setup", "");
    api.write.mockResolvedValueOnce({
      decision: { sequence: 9, kind: "strategy_tags" },
    });
    view.submit();
    await settle();
    expect(api.write.mock.calls[0]?.[3]).toMatchObject({
      supersedesId: "d-1",
      payload: { strategyId: "s", mistakes: [], tags: [] },
    });
    expect(api.write.mock.calls[0]?.[3].payload).not.toHaveProperty("setup");
  });

  it("loads the stored labels before showing the form and reports a failed load", () => {
    api.remote.mockReturnValue({
      status: "loading",
      data: null,
      error: null,
      reload: api.reload,
    });
    expect(mount(() => StrategyTags({ strategyId: "s" })).html()).toContain(
      "Loading tags",
    );
    hooks.slots = [];
    api.remote.mockReturnValue({
      status: "error",
      data: null,
      error: { message: "boom" },
      reload: api.reload,
    });
    expect(mount(() => StrategyTags({ strategyId: "s" })).html()).toContain(
      "boom",
    );
    hooks.slots = [];
    api.remote.mockReturnValue({
      status: "ready",
      data: {
        strategyId: "s",
        decisionId: "d-1",
        tags: labels({ tags: ["earnings"] }),
        vocabulary,
      },
      error: null,
      reload: api.reload,
    });
    const view = mount(() => StrategyTags({ strategyId: "s" }));
    expect(api.remote.mock.calls.at(-1)?.[0]).toBe("/api/strategies/s/tags");
    expect(view.html()).toContain('aria-label="Remove earnings"');
    // A failed refresh keeps the form, and any unsaved input, on screen.
    api.remote.mockReturnValue({
      status: "error",
      data: null,
      error: { message: "boom" },
      reload: api.reload,
    });
    expect(view.html()).toContain('aria-label="Remove earnings"');
  });
});

describe("journal tag filter and chips", () => {
  const row = {
    ...strategy({ id: "s", description: "AAPL stock" }),
    underlyings: ["AAPL"],
    reviewReason: null,
    tags: labels({ setup: "wheel", mistakes: ["fomo"], tags: ["earnings"] }),
  };

  it("carries the tag filter in the URL and to the API", () => {
    const view = readJournalView(new URLSearchParams("tag=Earnings"));
    expect(view.tag).toBe("Earnings");
    expect(hasJournalFilters(view)).toBe(true);
    expect(journalApiPath(view)).toContain("tag=Earnings");
    expect(CLEARED_JOURNAL_FILTERS.tag).toBe("");
  });

  it("offers the labels in use, grouped by kind, and keeps an unknown one selectable", () => {
    const onChange = vi.fn();
    const bar = (search: string, tags = vocabulary) =>
      mount(() =>
        JournalFilterBar({
          view: readJournalView(new URLSearchParams(search)),
          choices: { currencies: ["USD"], types: [], underlyings: [], tags },
          total: 1,
          updating: false,
          compact: false,
          onChange,
          onSort: vi.fn(),
        }),
      );
    const html = bar("").html();
    expect(html).toContain('<optgroup label="Setup">');
    expect(html).toContain('<optgroup label="Mistake category">');
    expect(html).toContain('<optgroup label="Tags">');
    (bar("").labelled("Tag").onChange as (event: unknown) => void)({
      target: { value: "fomo" },
    });
    expect(onChange).toHaveBeenCalledWith({ tag: "fomo" });
    expect(bar("tag=gone").html()).toContain(
      '<option value="gone" selected="">',
    );
    expect(
      bar("", { setups: [], mistakes: [], tags: [] }).html(),
    ).not.toContain('aria-label="Tag"');
  });

  it("shows a trade's labels on its table row and its phone card", () => {
    const href = (id: string) => `/strategies/${id}`;
    const table = renderToStaticMarkup(
      JournalTable({
        rows: [row],
        strategyHref: href,
        sort: { key: "openingDate", direction: "desc" },
        onSort: vi.fn(),
      }),
    );
    const cards = renderToStaticMarkup(
      JournalCards({ rows: [row], strategyHref: href }),
    );
    for (const html of [table, cards]) {
      expect(html).toContain('data-testid="journal-tags"');
      expect(html).toContain("Setup: </span>wheel");
      expect(html).toContain("Mistake: </span>fomo");
      expect(html).toContain("Tag: </span>earnings");
    }
    expect(
      renderToStaticMarkup(
        JournalCards({
          rows: [{ ...row, tags: labels() }],
          strategyHref: href,
        }),
      ),
    ).not.toContain("journal-tags");
  });
});
