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
(`group`, `members`, `marks`, `plans`) and two more:

```
eves:   { <member id>: { <Monday>: 'f-n----' } }
plans2: [ { id, day, mins, text, place, note, by, at,
            rsvp: { <member id>: 'in' | 'maybe' | 'out' },
            late: { <member id>: minutes } } ]
```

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

## For whoever deploys

Run `worker/migrate-3.sql` on the live D1 database before deploying this Worker;
the Worker reads the new tables and fails without them. The new plan and reply
details are kept in tables of their own (`plan_more`, `rsvp_late`) rather than as
new columns on `plans` and `rsvps`, so rows written by position (as the tests do)
still fit.
