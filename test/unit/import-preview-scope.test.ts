import { describe, expect, it } from "vitest";
import { summarizeImportScope } from "../../src/server/imports/preview-scope.js";
import type { RawRow } from "../../src/shared/domain.js";

function row(kind: RawRow["kind"], fields: Record<string, string>): RawRow {
  return { rowNumber: 1, section: null, fields, kind, issues: [] };
}

describe("summarizeImportScope", () => {
  it("reports no activity and no accounts for an empty file", () => {
    expect(summarizeImportScope([])).toEqual({ accounts: [], activity: null });
  });

  it("spans the earliest and latest activity dates across executions and cash rows", () => {
    expect(
      summarizeImportScope([
        row("execution", {
          ClientAccountID: "U2",
          DateTime: "20260903;101500",
          TradeDate: "20260903",
        }),
        row("execution", { ClientAccountID: "U1", TradeDate: "2026-08-14" }),
        row("cash", { ClientAccountID: "U1", Date: "2026-09-30" }),
      ]),
    ).toEqual({
      accounts: ["U1", "U2"],
      activity: { from: "2026-08-14", to: "2026-09-30" },
    });
  });

  it("ignores rows that are not activity and dates it cannot read", () => {
    expect(
      summarizeImportScope([
        row("quarantine", { ClientAccountID: "BAD", TradeDate: "2020-01-01" }),
        row("summary", { ClientAccountID: "U1", TradeDate: "2019-01-01" }),
        row("lot", { ClientAccountID: "U1", TradeDate: "2018-01-01" }),
        row("execution", { ClientAccountID: " U1 ", TradeDate: "not a date" }),
        row("execution", { ClientAccountID: "", TradeDate: "2026-09-03" }),
      ]),
    ).toEqual({
      accounts: ["U1"],
      activity: { from: "2026-09-03", to: "2026-09-03" },
    });
  });
});
