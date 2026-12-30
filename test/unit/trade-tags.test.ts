import { describe, expect, it } from "vitest";
import {
  DecisionInputSchema,
  strategyTagsInput,
} from "../../src/server/decisions/schemas.js";
import { filterStrategies } from "../../src/shared/journal-view.js";
import {
  allLabels,
  normalizeTag,
  StrategyTagsPayloadSchema,
  tagVocabulary,
  UNTAGGED_KEY,
} from "../../src/shared/trade-tags.js";
import { decisionKindLabel } from "../../src/web/review/decision-input.js";
import { strategy } from "../fixtures/analytics.js";

describe("trade tag normalisation", () => {
  it("trims, single-spaces and lower-cases a label", () => {
    expect(normalizeTag("  Earnings   Play ")).toBe("earnings play");
  });

  it("normalises and de-duplicates the lists of a payload", () => {
    const payload = StrategyTagsPayloadSchema.parse({
      strategyId: "s",
      setup: " Breakout ",
      mistakes: ["FOMO", "fomo ", "Moved Stop"],
      tags: ["A+", "a+"],
    });
    expect(payload).toEqual({
      strategyId: "s",
      setup: "breakout",
      mistakes: ["fomo", "moved stop"],
      tags: ["a+"],
    });
  });

  it("accepts an empty save, which clears the labels", () => {
    expect(
      StrategyTagsPayloadSchema.parse({
        strategyId: "s",
        mistakes: [],
        tags: [],
      }),
    ).toEqual({ strategyId: "s", mistakes: [], tags: [] });
  });

  it.each([
    ["a blank tag", { tags: ["  "] }],
    ["a tag over 60 characters", { tags: ["x".repeat(61)] }],
    [
      "more than 20 tags",
      { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) },
    ],
    [
      "more than 20 mistakes",
      { mistakes: Array.from({ length: 21 }, (_, i) => `m${i}`) },
    ],
    ["a blank setup", { setup: " " }],
    ["the reserved untagged key", { tags: [UNTAGGED_KEY] }],
    ["a missing strategy", { strategyId: "" }],
  ])("rejects %s", (_name, patch) => {
    expect(
      StrategyTagsPayloadSchema.safeParse({
        strategyId: "s",
        mistakes: [],
        tags: [],
        ...patch,
      }).success,
    ).toBe(false);
  });

  it("counts the limit after duplicates are removed", () => {
    const tags = Array.from({ length: 40 }, (_, i) => `T${i % 20}`);
    expect(
      StrategyTagsPayloadSchema.parse({ strategyId: "s", mistakes: [], tags })
        .tags,
    ).toHaveLength(20);
  });
});

describe("strategy_tags decision input", () => {
  it("builds a decision bound to its strategy with normalised labels", () => {
    const input = strategyTagsInput({
      strategyId: "s-1",
      setup: "Wheel",
      mistakes: ["Oversized"],
      tags: ["Earnings"],
      clientRequestId: "r-1",
    });
    expect(input).toMatchObject({
      kind: "strategy_tags",
      strategyIds: ["s-1"],
      supersedesId: null,
      payload: {
        strategyId: "s-1",
        setup: "wheel",
        mistakes: ["oversized"],
        tags: ["earnings"],
      },
    });
    expect(DecisionInputSchema.safeParse(input).success).toBe(true);
  });

  it("throws INVALID_INPUT for labels outside the limits", () => {
    expect(() =>
      strategyTagsInput({ strategyId: "s", tags: ["x".repeat(61)] }),
    ).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
  });

  it("is named in the decision history", () => {
    expect(decisionKindLabel("strategy_tags")).toBe("Tag a trade");
  });
});

describe("tag vocabulary", () => {
  it("lists sorted distinct labels per kind", () => {
    expect(
      tagVocabulary([
        { setup: "wheel", mistakes: ["fomo"], tags: ["b", "a"] },
        { setup: "breakout", mistakes: ["fomo"], tags: ["a"] },
        { setup: null, mistakes: [], tags: [] },
      ]),
    ).toEqual({
      setups: ["breakout", "wheel"],
      mistakes: ["fomo"],
      tags: ["a", "b"],
    });
  });

  it("lists every label of a trade once", () => {
    expect(
      allLabels({ setup: "wheel", mistakes: ["fomo"], tags: ["wheel", "x"] }),
    ).toEqual(["wheel", "fomo", "x"]);
  });
});

describe("journal tag filter", () => {
  const rows = [
    {
      ...strategy({ id: "tagged" }),
      tags: { setup: "wheel", mistakes: ["fomo"], tags: ["earnings"] },
    },
    {
      ...strategy({ id: "other" }),
      tags: { setup: null, mistakes: [], tags: ["swing"] },
    },
    strategy({ id: "bare" }),
  ];
  const ids = (tag: string) =>
    filterStrategies(rows, { currency: "", status: "", query: "", tag }).map(
      (row) => row.id,
    );

  it("matches a setup, a mistake category or a tag, case-insensitively", () => {
    expect(ids("Earnings")).toEqual(["tagged"]);
    expect(ids("fomo")).toEqual(["tagged"]);
    expect(ids(" WHEEL ")).toEqual(["tagged"]);
    expect(ids("swing")).toEqual(["other"]);
  });

  it("keeps every row without a tag filter and none for an unused tag", () => {
    expect(ids("")).toEqual(["tagged", "other", "bare"]);
    expect(ids("nothing")).toEqual([]);
  });
});
