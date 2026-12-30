-- Statement of Funds cash movements (dividends, interest, fees, withholding
-- tax, deposits and withdrawals) retained per ledger generation, so a build
-- rollback reads the cash ledger that generation was computed with.
CREATE TABLE IF NOT EXISTS cash_entries (
  id TEXT PRIMARY KEY,
  ledger_build_id TEXT NOT NULL REFERENCES ledger_builds(id) ON DELETE CASCADE,
  import_row_id TEXT NOT NULL REFERENCES import_rows(id) ON DELETE RESTRICT,
  account TEXT NOT NULL,
  currency TEXT NOT NULL,
  -- Null only for an invalid row whose date could not be read.
  date TEXT,
  settle_date TEXT,
  category TEXT NOT NULL CHECK (category IN (
    'dividend', 'payment_in_lieu', 'withholding_tax', 'interest', 'fee',
    'deposit_withdrawal', 'other'
  )),
  activity_code TEXT NOT NULL,
  -- Signed exact decimal text; null when the row carries no usable amount.
  amount TEXT,
  underlying TEXT,
  conid TEXT,
  transaction_id TEXT,
  description TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('ok', 'ambiguous', 'invalid', 'restated')),
  -- Import rows corroborating this entry (same account, currency, TransactionID).
  evidence_count INTEGER NOT NULL DEFAULT 1 CHECK (evidence_count >= 1),
  UNIQUE(ledger_build_id, import_row_id)
);
CREATE INDEX IF NOT EXISTS cash_entries_ledger_date_idx ON cash_entries(ledger_build_id, date);
CREATE INDEX IF NOT EXISTS cash_entries_import_row_idx ON cash_entries(import_row_id);
