-- Preserve existing rows and indexes; derived fields remain in R2 reports.
ALTER TABLE rankings DROP COLUMN distance_ms;
ALTER TABLE rankings DROP COLUMN time_jst;
ALTER TABLE test_rankings DROP COLUMN distance_ms;
ALTER TABLE test_rankings DROP COLUMN time_jst;
