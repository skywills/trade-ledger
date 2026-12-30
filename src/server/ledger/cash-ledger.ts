import type { Id } from "../../shared/domain.js";
import type {
  CashCategory,
  CashEntry,
  CashEntryState,
} from "../../shared/income.js";
import { normalizeSymbol } from "../../shared/symbols.js";
import { normalizeDate } from "../imports/normalization.js";
import { type CashEvidenceRow, cashAmount } from "./settlements.js";

export interface CashEntryDraft extends CashEntry {
  importRowId: Id;
}

interface ActivityCode {
  category: CashCategory | "trade";
  meaning: string;
}

/**
 * IBKR Statement of Funds activity codes. Every code and meaning below is
 * taken from IBKR's Flex "Statement of Funds" reference (read 2026-12-30):
 * https://www.ibkrguides.com/reportingreference/reportguide/statement%20of%20fundsfq.htm
 *
 * Only DIV, PIL, FRTAX, the four interest codes, MFEE/OFEE and DEP/WITH are
 * treated as income or capital movements. Documented codes that describe
 * trades, transfers, corporate actions or taxes on trades stay in `other`:
 * the Trades section already carries their cash, or their treatment is not
 * established here. A code missing from this table is undocumented and also
 * lands in `other`; nothing is dropped.
 */
const ACTIVITY_CODES: Readonly<Record<string, ActivityCode>> = {
  DIV: { category: "dividend", meaning: "Dividend" },
  PIL: { category: "payment_in_lieu", meaning: "Payment in lieu of dividend" },
  FRTAX: { category: "withholding_tax", meaning: "Foreign tax withholding" },
  CINT: { category: "interest", meaning: "Credit interest on cash balances" },
  DINT: { category: "interest", meaning: "Debit interest" },
  INTR: { category: "interest", meaning: "Investment interest received" },
  INTP: { category: "interest", meaning: "Investment interest paid" },
  MFEE: { category: "fee", meaning: "Management fee" },
  OFEE: { category: "fee", meaning: "Other fees" },
  DEP: { category: "deposit_withdrawal", meaning: "Deposit of funds" },
  WITH: { category: "deposit_withdrawal", meaning: "Withdrawal of funds" },
  // Ordinary trade cash: retained as evidence, never a cash-ledger entry
  // (docs/SPXW-FLEX.md).
  BUY: { category: "trade", meaning: "Buy" },
  SELL: { category: "trade", meaning: "Sell" },
  // Documented, deliberately not income.
  ADJ: { category: "other", meaning: "Adjustment" },
  ASSIGN: { category: "other", meaning: "Assignment" },
  CA: { category: "other", meaning: "Cancel" },
  CO: { category: "other", meaning: "Correction" },
  CORP: { category: "other", meaning: "Corporate action" },
  DEL: { category: "other", meaning: "Outgoing security transfer" },
  DIVR: { category: "other", meaning: "Dividend reinvestment" },
  EXE: { category: "other", meaning: "Exercise" },
  EXP: { category: "other", meaning: "Expiration" },
  FOREX: { category: "other", meaning: "Forex trade" },
  GEA: {
    category: "other",
    meaning: "Expiration or assignment from offsetting positions",
  },
  REC: { category: "other", meaning: "Receipt of securities" },
  STAX: { category: "other", meaning: "Sales tax" },
  TTAX: { category: "other", meaning: "Transaction tax" },
};

function normalizeCode(code: string | undefined): string {
  return (code ?? "").trim().toUpperCase();
}

export function classifyActivityCode(
  code: string | undefined,
): CashCategory | "trade" {
  return ACTIVITY_CODES[normalizeCode(code)]?.category ?? "other";
}

/** IBKR's documented meaning of a code, or null for an undocumented one. */
export function activityCodeMeaning(code: string): string | null {
  return ACTIVITY_CODES[normalizeCode(code)]?.meaning ?? null;
}

const INSTRUMENT_CATEGORIES: ReadonlySet<CashCategory> = new Set([
  "dividend",
  "payment_in_lieu",
  "withholding_tax",
]);

/**
 * Dividend rows name their instrument in the Underlying Symbol or (for stock)
 * Symbol column. When neither is exported, IBKR's dividend descriptions begin
 * with `SYMBOL(ISIN)`; only that exact shape is trusted.
 */
function underlyingOf(
  fields: Record<string, string>,
  category: CashCategory,
): string | null {
  const assetClass = (fields.AssetClass ?? "").trim().toUpperCase();
  const direct =
    fields.UnderlyingSymbol?.trim() ||
    (assetClass === "" || assetClass === "STK" ? fields.Symbol?.trim() : "");
  if (direct) return normalizeSymbol(direct.toUpperCase());
  if (!INSTRUMENT_CATEGORIES.has(category)) return null;
  const named =
    /^([A-Z][A-Z0-9.]*(?: [A-Z])?)\s*\([A-Z]{2}[A-Z0-9]{9}\d\)/.exec(
      fields.ActivityDescription?.trim() ?? "",
    );
  return named?.[1] ? normalizeSymbol(named[1]) : null;
}

/**
 * NOT confirmed by IBKR's field reference: the Statement of Funds can be
 * exported at "Base Currency" and "Currency Breakout" levels of detail (IBKR
 * release notes), and the assumed LevelOfDetail value for the former is
 * `BaseCurrency`. Starting/ending balance rows are likewise assumed to carry
 * no activity code.
 */
function isBaseCurrencyLevel(fields: Record<string, string>): boolean {
  return (
    (fields.LevelOfDetail ?? "").replace(/[^a-z]/gi, "").toUpperCase() ===
    "BASECURRENCY"
  );
}

function isBalanceMarker(fields: Record<string, string>): boolean {
  return (
    normalizeCode(fields.ActivityCode) === "" &&
    /^(starting|ending) balance$/i.test(
      fields.ActivityDescription?.trim() ?? "",
    )
  );
}

interface Parsed {
  row: CashEvidenceRow;
  entry: CashEntry;
  fingerprint: string;
  base: boolean;
  detailed: boolean;
}

function parse(row: CashEvidenceRow, category: CashCategory): Parsed {
  const f = row.fields;
  const account = f.ClientAccountID?.trim() ?? "";
  const currency = (f.CurrencyPrimary ?? f.Currency ?? "").trim();
  const date = normalizeDate(f.Date?.trim() ?? "");
  const rawSettle = f.SettleDate?.trim() ?? "";
  const amount = cashAmount(f);
  const activityCode = normalizeCode(f.ActivityCode);
  const description = f.ActivityDescription?.trim() ?? "";
  const level = (f.LevelOfDetail ?? "").trim();
  const entry: CashEntry = {
    source: { importId: row.importId, rowNumber: row.rowNumber },
    account,
    currency,
    date,
    settleDate: rawSettle ? normalizeDate(rawSettle) : null,
    category,
    activityCode,
    amount,
    underlying: underlyingOf(f, category),
    conid: f.Conid?.trim() || null,
    transactionId: f.TransactionID?.trim() || null,
    description,
    state: !account || !currency || !date || amount === null ? "invalid" : "ok",
    evidence: 1,
  };
  return {
    row,
    entry,
    fingerprint: JSON.stringify([
      account,
      currency,
      date,
      rawSettle,
      activityCode,
      description,
      amount,
      f.Conid?.trim() ?? "",
      f.Symbol?.trim() ?? "",
      f.UnderlyingSymbol?.trim() ?? "",
      f.TradeID?.trim() ?? "",
      level.toUpperCase(),
    ]),
    base: isBaseCurrencyLevel(f),
    detailed: level !== "" && !isBaseCurrencyLevel(f),
  };
}

function bySource(left: Parsed, right: Parsed): number {
  return (
    left.row.importId.localeCompare(right.row.importId) ||
    left.row.rowNumber - right.row.rowNumber
  );
}

function draft(
  parsed: Parsed,
  state: CashEntryState,
  evidence = 1,
): CashEntryDraft {
  return { ...parsed.entry, state, evidence, importRowId: parsed.row.id };
}

/**
 * Repeated rows corroborate one another only when account, currency and
 * TransactionID agree and each comes from a different import, as option
 * settlements do. Any other repetition is ambiguous: it stays visible but
 * never reaches a total.
 */
function resolveRepeats(valid: readonly Parsed[]): CashEntryDraft[] {
  const groups = new Map<string, Parsed[]>();
  for (const parsed of valid) {
    const { account, currency, transactionId } = parsed.entry;
    const key = transactionId
      ? JSON.stringify(["id", account, currency, transactionId])
      : JSON.stringify(["row", parsed.fingerprint]);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [parsed]);
    else group.push(parsed);
  }
  return [...groups.values()].flatMap((group) => {
    const first = group[0];
    if (first === undefined) return [];
    if (group.length === 1) return [draft(first, "ok")];
    const agrees =
      first.entry.transactionId !== null &&
      new Set(group.map((p) => p.fingerprint)).size === 1 &&
      new Set(group.map((p) => p.row.importId)).size === group.length;
    return agrees
      ? [draft(first, "ok", group.length)]
      : group.map((parsed) => draft(parsed, "ambiguous"));
  });
}

/**
 * Turns retained Statement of Funds rows into the cash ledger of one build.
 * BUY/SELL trade rows and rows already consumed as option cash settlements
 * are left out; every other row yields an entry (or corroborates one).
 */
export function buildCashLedger(
  rows: readonly CashEvidenceRow[],
  consumedRowIds: ReadonlySet<Id>,
): CashEntryDraft[] {
  const parsed = rows
    .flatMap((row) => {
      if (consumedRowIds.has(row.id) || isBalanceMarker(row.fields)) return [];
      const category = classifyActivityCode(row.fields.ActivityCode);
      return category === "trade" ? [] : [parse(row, category)];
    })
    .sort(bySource);
  const brokenOut = new Set(
    parsed.filter((p) => p.detailed).map((p) => p.entry.account),
  );
  const restated = (p: Parsed) => p.base && brokenOut.has(p.entry.account);
  const valid = parsed.filter((p) => p.entry.state === "ok" && !restated(p));
  return [
    ...resolveRepeats(valid),
    ...parsed.filter(restated).map((p) => draft(p, "restated")),
    ...parsed
      .filter((p) => p.entry.state === "invalid" && !restated(p))
      .map((p) => draft(p, "invalid")),
  ].sort(
    (left, right) =>
      left.source.importId.localeCompare(right.source.importId) ||
      left.source.rowNumber - right.source.rowNumber,
  );
}
