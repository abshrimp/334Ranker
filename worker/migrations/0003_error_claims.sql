-- Separate reservation for error notices; preserve existing winner/top tables.
CREATE TABLE IF NOT EXISTS error_claims (
  day TEXT NOT NULL, scope TEXT NOT NULL, run_id TEXT NOT NULL, claimed_at TEXT NOT NULL,
  PRIMARY KEY(day,scope)
);
