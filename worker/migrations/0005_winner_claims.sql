CREATE TABLE IF NOT EXISTS winner_claims (
  day TEXT NOT NULL,
  scope TEXT NOT NULL,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  claimed_at TEXT NOT NULL,
  PRIMARY KEY(day,scope,user_id)
);
