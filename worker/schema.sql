-- Muster's store (Cloudflare D1). A group's id is its secret link. Ids for
-- members and plans come from the phones, so things made offline keep their
-- identity. A week is the date of its Friday; a member's answers for one
-- weekend are five characters, one per slot (Fri night, Sat day, Sat night,
-- Sun day, Sun night): f free, m maybe, b busy, - no answer.
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  name TEXT NOT NULL,
  usual TEXT NOT NULL DEFAULT '-----', -- what they usually are, for weekends not answered
  removed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS members_group ON members (group_id);
CREATE TABLE IF NOT EXISTS marks (
  member_id TEXT NOT NULL,
  week TEXT NOT NULL,
  group_id TEXT NOT NULL,
  slots TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (member_id, week)
);
CREATE INDEX IF NOT EXISTS marks_group ON marks (group_id, week);
CREATE INDEX IF NOT EXISTS marks_week ON marks (week);
-- A plan someone has called for one slot of one weekend.
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  week TEXT NOT NULL,
  slot INTEGER NOT NULL,
  text TEXT NOT NULL,
  by_id TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  mask INTEGER NOT NULL DEFAULT 0 -- its slots as bits when it runs over more than one
);
CREATE INDEX IF NOT EXISTS plans_group ON plans (group_id, week);
CREATE INDEX IF NOT EXISTS plans_week ON plans (week);
CREATE TABLE IF NOT EXISTS rsvps (
  plan_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  state TEXT NOT NULL, -- in | maybe | out
  updated_at INTEGER NOT NULL,
  part INTEGER NOT NULL DEFAULT 0, -- the slots they can make, as bits; 0 is all of it
  PRIMARY KEY (plan_id, member_id)
);
CREATE INDEX IF NOT EXISTS rsvps_group ON rsvps (group_id);
-- The week-of-evenings app (migrate-3.sql). A week here is the date of its
-- Monday; a member's evenings for it are seven characters, Monday first:
-- f free, n not free, - no answer. Weekend nights are kept in step with marks.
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
-- A plan's date and start time, place and note, beside its row in plans. A plan
-- from Monday to Thursday has slot 9 in plans, which older apps never see.
CREATE TABLE IF NOT EXISTS plan_more (
  plan_id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  day TEXT NOT NULL DEFAULT '',
  mins INTEGER NOT NULL DEFAULT -1, -- minutes after midnight; -1 unknown
  place TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS plan_more_group ON plan_more (group_id);
-- When someone going will get there, if late: minutes after midnight.
CREATE TABLE IF NOT EXISTS rsvp_late (
  plan_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  late INTEGER NOT NULL,
  PRIMARY KEY (plan_id, member_id)
);
CREATE INDEX IF NOT EXISTS rsvp_late_group ON rsvp_late (group_id);
-- A join code: four capital letters that lead to a group until they expire.
CREATE TABLE IF NOT EXISTS codes (
  code TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS codes_group ON codes (group_id);
-- A phone's push address in a group (migrate-4.sql): kind a Android (FCM), i iPhone
-- (APNs). at is when it was last registered; ones not renewed in 60 days go.
-- hide (migrate-5.sql): the members this phone has hidden in the group, as a JSON list, or NULL.
CREATE TABLE IF NOT EXISTS devices (
  token TEXT NOT NULL,
  group_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL,
  hide TEXT,
  PRIMARY KEY (token, group_id)
);
CREATE INDEX IF NOT EXISTS devices_group ON devices (group_id);
-- When a new plan was pushed, and whose: a few per person an hour, a few more per
-- group a day. Kept for a day.
CREATE TABLE IF NOT EXISTS pushes (
  group_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pushes_group ON pushes (group_id, at);
-- Wrong guesses at a code in the last hour, by a stub of the asker's hashed address.
CREATE TABLE IF NOT EXISTS guesses (
  who TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  since INTEGER NOT NULL
);

-- Error reports from the app and the server (worker: "Error reports"). One row per distinct error.
CREATE TABLE IF NOT EXISTS oops (
  key TEXT PRIMARY KEY,        -- first 20 hex of SHA-256 of side, platform, version, message, top stack line
  side TEXT NOT NULL,          -- app | server
  platform TEXT NOT NULL,      -- ios | android | web | server
  version TEXT NOT NULL,
  place TEXT NOT NULL,         -- the page, with any group link blanked
  message TEXT NOT NULL,
  stack TEXT NOT NULL,
  count INTEGER NOT NULL,
  first_at INTEGER NOT NULL,   -- ms since 1970
  last_at INTEGER NOT NULL
) WITHOUT ROWID;
