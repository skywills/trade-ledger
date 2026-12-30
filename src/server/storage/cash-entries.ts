import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { Id } from "../../shared/domain.js";
import type { CashEntry } from "../../shared/income.js";

/** A cash-ledger entry plus the import row it was read from. */
export type CashEntryRecord = CashEntry & { importRowId: Id };

export function insertCashEntries(
  db: Database.Database,
  ledgerId: Id,
  entries: readonly CashEntryRecord[],
): void {
  const insert = db.prepare(
    `INSERT INTO cash_entries (
       id, ledger_build_id, import_row_id, account, currency, date, settle_date,
       category, activity_code, amount, underlying, conid, transaction_id,
       description, state, evidence_count
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const entry of entries) {
    insert.run(
      randomUUID(),
      ledgerId,
      entry.importRowId,
      entry.account,
      entry.currency,
      entry.date,
      entry.settleDate,
      entry.category,
      entry.activityCode,
      entry.amount,
      entry.underlying,
      entry.conid,
      entry.transactionId,
      entry.description,
      entry.state,
      entry.evidence,
    );
  }
}

interface CashEntryRow {
  import_id: string;
  row_number: number;
  account: string;
  currency: string;
  date: string | null;
  settle_date: string | null;
  category: string;
  activity_code: string;
  amount: string | null;
  underlying: string | null;
  conid: string | null;
  transaction_id: string | null;
  description: string;
  state: string;
  evidence_count: number;
}

/** The cash ledger of one generation, in stable source order. */
export function readCashEntries(
  db: Database.Database,
  ledgerId: Id,
): CashEntry[] {
  const rows = db
    .prepare(
      `SELECT i.import_id, i.row_number, c.account, c.currency, c.date,
              c.settle_date, c.category, c.activity_code, c.amount,
              c.underlying, c.conid, c.transaction_id, c.description, c.state,
              c.evidence_count
       FROM cash_entries c
       JOIN import_rows i ON i.id = c.import_row_id
       WHERE c.ledger_build_id = ?
       ORDER BY i.import_id, i.row_number`,
    )
    .all(ledgerId) as CashEntryRow[];
  return rows.map((row) => ({
    source: { importId: row.import_id, rowNumber: row.row_number },
    account: row.account,
    currency: row.currency,
    date: row.date,
    settleDate: row.settle_date,
    category: row.category as CashEntry["category"],
    activityCode: row.activity_code,
    amount: row.amount,
    underlying: row.underlying,
    conid: row.conid,
    transactionId: row.transaction_id,
    description: row.description,
    state: row.state as CashEntry["state"],
    evidence: row.evidence_count,
  }));
}
