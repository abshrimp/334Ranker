CREATE TABLE IF NOT EXISTS observation_claims (
  day TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL,
  claimed_at TEXT NOT NULL
);
