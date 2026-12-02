-- Muster migration 5: the people a phone has hidden in a group, kept on that
-- phone's own row in devices, so New plans skips their plans for that phone.
-- A JSON list of member ids, or NULL for nobody. Only adds a column: apps and
-- Workers from before keep working, and the Worker works with or without it
-- (without it, nobody counts as hidden). Run once on the live D1 database:
--   npx wrangler d1 execute muster --remote --file=migrate-5.sql
-- (Run twice, it fails with "duplicate column name: hide" and changes nothing.)
ALTER TABLE devices ADD COLUMN hide TEXT;
