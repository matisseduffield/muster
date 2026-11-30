-- Muster migration 4: push addresses for new-plan notifications, and a count of
-- what was pushed. Only adds tables, so apps and the Worker from before keep
-- working. Run on the live D1 database BEFORE deploying the Worker that reads them:
--   npx wrangler d1 execute muster --remote --file=migrate-4.sql
-- A phone's address in a group: kind a Android (FCM), i iPhone (APNs). at is
-- when it was last registered; the nightly clean-up drops ones older than 60 days.
CREATE TABLE IF NOT EXISTS devices (
  token TEXT NOT NULL,
  group_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (token, group_id)
);
CREATE INDEX IF NOT EXISTS devices_group ON devices (group_id);
-- When a new plan was pushed, and whose, so a group's phones can't be made to buzz
-- without end: a few per person an hour, a few more per group a day. Kept for a day.
CREATE TABLE IF NOT EXISTS pushes (
  group_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pushes_group ON pushes (group_id, at);
