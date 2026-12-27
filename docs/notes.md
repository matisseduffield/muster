# Muster

Which evenings is everyone free. A friend group marks the evenings of the week
they are free, and everyone sees the same week: how many are free each night, and
the best night to pick.

- A group has a name and a private link (https://muster.teloone.au/g/…). Anyone
  with the link opens it, types their name and answers. No accounts.
- Invite shows a join code: four capital letters, good for a week, renewed each
  time Invite is opened. Friends enter it under "I have a code", or open
  https://muster.teloone.au/j/CODE. Wrong guesses are cut off at ten an hour.
- Seven evenings, Monday to Sunday, each free or not. The current week and up to
  seven ahead. Home is the group: the best night, how many are free each evening,
  your own row to tick, and the plans.
- Plans: anyone posts one on an evening with a start time, and optionally a place
  and a note. The group answers Going / Maybe / Can't; someone going can say what
  time they will get there if it is later than the start. A place opens in Maps.
- One look, dark, with one accent. The first run is a short animated welcome.
- A weekly reminder on the phone apps: Sunday at 6 pm, to mark the week ahead.
  A tap on it opens Your evenings on that week.
- Plans, on the phone apps: a notification when someone in one of your groups
  makes a plan, moves it to another day or time, gives it a new place or calls it
  off (not to whoever did it; a plan called off is not told to anyone who had said
  they can't come), and the phone's own reminder at 9 on the morning of each plan
  you haven't said no to (two hours before one that starts before 11). Tapping one
  opens the plan. The page gives each group the phone's
  push address (a `device` op) and takes it back when switched off. iPhone gets
  the words from Apple's push service. Android gets a blank Firebase push and
  then fetches its groups and writes the words itself (`app/.../Plans.kt`), so
  Google sees no content. Offered only when both the app (`push` in its `info`)
  and the server (`push` in the group) say pushes can work; both settings are
  then asked about once, after the first group.
- Works offline: the group lives on the device, changes queue and send later.
- Version 1 was weekends only (Friday night, Saturday and Sunday, day and night,
  free / maybe / busy). Copies of it still work against the server; how the two
  shapes are kept in step is in `worker/CONTRACT.md`.

## Layout

- `web/index.html`: the whole app (HTML/CSS/JS, no build step).
- `web/lib.js`: the rules (weeks, evenings, counts, the best night), tested by `node --test`.
- `web/sw.js`: opens the site with no signal. Network first, and it only touches
  the files it names: never `/api/`, and never a `/g/` address.
- `worker/worker.js`, `worker/schema.sql`: the server, a Cloudflare Worker named
  `muster` with a D1 database `muster` (binding `DB`). It also serves the web app,
  fetching it from the public `muster-releases` repo under `web/`.
- `worker/CONTRACT.md`: what the server takes and returns, and how old and new
  copies of the app see each other. `worker/migrate-3.sql`: the tables 2.0 added.
- `dev.mjs`: a local server with a demo group (`node dev.mjs 5186`).

## The iPhone app

`ios/` is a small Swift shell (XcodeGen, built by `.github/workflows/ios.yml` and `ios-release.yml`)
that shows the page from inside the app. It does not bundle `web/` as it is: `scripts/ios-bundle.mjs`
makes `ios/bundle/web` (not in git), a copy without what the iPhone app doesn't have, and the app
bundles that. Left out are the website's files (`sw.js`, `manifest.json`, the tab and home-screen
icons) and every part of `index.html` and `lib.js` between these marks:

```
/* ios:cut */ ... /* ios:end */          in scripts and styles
<!-- ios:cut --> ... <!-- ios:end -->    in markup
```

The marks are comments, so the website and the Android app are not changed by them. Marked today:
the website's head tags and service worker, its version stamp, the link to the Android app, its own
ways to share a link, save a calendar file and buzz, every test for whether an app is there, the
`data-theme` overrides, and the rules in `lib.js` that no page calls. The script stops the build on a
mark without its partner, on a file in `web/` it hasn't been told about, on a message to the app
that isn't on its list, and if any word on its `FORBIDDEN` list is still in the copy. **Anything new
that only the website or the Android app uses goes between marks**, and its names on that list.

```
node scripts/ios-bundle.mjs               # make ios/bundle/web and check it (run before xcodegen)
node scripts/ios-bundle.mjs --check DIR   # check a folder, such as the one inside a built app
```

## The server

`GET /api/g/<id>` returns a group, with an ETag of its version and whether the
server can send pushes (304 when neither has changed; see `worker/CONTRACT.md`).
`POST /api/g/<id>/code` returns the group's join code, `GET /api/code/<code>` the
group it leads to.
`POST /api/g/<id>/ops` applies a list of changes and returns the group. A group's
22-character id is its secret. A daily cron drops weeks more than 35 days old.

**Link previews.** A chat app shows a card beside a shared link: the picture `web/icons/share.png`
(drawn from `scripts/share-card.html`, 1200 x 630) and the page's `og:` tags. For a group's link and a
code's link the server writes the group's name into `og:title` as it serves the page ("Join Uni Mates on
Muster"; `previewTitle` in `worker/worker.js`). A code is looked up through the same count of wrong
guesses as the app's own asking (`codeGroup`), so a page is no way round the limit.

## Releasing

In this order, so nothing new ever talks to a server that doesn't know it yet:

1. `node --test` from this folder. If `lib.js` changed, raise its `?v=` in `index.html`.
2. The database: a change that adds tables runs its `worker/migrate-*.sql` on the live
   database first. The Worker fails without them.
3. The Worker: copy `worker/worker.js` beside `APPS/deploy/muster/wrangler.toml` and deploy
   as that file says.
4. The apps and the site:
   - Android: pushing a `v*` tag runs `release.yml`. It reads four repository variables for
     Firebase (New plans): `FIREBASE_APP_ID`, `FIREBASE_API_KEY`, `FIREBASE_PROJECT_ID`,
     `FIREBASE_SENDER_ID`. Without all four the app builds as before and never offers New plans.
   - iPhone: `ios-release.yml`, by hand. The push entitlement is in `ios/project.yml`.
   - The site: copy `web/` into `muster-releases/web/` and push. It follows within five minutes.

The apps offer New plans only once the server says it can send pushes to their kind
(`push` in each group it returns), so they can go out before the server's push keys are stored.
