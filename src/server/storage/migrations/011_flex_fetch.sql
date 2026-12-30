-- IBKR Flex Web Service fetch (off by default). The access token is a secret
-- and is deliberately NOT stored here: it lives in a 0600 file outside the
-- database and outside every backup root.
CREATE TABLE IF NOT EXISTS flex_settings (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  query_id TEXT,
  -- 0 means manual fetches only, and is the default: saving a token must
  -- never start a scheduled fetch the user did not ask for.
  interval_hours INTEGER NOT NULL DEFAULT 0 CHECK (interval_hours BETWEEN 0 AND 168),
  timezone TEXT,
  last_run_at TEXT,
  last_status TEXT,
  updated_at TEXT NOT NULL
);
INSERT OR IGNORE INTO flex_settings (singleton, enabled, interval_hours, updated_at)
VALUES (1, 0, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE IF NOT EXISTS flex_fetch_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
  trigger TEXT NOT NULL CHECK (trigger IN ('manual', 'scheduled')),
  query_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'staged', 'duplicate', 'failed', 'cancelled')),
  message TEXT,
  error_code TEXT,
  -- 1 when the failure will repeat until the settings or token change.
  blocking INTEGER NOT NULL DEFAULT 0 CHECK (blocking IN (0, 1)),
  -- The staged preview awaiting review; cleared when it expires or is discarded.
  preview_id TEXT REFERENCES import_previews(id) ON DELETE SET NULL,
  preview_json TEXT,
  -- The committed import a byte-identical statement duplicated.
  import_id TEXT REFERENCES imports(id) ON DELETE SET NULL,
  sha256 TEXT,
  byte_size INTEGER
);
CREATE INDEX IF NOT EXISTS flex_fetch_runs_started_idx ON flex_fetch_runs(started_at);
CREATE INDEX IF NOT EXISTS flex_fetch_runs_job_idx ON flex_fetch_runs(job_id);
CREATE INDEX IF NOT EXISTS flex_fetch_runs_preview_idx ON flex_fetch_runs(preview_id);
CREATE INDEX IF NOT EXISTS flex_fetch_runs_import_idx ON flex_fetch_runs(import_id);
