import { describe, expect, it } from "vitest";
import {
  buildCashLedger,
  classifyActivityCode,
} from "../../src/server/ledger/cash-ledger.js";
import {
  evidence,
  incomeRow,
  incomeStatement,
} from "../fixtures/cash-ledger.js";
import { cashRow } from "../fixtures/settlements.js";

const none = new Set<string>();

describe("activity code classification", () => {
  it.each([
    ["DIV", "dividend"],
    ["PIL", "payment_in_lieu"],
    ["FRTAX", "withholding_tax"],
    ["CINT", "interest"],
    ["DINT", "interest"],
    ["INTR", "interest"],
    ["INTP", "interest"],
    ["MFEE", "fee"],
    ["OFEE", "fee"],
    ["DEP", "deposit_withdrawal"],
    ["WITH", "deposit_withdrawal"],
    ["ADJ", "other"],
    ["CORP", "other"],
    ["ZZZ", "other"],
    ["", "other"],
    [" div ", "dividend"],
  ])("maps %s to %s", (code, category) => {
    expect(classifyActivityCode(code)).toBe(category);
  });
  it.each(["BUY", "SELL", "sell"])("treats %s as a trade row", (code) => {
    expect(classifyActivityCode(code)).toBe("trade");
  });
});

describe("cash ledger", () => {
  it("keeps the sign of debits and credits and drops nothing", () => {
    const entries = buildCashLedger(
      incomeStatement().map((fields) => evidence(fields)),
      none,
    );
    expect(entries.map((e) => [e.category, e.amount, e.state])).toEqual([
      ["dividend", "50", "ok"],
      ["withholding_tax", "-15", "ok"],
      ["payment_in_lieu", "10", "ok"],
      ["interest", "4.25", "ok"],
      ["interest", "-1.25", "ok"],
      ["fee", "-4.5", "ok"],
      ["deposit_withdrawal", "1000", "ok"],
      ["other", "7", "ok"],
    ]);
    expect(entries[0]).toMatchObject({
      account: "SIM",
      currency: "USD",
      date: "2026-11-02",
      settleDate: "2026-11-02",
      activityCode: "DIV",
      underlying: "SYN",
      transactionId: "T1",
      evidence: 1,
    });
    expect(entries[3]?.underlying).toBeNull();
  });

  it("reads a signed Amount when Debit and Credit are absent", () => {
    const [entry] = buildCashLedger(
      [
        evidence(
          incomeRow({ Credit: "", Amount: "-12.5", ActivityCode: "MFEE" }),
        ),
      ],
      none,
    );
    expect(entry).toMatchObject({ category: "fee", amount: "-12.5" });
  });

  it("takes the underlying from the description when no symbol is exported", () => {
    const [entry] = buildCashLedger(
      [evidence(incomeRow({ Symbol: "", AssetClass: "" }))],
      none,
    );
    expect(entry?.underlying).toBe("SYN");
  });

  it("excludes BUY/SELL trade rows and consumed option settlements", () => {
    const settlement = evidence(cashRow());
    const unmatched = evidence(cashRow({ Debit: "-9" }));
    const entries = buildCashLedger(
      [
        settlement,
        unmatched,
        evidence(cashRow({ ActivityCode: "BUY", Debit: "-20" })),
        evidence(cashRow({ ActivityCode: "SELL", Debit: "", Credit: "20" })),
        evidence(incomeRow()),
      ],
      new Set([settlement.id]),
    );
    expect(entries.map((e) => [e.activityCode, e.category, e.amount])).toEqual([
      ["ADJ", "other", "-9"],
      ["DIV", "dividend", "50"],
    ]);
  });

  it("marks unusable rows invalid instead of zero-filling them", () => {
    const entries = buildCashLedger(
      [
        evidence(incomeRow({ Credit: "abc" })),
        evidence(incomeRow({ Credit: "5", Debit: "-5" })),
        evidence(incomeRow({ CurrencyPrimary: "" })),
        evidence(incomeRow({ ClientAccountID: "" })),
        evidence(incomeRow({ Date: "not-a-date" })),
      ],
      none,
    );
    expect(entries.map((e) => e.state)).toEqual(Array(5).fill("invalid"));
    expect(entries.slice(0, 2).map((e) => e.amount)).toEqual([null, null]);
    expect(entries[4]?.date).toBeNull();
  });

  it("corroborates a repeated row only by account, currency and TransactionID", () => {
    const fields = incomeRow({ TransactionID: "T1" });
    const entries = buildCashLedger(
      [evidence(fields, "import-a"), evidence(fields, "import-b")],
      none,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ state: "ok", evidence: 2 });
    expect(entries[0]?.source.importId).toBe("import-a");
  });

  it("keeps distinct TransactionIDs as separate payments", () => {
    const entries = buildCashLedger(
      [
        evidence(incomeRow({ TransactionID: "T1" })),
        evidence(incomeRow({ TransactionID: "T2" })),
      ],
      none,
    );
    expect(entries.map((e) => e.state)).toEqual(["ok", "ok"]);
  });

  it.each([
    [
      "no TransactionID across imports",
      [
        [incomeRow(), "import-a"],
        [incomeRow(), "import-b"],
      ],
    ],
    [
      "no TransactionID within one import",
      [
        [incomeRow(), "import-a"],
        [incomeRow(), "import-a"],
      ],
    ],
    [
      "one TransactionID repeated within an import",
      [
        [incomeRow({ TransactionID: "T1" }), "import-a"],
        [incomeRow({ TransactionID: "T1" }), "import-a"],
      ],
    ],
    [
      "one TransactionID with conflicting amounts",
      [
        [incomeRow({ TransactionID: "T1" }), "import-a"],
        [incomeRow({ TransactionID: "T1", Credit: "51" }), "import-b"],
      ],
    ],
  ] as const)("marks %s ambiguous", (_name, rows) => {
    const entries = buildCashLedger(
      rows.map(([fields, importId]) => evidence(fields, importId)),
      none,
    );
    expect(entries.map((e) => e.state)).toEqual(["ambiguous", "ambiguous"]);
  });

  it("does not let the same TransactionID in another currency or account collide", () => {
    const entries = buildCashLedger(
      [
        evidence(incomeRow({ TransactionID: "T1" })),
        evidence(incomeRow({ TransactionID: "T1", CurrencyPrimary: "EUR" })),
        evidence(incomeRow({ TransactionID: "T1", ClientAccountID: "SIM2" })),
      ],
      none,
    );
    expect(entries.map((e) => e.state)).toEqual(["ok", "ok", "ok"]);
  });

  it("flags base-currency restatements when a currency breakout is present", () => {
    const entries = buildCashLedger(
      [
        evidence(incomeRow({ TransactionID: "T1", LevelOfDetail: "Currency" })),
        evidence(
          incomeRow({ TransactionID: "T1", LevelOfDetail: "BaseCurrency" }),
        ),
      ],
      none,
    );
    expect(entries.map((e) => e.state)).toEqual(["ok", "restated"]);
    const baseOnly = buildCashLedger(
      [evidence(incomeRow({ LevelOfDetail: "BaseCurrency" }))],
      none,
    );
    expect(baseOnly.map((e) => e.state)).toEqual(["ok"]);
  });

  it("is deterministic regardless of input order", () => {
    const rows = incomeStatement().map((fields) => evidence(fields));
    expect(buildCashLedger([...rows].reverse(), none)).toEqual(
      buildCashLedger(rows, none),
    );
  });
});
