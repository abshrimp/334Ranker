CREATE TABLE IF NOT EXISTS flying_posts (
  day TEXT NOT NULL, run_id TEXT NOT NULL, user_id TEXT NOT NULL,
  post_id TEXT NOT NULL, username TEXT, display_name TEXT,
  elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms < 0),
  PRIMARY KEY(day, run_id, post_id),
  FOREIGN KEY(day, run_id) REFERENCES results(day, run_id)
);
CREATE INDEX IF NOT EXISTS flying_posts_user ON flying_posts(user_id,day);

CREATE TABLE IF NOT EXISTS test_flying_posts (
  day TEXT NOT NULL, run_id TEXT NOT NULL, user_id TEXT NOT NULL,
  post_id TEXT NOT NULL, username TEXT, display_name TEXT,
  elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms < 0),
  PRIMARY KEY(day, run_id, post_id),
  FOREIGN KEY(day, run_id) REFERENCES test_results(day, run_id)
);
CREATE INDEX IF NOT EXISTS test_flying_posts_user ON test_flying_posts(user_id,day);
