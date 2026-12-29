CREATE TABLE IF NOT EXISTS report_reviews (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES builds(id) ON DELETE CASCADE,
  saved_at TEXT NOT NULL,
  review_json TEXT NOT NULL
);
