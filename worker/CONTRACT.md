# Muster server: the week-of-evenings contract

What the server takes and returns for the new app. Everything older apps send and
read is unchanged; the new app sends the ops below to `POST /api/g/:id/ops` (same
`{ ops: [...] }` body, same limits) and reads two extra keys from the group.

Dates are `YYYY-MM-DD`. Times are whole minutes after midnight (0 to 1439). A week
is named by its **Monday**. Anything malformed is skipped silently, as with every op.

## Ops

**Evening** `{ t: 'eve', m, w, d, v }`
- `m` a member of the group (not removed). `w` a real date that is a Monday.
  `d` an integer 0 (Monday) to 6 (Sunday). `v` is `'f'` free, `'n'` not free, `'-'` no answer.
- The window: the week's Friday (`w` + 4) must be no more than 11 days ago and no
  more than 400 days ahead, the same rule old weekends follow. So the current week
  and the one before are always accepted.
- Friday, Saturday and Sunday (d 4, 5, 6) also set that weekend's night for older
  apps: `f` to free, `n` to busy, `-` to no answer.

**Plan on a date** `{ t: 'plan', id, by, text, day, mins, place?, note? }`
- Recognised by `day` being a string. `id` 22 characters `[A-Za-z0-9_-]`, `by` a
  member, `text` required (80 characters, cleaned and word-filtered).
- `day` a real date whose Monday-to-Sunday week passes the window above.
- `mins` an integer 0 to 1439, required.
- `place` up to 80 characters, `note` up to 140, both cleaned and word-filtered.
  Leaving either out stores it empty: send them every time.
- Sending the same `id` again edits it (all fields). `{ t: 'plan', id, deleted: true }`
  scraps it, as today, and wipes its place and note at once. A scrapped plan stays
  scrapped: a later op with its `id` is skipped. At most 100 live plans per
  group, as today.
- A plan an older app made over several slots keeps them (and who can make which
  part) when edited here, as long as its date and time still fall on one of those
  slots. Moved anywhere else, it becomes a plan on that one slot.
- Older apps see a Friday, Saturday or Sunday plan on their board: Friday at any
  time is Friday night; Saturday or Sunday before 5 pm (mins < 1020) is the day,
  from 5 pm the night. A Monday to Thursday plan is invisible to older apps.

**Reply** `{ t: 'rsvp', p, m, v, late? }`, as today, plus:
- `late` an integer 1 to 1439: the time they will get there. Anything else, or
  leaving it out, means on time and clears any earlier time. `v: ''` clears it too.
- It is stored for any answer but only returned while the answer is `'in'`.

## What the group returns

`GET /api/g/:id` and every ops response carry the old keys unchanged
(`group`, `members`, `marks`, `plans`) and three more:

```
eves:   { <member id>: { <Monday>: 'f-n----' } }
plans2: [ { id, day, mins, text, place, note, by, at,
            rsvp: { <member id>: 'in' | 'maybe' | 'out' },
            late: { <member id>: minutes } } ]
push:   { a: true | false, i: true | false }
```

- `push` says whether this server can send notifications to each kind of phone
  (see Notifications below). Nothing else about the keys is returned.
- An ops response to a request that held at least one `device` op also carries
  `device: true | false` (see Push address below). Other responses have no `device`.

**Polling.** The `ETag` is the version and what the server can push to, quoted:
`"<version>-<f>"`, `<f>` being `ai`, `a`, `i` or `0` (neither). Send
`If-None-Match: "<version>-<f>"` with the push state the page last recorded: the
answer is 304 only when the version is the same AND the server's push state is
still `<f>`, so a page learns when keys are stored (or taken away) even in a quiet
group. A tag of the version alone, `"<version>"` (older pages and apps), is checked
on the version alone, as before. `W/` in front is ignored; anything else is a 200.
Older clients build their tag from `group.version` and never read the `ETag`, so
the suffixed header changes nothing for them.

- `eves` holds weeks whose Friday is no more than 10 days ago, only for current
  members. A string is seven characters, Monday first, `f` / `n` / `-`.
- A week answered only from an older app (or before this change) still shows: its
  Friday to Sunday come from the weekend nights (free is `f`, maybe or busy is
  `n`), Monday to Thursday are `-`. The first evening set for such a week keeps
  those three nights.
- A night with no weekend answer shows the person's usual for it (set by older
  apps), as older apps show it. So someone with a usual and no answers at all has
  Friday to Sunday filled in for every week from the first one sent to eleven
  weeks on. An evening answered in the new app, or a weekend night answered
  anywhere, wins over the usual.
- `plans2` is every live plan in the same window, in the order they were made
  (oldest first; the same order as `plans`). `at` is when it was made (ms).
  `late` is `{}` when nobody is late.
- Plans made by older apps have a date and time from their slot: Friday night,
  Saturday day/night or Sunday day/night of their weekend, at 7 pm (1140) for a
  night and midday (720) for a day; a plan over several slots uses its first.
  If an older app edits a plan without moving it, its time, place and note stay.
- The old `plans` list leaves out Monday to Thursday plans.

## Kept in step

- An older app answering Fri, Sat or Sun night sets that evening in `eves`.
  Its daytime slots change nothing in `eves`.
- The new app answering Fri, Sat or Sun evening sets that night for older apps.
- Removing a member, deleting the group and the nightly clean-up cover evenings,
  plan dates and late times. A week's evenings are forgotten with its weekend,
  35 days after its Friday.

## Notifications for new plans

**Push address** `{ t: 'device', m, kind, token, on }`, on the same ops endpoint.
- `m` a member of the group (not removed). `kind` is `'a'` (Android, an FCM
  token) or `'i'` (iPhone, an APNs token).
- `token`: for `'i'`, hex, 64 to 200 characters (kept in lower case); for `'a'`,
  `[A-Za-z0-9_:.-]`, 32 to 512 characters.
- `on: true` adds the address to this group, or renews it, and moves it to `m` if
  someone else in this group had it. `on` anything else (false, missing) removes it
  from this group.
- At most 5 addresses per member per group: a sixth drops their oldest
  (the one least recently registered).
- Addresses are never returned, and registering one does not change the group's
  version (so other phones are not made to fetch). Older apps never send this.
- Addresses go when the member leaves or is removed, when the group is deleted, at
  the nightly clean-up when not renewed for 60 days (so the app should re-register
  every couple of weeks), and when Google or Apple says one is dead (Google: 404,
  or a 400 about the token; Apple: 410, or 400 `BadDeviceToken` /
  `DeviceTokenNotForTopic`). A dead address goes from every group. Google's 403
  `SENDER_ID_MISMATCH` deletes nothing (it most likely means the wrong `FCM_KEY`
  is stored, and would otherwise wipe every Android address); it is logged once
  per send. The nightly clean-up also drops addresses and counts whose group has
  been deleted.
- Addresses are saved apart from the rest of a batch: if that fails, everything
  else in the batch is still saved and the answer is the usual 200.
- The answer to a request holding any `device` op carries `device: true` only when
  every `device` op in it was valid (member current, kind and token well formed)
  and saved; otherwise `device: false`, even if some were saved. A member who joins
  earlier in the same request counts as current. Record a registration only on
  `device: true`; on false, try again later.

**Whether the server can send** is in every group response as
`push: { a, i }`. `a` is true when `FCM_KEY` is set and is JSON with
`client_email`, `private_key` and `project_id`; `i` is true when `APNS_KEY` and
`APNS_KEY_ID` are set. The app offers New plans only when its own kind is true, so
the feature stays hidden until the secrets are stored, and appears by itself after.

**When something is sent.** After an ops batch is saved, each plan in it whose id
was new to the group (not an edit, a re-send or a delete; a plan from an older app
counts too) goes to the phones of everyone in the group except its maker. At most
3 new plans per batch are considered. It happens after the answer is sent and any
failure is ignored, so it never slows or fails the ops request.

A new plan is not sent (it is still saved and shown as normal):
- when its day is already past. The server knows no time zone, so "past" is any day
  before yesterday in UTC: a plan for yesterday (UTC) is still sent, as it may be
  today where the group is;
- when its maker has already had 3 plans sent in the last hour (rolling);
- when the group has already had 10 plans sent in the last 24 hours (rolling).

Anyone with a group's link can make plans in any member's name, so these limits
keep a group's phones from being made to buzz without end. Each sent plan is
counted in the `pushes` table, which keeps a day. A plan with nobody to tell (no
phone, of a kind the server can push to, held by a current member other than its
maker) is not counted. If no plan in a batch is sent,
no Android wake is sent either. If the count can't be kept (say the table is
missing), nothing is sent.

One ops request spends at most 40 requests on pushing (inside Cloudflare's free
plan limit of 50), in this order: Google's token swap, when its token is not
already held; every Android phone once; then iPhone alerts plan by plan (the
first new plan to every iPhone, then the second, then the third). Whatever is
past the 40 is not sent.

- **Android**: one message per phone per batch, however many plans, through FCM
  HTTP v1, and it is blank: `{ message: { token, android: { priority: 'HIGH' },
  data: { w: '1' } } }`. No group, plan or names go to Google. The app wakes, reads
  its groups and writes the notification itself, in the words below.
- **iPhone**: one alert per new plan per phone, through APNs (topic
  `com.matisseduffield.muster`, priority 10, expires after a day):
  `{ aps: { alert: { title, body }, sound: 'default' }, open: '/g/<group id>', plan: '<plan id>' }`.

**The words**
- title: `<maker's name> made a plan`
- body: `<plan text>, <Weekday> <day> <Month> at <time>. Can you make it?`, as in
  `Dinner at Nonna's, Friday 12 December at 7 pm. Can you make it?`
- If the plan text (trimmed) ends in `.`, `!` or `?`, it is followed by a single
  space and no comma: `Drinks! Friday 12 December at 7 pm. Can you make it?`
- Full English weekday and month, no leading zero on the day. Time in 12 hours with
  ` am` / ` pm`, minutes only when not zero: `7 pm`, `7:30 pm`, `12 pm` (noon),
  `12 am` (midnight). A plan from an older app takes its date and time from its
  slot, as `plans2` shows it.

**A plan changed or called off.** After an ops batch is saved, a plan that was
there before the batch (up to 3 a batch) is also sent when the batch:
- moved it: its day or its time is different (`moved`);
- gave it a new place: the place is different and not blank (`place`);
- called it off: `{ t: 'plan', id, deleted: true, by? }` (`off`).

New words alone, a new note, or a place taken away send nothing. It goes to the
phones of everyone in the group but whoever did it: the `by` of the edit, or the
`by` of the delete when it names a current member (older apps send none: then
everyone is told, with no name). A phone that has hidden the plan's maker is not
told, and a plan called off is not told to anyone whose answer was `out`. The
past-day rule and the 40-request budget are as for new plans. Changes are counted
apart from new plans, 3 an hour per person (kept in `pushes` under the person's id
with `+` after it), and count towards the group's 10 a day.

- **Android**: the same blank wake-up. The app knows each coming plan's day, time
  and place from the page (`watch`), sees what is different and writes the words.
- **iPhone**: `{ aps: { alert, sound, 'content-available': 1 }, open, ... }` with
  `plan, day, mins` for a moved plan (the app moves its own reminder for it),
  `plan` for a new place, and `gone: '<plan id>'` (no `plan`) for one called off
  (the app takes its reminder off; a tap opens the group).
- Words: `<name> changed a plan` or `<name> called off a plan` (`A plan changed`,
  `A plan was called off` with no name). Body, moved: `<text>, now <Weekday> <day>
  <Month> at <time>.` (`<text> Now ...` after text that ends a sentence); new
  place: `<text>, <Weekday> <day> <Month> at <time>. New place.` (the place itself
  is never sent); called off: `<text>, <Weekday> <day> <Month> at <time>.`

**On the day** there is nothing from the server: the phone shows its own reminder
at 9 am on the day of each coming plan its person hasn't said `out` to (two hours
before a plan that starts before 11 am), set by the page with `notify`.

**Secrets** (set with `npx wrangler secret put <NAME>`; never in the repo):
- `FCM_KEY`: the Firebase service account's JSON key, whole. Its `project_id`,
  `client_email` and `private_key` are used. Missing or unreadable: Android is skipped.
- `APNS_KEY` (the `.p8` key's text) and `APNS_KEY_ID`. Either one missing: iPhone
  is skipped. The Apple team id is taken from the app id the Worker already serves
  for universal links (`APPLE_LINKS` in worker.js); `APNS_TEAM_ID`, if set,
  overrides it and is otherwise not needed.

## For whoever deploys

Run `worker/migrate-3.sql` on the live D1 database before deploying this Worker;
the Worker reads the new tables and fails without them. The new plan and reply
details are kept in tables of their own (`plan_more`, `rsvp_late`) rather than as
new columns on `plans` and `rsvps`, so rows written by position (as the tests do)
still fit.

For notifications, in this order:

1. Run the migration (the `devices` and `pushes` tables) on the live database:

       npx wrangler d1 execute muster --remote --file=migrate-4.sql

2. Deploy the Worker.
3. Release the apps and the site that register addresses and read `push`.

The secrets can be stored at any time after step 2. Until they are, `push` says
false and nothing is sent. If the Worker ever runs without the migration, nothing
else breaks: ordinary changes, removing members, deleting groups and the nightly
clean-up all still work, addresses are not saved, and nothing is sent.
