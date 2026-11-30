-- Muster migration 3: the week-of-evenings app. Only adds tables, so apps and
-- the Worker from before keep working. Run on the live D1 database BEFORE
-- deploying the Worker that reads these tables:
--   npx wrangler d1 execute muster --remote --file=migrate-3.sql
-- The new plan and reply details live in their own tables, not as columns on
-- plans and rsvps, so rows written by position elsewhere still fit.
CREATE TABLE IF NOT EXISTS eves (
  member_id TEXT NOT NULL,
  week TEXT NOT NULL,
  group_id TEXT NOT NULL,
  days TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (member_id, week)
);
CREATE INDEX IF NOT EXISTS eves_group ON eves (group_id, week);
CREATE INDEX IF NOT EXISTS eves_week ON eves (week);
CREATE TABLE IF NOT EXISTS plan_more (
  plan_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  day TEXT NOT NULL DEFAULT '',
  mins INTEGER NOT NULL DEFAULT -1,
  place TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS plan_more_group ON plan_more (group_id);
CREATE TABLE IF NOT EXISTS rsvp_late (
  plan_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  late INTEGER NOT NULL,
  PRIMARY KEY (plan_id, member_id)
);
CREATE INDEX IF NOT EXISTS rsvp_late_group ON rsvp_late (group_id);
