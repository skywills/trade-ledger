import type { CashEvidenceRow } from "../../src/server/ledger/settlements.js";
import { settlementHeaders } from "./settlements.js";

/** Statement of Funds columns the cash ledger reads, in canonical names. */
export const incomeHeaders = [
  ...settlementHeaders,
  "AssetClass",
  "Symbol",
  "UnderlyingSymbol",
  "Conid",
  "LevelOfDetail",
];

/** A synthetic dividend row; patch any column to build other activities. */
export function incomeRow(
  patch: Record<string, string> = {},
): Record<string, string> {
  return {
    ClientAccountID: "SIM",
    Date: "20261102",
    SettleDate: "20261102",
    ActivityCode: "DIV",
    ActivityDescription:
      "SYN(US0000000001) Cash Dividend USD 0.50 per Share (Ordinary Dividend)",
    Credit: "50",
    CurrencyPrimary: "USD",
    AssetClass: "STK",
    Symbol: "SYN",
    ...patch,
  };
}

let sequence = 0;
/** Wraps fields as retained cash evidence from `importId`. */
export function evidence(
  fields: Record<string, string>,
  importId = "import-a",
): CashEvidenceRow {
  sequence += 1;
  return {
    id: `row-${sequence}`,
    importId,
    rowNumber: sequence,
    fields,
  };
}

/** One of each income activity, plus rows that must never count as income. */
export function incomeStatement(): Record<string, string>[] {
  return [
    incomeRow({ TransactionID: "T1" }),
    incomeRow({
      ActivityCode: "FRTAX",
      ActivityDescription:
        "SYN(US0000000001) Cash Dividend USD 0.50 per Share - US Tax",
      Credit: "",
      Debit: "-15",
      TransactionID: "T2",
    }),
    incomeRow({
      ActivityCode: "PIL",
      ActivityDescription:
        "SYN(US0000000001) Payment in Lieu of Dividend (Ordinary Dividend)",
      Credit: "10",
      TransactionID: "T3",
    }),
    incomeRow({
      ActivityCode: "CINT",
      ActivityDescription: "USD Credit Interest for Oct-2026",
      Credit: "4.25",
      Date: "20261104",
      AssetClass: "",
      Symbol: "",
      TransactionID: "T4",
    }),
    incomeRow({
      ActivityCode: "DINT",
      ActivityDescription: "USD Debit Interest for Oct-2026",
      Credit: "",
      Debit: "-1.25",
      Date: "20261104",
      AssetClass: "",
      Symbol: "",
      TransactionID: "T5",
    }),
    incomeRow({
      ActivityCode: "OFEE",
      ActivityDescription: "Market data fee",
      Credit: "",
      Debit: "-4.5",
      Date: "20261203",
      AssetClass: "",
      Symbol: "",
      TransactionID: "T6",
    }),
    incomeRow({
      ActivityCode: "DEP",
      ActivityDescription: "Electronic Fund Transfer",
      Credit: "1000",
      Date: "20261001",
      AssetClass: "",
      Symbol: "",
      TransactionID: "T7",
    }),
    incomeRow({
      ActivityCode: "ZZZ",
      ActivityDescription: "Undocumented activity",
      Credit: "7",
      Date: "20261005",
      AssetClass: "",
      Symbol: "",
      TransactionID: "T8",
    }),
  ];
}
