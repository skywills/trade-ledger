import { describe, expect, it } from "vitest";
import { draftNotes } from "../../src/web/dashboard/Reports.js";

describe("report draft notes", () => {
  const drafts = new Map([["all", "All-time review"]]);
  it("shows what was just typed for the scope it was typed in", () => {
    expect(draftNotes({ scope: "all", text: "All-time" }, "all", drafts)).toBe(
      "All-time",
    );
  });
  it("does not carry typed notes into another scope while Reports stays mounted", () => {
    const typed = { scope: "all", text: "All-time review" };
    expect(draftNotes(typed, "last-month", drafts)).toBe("");
  });
  it("restores the stored draft when returning to a scope", () => {
    const typed = { scope: "last-month", text: "Monthly review" };
    expect(draftNotes(typed, "all", drafts)).toBe("All-time review");
    expect(draftNotes(null, "all", drafts)).toBe("All-time review");
  });
});
