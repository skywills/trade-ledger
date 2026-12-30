import { describe, expect, it } from "vitest";
import { changeBreakdown } from "../../src/web/imports/ImportChanges.js";

const none = { added: 0, removed: 0, revised: 0, allocation: 0, evidence: 0 };

describe("changeBreakdown", () => {
  it("separates new executions from existing ones that were re-evaluated", () => {
    expect(
      changeBreakdown({ ...none, added: 31, allocation: 10, evidence: 2 }),
    ).toBe(
      "31 new · 12 existing re-evaluated (10 regrouped, 2 with updated source rows)",
    );
  });

  it("omits the parts that are zero", () => {
    expect(changeBreakdown({ ...none, added: 1 })).toBe("1 new");
    expect(changeBreakdown({ ...none, revised: 1, removed: 2 })).toBe(
      "1 existing re-evaluated (1 with corrected values) · 2 removed",
    );
  });
});
