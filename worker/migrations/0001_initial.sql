CREATE TABLE IF NOT EXISTS results (
  day TEXT NOT NULL, run_id TEXT NOT NULL, digest TEXT NOT NULL,
  participants INTEGER NOT NULL, valid_posts INTEGER, pages INTEGER,
  complete INTEGER NOT NULL CHECK (complete IN (0,1)), stop_reason TEXT,
  report_key TEXT NOT NULL, csv_key TEXT NOT NULL, png_key TEXT,
  received_at TEXT NOT NULL,
  PRIMARY KEY (day, run_id)
);
CREATE TABLE IF NOT EXISTS rankings (
  day TEXT NOT NULL, run_id TEXT NOT NULL, user_id TEXT NOT NULL,
  post_id TEXT NOT NULL, rank INTEGER NOT NULL, username TEXT, display_name TEXT,
  elapsed_ms INTEGER NOT NULL, distance_ms INTEGER NOT NULL, time_jst TEXT,
  PRIMARY KEY(day, run_id, user_id),
  FOREIGN KEY(day, run_id) REFERENCES results(day, run_id)
);
CREATE INDEX IF NOT EXISTS rankings_rank ON rankings(day,run_id,rank);
CREATE INDEX IF NOT EXISTS rankings_user ON rankings(user_id,day);
CREATE TABLE IF NOT EXISTS posts (
  day TEXT NOT NULL, run_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('winner','top')),
  state TEXT NOT NULL, post_id TEXT, detail_json TEXT NOT NULL,
  PRIMARY KEY(day,run_id,kind),
  FOREIGN KEY(day,run_id) REFERENCES results(day,run_id)
);
CREATE TABLE IF NOT EXISTS claims (
  day TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('winner','top')),
  run_id TEXT NOT NULL, claimed_at TEXT NOT NULL,
  PRIMARY KEY(day,kind)
);

CREATE TABLE IF NOT EXISTS test_results (
  day TEXT NOT NULL, run_id TEXT NOT NULL, digest TEXT NOT NULL,
  participants INTEGER NOT NULL, valid_posts INTEGER, pages INTEGER,
  complete INTEGER NOT NULL CHECK (complete IN (0,1)), stop_reason TEXT,
  report_key TEXT NOT NULL, csv_key TEXT NOT NULL, png_key TEXT,
  received_at TEXT NOT NULL,
  PRIMARY KEY (day, run_id)
);
CREATE TABLE IF NOT EXISTS test_rankings (
  day TEXT NOT NULL, run_id TEXT NOT NULL, user_id TEXT NOT NULL,
  post_id TEXT NOT NULL, rank INTEGER NOT NULL, username TEXT, display_name TEXT,
  elapsed_ms INTEGER NOT NULL, distance_ms INTEGER NOT NULL, time_jst TEXT,
  PRIMARY KEY(day, run_id, user_id),
  FOREIGN KEY(day, run_id) REFERENCES test_results(day, run_id)
);
CREATE INDEX IF NOT EXISTS test_rankings_rank ON test_rankings(day,run_id,rank);
CREATE INDEX IF NOT EXISTS test_rankings_user ON test_rankings(user_id,day);
CREATE TABLE IF NOT EXISTS test_posts (
  day TEXT NOT NULL, run_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('winner','top')),
  state TEXT NOT NULL, post_id TEXT, detail_json TEXT NOT NULL,
  PRIMARY KEY(day,run_id,kind),
  FOREIGN KEY(day,run_id) REFERENCES test_results(day,run_id)
);
CREATE TABLE IF NOT EXISTS test_claims (
  day TEXT NOT NULL, claim_scope TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('winner','top')),
  run_id TEXT NOT NULL, claimed_at TEXT NOT NULL,
  PRIMARY KEY(day,claim_scope,kind)
);
