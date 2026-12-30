import { describe, expect, it } from "vitest";
import { reviewApprovalText } from "../../src/server/chat/tools/period-review.js";

type Input = Parameters<typeof reviewApprovalText>[0];

function input(filters: Record<string, unknown>): Input {
  return {
    expectedBuildId: "build-1",
    filters: { unit: "lifecycle", basis: "broker", ...filters },
    notes: "n",
    thesis: "",
    exit: "",
    mistake: "",
    discipline: "unrated",
    tags: [],
  } as unknown as Input;
}

describe("period review approval card", () => {
  it("shows tag, setup and mistake filters that narrow the saved review", () => {
    const text = reviewApprovalText(
      input({ tag: "earnings", setup: "wheel", mistake: "oversized" }),
    );
    expect(text).toContain("Tag: earnings");
    expect(text).toContain("Setup: wheel");
    expect(text).toContain("Mistake: oversized");
  });

  it("shows a filter it has no label for instead of hiding it", () => {
    const text = reviewApprovalText(input({ futureFilter: "x" }));
    expect(text).toContain("futureFilter: x");
  });

  it("keeps period, currency, unit and basis and omits unset filters", () => {
    const text = reviewApprovalText(
      input({ currency: "USD", from: "2026-09-01", to: "2026-09-30" }),
    );
    expect(text).toContain("Period: 2026-09-01 to 2026-09-30");
    expect(text).toContain("Currency: USD");
    expect(text).toContain("Unit: lifecycle");
    expect(text).toContain("Basis: broker");
    expect(text).not.toContain("Account:");
    expect(text).not.toContain("from:");
  });
});
