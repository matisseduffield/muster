// Muster's server: a Cloudflare Worker with a D1 database (binding DB).
//
//   GET  /api/g/:id       the whole group: { group, members, marks, plans, eves, plans2, push }
//   POST /api/g/:id/ops   apply changes { ops: [...] }, answer with the group
//   POST /api/g/:id/code  the group's join code: { code, until }
//   POST /api/g/:id/delete  delete the group for everyone, at once
//   GET  /api/code/:code  the group a join code leads to: { id }
//   GET  /app          the app's store page (App Store on an iPhone or iPad, else Google Play)
//   GET  /, /g/:id, /j/:code, ...   the web app, served from the public muster-releases repo
//   POST /api/oops        an error report from the app (see "Error reports" at the end)
//   scheduled             the daily Cron Trigger: forget weekends long past
//
// There are no accounts: a group's 22-character random id is its link, and
// anyone holding it can read and change the group. Responses carry the group's
// version (and what the server can push to) as an ETag, so polling an unchanged
// group costs a 304.
//
// Deleting a group removes its people, answers, plans and codes and blanks its
// row, leaving only the random id. The id stays so a phone holding queued
// changes can't bring the group back: a group with no name reads as gone (404),
// and phones forget a group that answers 404.
//
// Someone who leaves, or is removed, is erased: their name, answers and replies
// go. Plans they called stay, with no name on them.
//
// A join code is four capital letters that lead to a group for a week, so a
// group can be read out or typed. One group has one live code; asking again
// returns it and gives it another week. Codes are short, so wrong guesses are
// counted per network address (kept only as a scrambled stub) and cut off.
//
// Ops (anything malformed is skipped, so one bad change can't jam a phone's queue):
//   { t: 'group', name }                      start the group, or rename it
//   { t: 'member', id, name?, usual?, removed? }
//   { t: 'mark', m, w, i, v }                 member m, week w (its Friday), slot i 0-4, v one of f m b -
//   { t: 'plan', id, w, i, text, by, s? }     call a plan; { t: 'plan', id, deleted: true, by? } scraps it
//                                             (by: who scrapped it, so their own phones are not told).
//                                             s: its slots as bits when it runs over more than one
//   { t: 'rsvp', p, m, v, s?, late? }         v: in | maybe | out | '' (no answer). s: the slots they can make, as bits.
//                                             late: the time they'll get there, minutes after midnight
// For the week-of-evenings app (worker/CONTRACT.md has the detail):
//   { t: 'eve', m, w, d, v }                  member m, week w (its Monday), evening d 0-6, v one of f n -
//   { t: 'plan', id, by, text, day, mins, place?, note? }   a plan on a date, starting mins after midnight
// The two kinds are kept in step: a weekend night answered one way shows the
// other way too, and a plan made either way carries both its slot and its date.
//   { t: 'device', m, kind, token, on, hide? } a phone's push address for member m: kind 'a' Android, 'i' iPhone.
//                                             hide: the members that phone has hidden in the group, whose
//                                             new plans it is never sent (a list sent replaces the one kept;
//                                             no list leaves the one kept as it was)
// A new plan is pushed to the other members' phones once the batch is saved, and so
// is a plan moved to another day or time, given a new place, or called off.
// Android gets a blank wake-up and asks what is new; iPhone gets the words.
// Schema in schema.sql.

// A live group always has a name, so a blank one marks a deleted group.
const LIVE = "name <> ''";
const WEB = 'https://raw.githubusercontent.com/matisseduffield/muster-releases/main/web/';
// The app comes only from the stores; old links to /app go to its store page.
const APP_STORE = 'https://apps.apple.com/app/id6833402685';
const PLAY = 'https://play.google.com/store/apps/details?id=com.matisseduffield.muster';
const storePage = request => (/iPhone|iPad|iPod/.test(request.headers?.get?.('User-Agent') || '') ? APP_STORE : PLAY);
const ID = /^[A-Za-z0-9_-]{22}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SLOTS = /^[fmb-]{5}$/;
const MAX_OPS = 200;
const MAX_BODY = 64 * 1024;
const MAX_MEMBERS = 40;
const MAX_PLANS = 100;
const DAY = 24 * 60 * 60 * 1000;
// Weekends are sent while they are at most this old, and forgotten after KEEP_DAYS.
const SHOW_DAYS = 10;
const KEEP_DAYS = 35;
const AHEAD_DAYS = 400;
// Join codes: no vowels, so they never spell anything.
const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
const CODE = /^[BCDFGHJKLMNPQRSTVWXZ]{4}$/;
const CODE_DAYS = 7;
const GUESSES = 10;
const HOUR = 60 * 60 * 1000;
// Push addresses: a few per person per group, forgotten when not renewed for a while.
const ANDROID_TOKEN = /^[A-Za-z0-9_:.-]{32,512}$/;
const APPLE_TOKEN = /^[0-9A-Fa-f]{64,200}$/;
const MAX_DEVICES = 5;
// The most people one phone's list of hidden people in a group holds (a group holds 40).
const MAX_HIDE = 40;
const DEVICE_DAYS = 60;
// At most this many new plans pushed from one batch (and as many changed ones), in at most this many requests
// (Google's token swap counts as one), well inside the free plan's 50 per request.
const MAX_NEWS = 3;
const PUSH_BUDGET = 40;
// Plans (new, changed or called off) pushed at most this often: per person in an hour, per group in a day.
const MAKER_PUSHES = 3;
const GROUP_PUSHES = 10;
// When the last push address was registered, so ones registered in the same moment still have an order.
let lastAt = 0;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
  'Access-Control-Max-Age': '86400',
};
// Group links are secrets: never leak them in a Referer, never index them.
const PRIVATE = { 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' };

// The iPhone app, so links to groups open in it. Apple reads this once per install.
const APPLE_LINKS = {
  applinks: { details: [{ appIDs: ['4CN49LRZ9H.com.matisseduffield.muster'], components: [{ '/': '/g/*' }, { '/': '/j/*' }] }] },
};

// The Android app, likewise: the fingerprints of the keys its builds are signed with. The first is
// our own key (the copy downloaded from our website); the second is the key Google Play signs its
// copy with (Play Console, App signing).
const ANDROID_LINKS = [{
  relation: ['delegate_permission/common.handle_all_urls'],
  target: {
    namespace: 'android_app',
    package_name: 'com.matisseduffield.muster',
    sha256_cert_fingerprints: [
      'C9:A9:3E:D3:E7:AC:D0:C2:63:8A:98:F5:32:E6:F7:A6:93:9D:9B:F5:6B:83:60:DD:5F:ED:8D:94:D9:76:3D:02',
      'DE:84:19:AD:59:4A:CC:00:B8:B7:22:9E:C0:15:CD:66:BD:7D:13:43:D5:0A:B4:D4:3A:DD:C7:F8:11:0E:AD:AE',
    ],
  },
}];

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS, ...PRIVATE, ...headers } });
const fail = (status, error) => json({ error }, status);
const dateKey = ms => new Date(ms).toISOString().slice(0, 10);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    try {
      if (url.pathname === '/api/oops' && request.method === 'POST') return await oopsReport(request, env);
      const api = url.pathname.match(/^\/api\/g\/([^/]+)(\/ops|\/code|\/delete)?$/);
      if (api) {
        const id = api[1];
        if (!ID.test(id)) return fail(404, 'No such group');
        if (request.method === 'GET' && !api[2]) return await getGroup(env, id, request);
        if (request.method === 'POST' && api[2] === '/ops') return await applyOps(env, id, request, ctx);
        if (request.method === 'POST' && api[2] === '/code') return await groupCode(env, id);
        if (request.method === 'POST' && api[2] === '/delete') return await deleteGroup(env, id);
        return fail(405, 'Not allowed');
      }
      const code = url.pathname.match(/^\/api\/code\/([^/]+)$/);
      if (code) return request.method === 'GET' ? await findCode(env, code[1], request) : fail(405, 'Not allowed');
      if (url.pathname === '/.well-known/apple-app-site-association') return json(APPLE_LINKS, 200, { 'Cache-Control': 'public, max-age=3600' });
      if (url.pathname === '/.well-known/assetlinks.json') return json(ANDROID_LINKS, 200, { 'Cache-Control': 'public, max-age=3600' });
      if (url.pathname === '/app') return new Response(null, { status: 302, headers: { Location: storePage(request), 'Cache-Control': 'no-store', ...PRIVATE } });
      if (request.method === 'GET') return await serveWeb(url.pathname, url.search, env, request);
      return fail(405, 'Not allowed');
    } catch (e) {
      oopsServer(env, ctx, e, url.pathname);
      return fail(500, 'Something went wrong');
    }
  },
  async scheduled(event, env) {
    await oopsTidy(env);
    try { await nightly(env); } catch (e) { await oopsServer(env, null, e, 'nightly'); throw e; }
  },
};

async function nightly(env) {
    const old = dateKey(Date.now() - KEEP_DAYS * DAY);
    // Push addresses and counts first and on their own (before removed people are
    // erased below), so a fault there never stops the rest of the clean-up.
    await aside(env.DB, [
      env.DB.prepare('DELETE FROM devices WHERE member_id IN (SELECT id FROM members WHERE removed = 1)'),
      // Phones renew their push address every couple of weeks; one not renewed is gone.
      env.DB.prepare('DELETE FROM devices WHERE at < ?').bind(Date.now() - DEVICE_DAYS * DAY),
      env.DB.prepare('DELETE FROM pushes WHERE at < ?').bind(Date.now() - DAY),
      // Left behind by a change that crossed a group's deletion: a deleted group keeps its row, blank.
      env.DB.prepare(`DELETE FROM devices WHERE group_id NOT IN (SELECT id FROM groups WHERE ${LIVE})`),
      env.DB.prepare(`DELETE FROM pushes WHERE group_id NOT IN (SELECT id FROM groups WHERE ${LIVE})`),
    ]);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM marks WHERE week < ?').bind(old),
      // A week of evenings goes with its weekend: when its Friday is past keeping.
      env.DB.prepare('DELETE FROM eves WHERE week < ?').bind(addDays(old, -4)),
      env.DB.prepare('DELETE FROM rsvp_late WHERE plan_id IN (SELECT id FROM plans WHERE week < ?)').bind(old),
      env.DB.prepare('DELETE FROM rsvps WHERE plan_id IN (SELECT id FROM plans WHERE week < ?)').bind(old),
      env.DB.prepare('DELETE FROM plan_more WHERE plan_id IN (SELECT id FROM plans WHERE week < ?)').bind(old),
      env.DB.prepare('DELETE FROM plans WHERE week < ?').bind(old),
      env.DB.prepare('DELETE FROM codes WHERE expires <= ?').bind(Date.now()),
      // People removed before leaving erased them: erase them now.
      env.DB.prepare('DELETE FROM marks WHERE member_id IN (SELECT id FROM members WHERE removed = 1)'),
      env.DB.prepare('DELETE FROM eves WHERE member_id IN (SELECT id FROM members WHERE removed = 1)'),
      env.DB.prepare('DELETE FROM rsvp_late WHERE member_id IN (SELECT id FROM members WHERE removed = 1)'),
      env.DB.prepare('DELETE FROM rsvps WHERE member_id IN (SELECT id FROM members WHERE removed = 1)'),
      env.DB.prepare('DELETE FROM members WHERE removed = 1'),
      env.DB.prepare('DELETE FROM guesses WHERE since <= ?').bind(Date.now() - HOUR),
    ]);
}

// Statements on the push tables, run apart from everything else: if they fail (say
// the tables are not there yet), nothing else is lost. True when they were saved.
async function aside(db, stmts) {
  if (!stmts.length) return true;
  try { await db.batch(stmts); return true; } catch (e) { console.error('push tables', e && e.message); return false; }
}

async function readGroup(env, id, now) {
  const from = dateKey(now - SHOW_DAYS * DAY);
  const [g, members, marks, plans, rsvps, eves] = await env.DB.batch([
    env.DB.prepare(`SELECT id, name, version FROM groups WHERE id = ? AND ${LIVE}`).bind(id),
    env.DB.prepare('SELECT id, name, usual FROM members WHERE group_id = ? AND removed = 0 ORDER BY created_at, id').bind(id),
    env.DB.prepare('SELECT member_id, week, slots FROM marks WHERE group_id = ? AND week >= ?').bind(id, from),
    env.DB.prepare(
      'SELECT p.id, p.week, p.slot, p.mask, p.text, p.by_id, p.created_at, x.day, x.mins, x.place, x.note FROM plans p ' +
      'LEFT JOIN plan_more x ON x.plan_id = p.id AND x.group_id = p.group_id WHERE p.group_id = ? AND p.deleted = 0 AND p.week >= ? ORDER BY p.created_at, p.id'
    ).bind(id, from),
    env.DB.prepare(
      'SELECT r.plan_id, r.member_id, r.state, r.part, COALESCE(l.late, 0) AS late FROM rsvps r ' +
      'LEFT JOIN rsvp_late l ON l.plan_id = r.plan_id AND l.member_id = r.member_id AND l.group_id = r.group_id ' +
      'WHERE r.group_id = ? AND r.plan_id IN (SELECT id FROM plans WHERE group_id = ? AND deleted = 0 AND week >= ?)'
    ).bind(id, id, from),
    env.DB.prepare('SELECT member_id, week, days FROM eves WHERE group_id = ? AND week >= ?').bind(id, addDays(from, -4)),
  ]);
  if (!g.results.length) return null;
  const here = new Set(members.results.map(m => m.id));
  const byMember = {};
  for (const r of marks.results) if (here.has(r.member_id)) (byMember[r.member_id] ||= {})[r.week] = r.slots;
  // Evenings: as answered, or else read from that weekend's answers, or else from
  // the person's usual, night by night, as older apps show a weekend.
  const evenings = {}, usual = {};
  for (const m of members.results) usual[m.id] = m.usual || '';
  for (const r of eves.results) if (here.has(r.member_id)) (evenings[r.member_id] ||= {})[r.week] = r.days;
  for (const r of marks.results) if (here.has(r.member_id)) {
    const monday = addDays(r.week, -4), mine = (evenings[r.member_id] ||= {});
    if (!(monday in mine)) mine[monday] = weekendEves(r.slots, usual[r.member_id]);
  }
  // Weeks answered neither way, from the first one sent to a few past the furthest the app shows.
  let friday = fridayOf(from);
  if (friday < from) friday = addDays(friday, 7);
  for (const m of members.results) {
    const said = weekendEves('', usual[m.id]);
    if (said === '-------') continue;
    const mine = (evenings[m.id] ||= {});
    for (let k = 0; k < USUAL_WEEKS; k++) {
      const monday = addDays(friday, 7 * k - 4);
      if (!(monday in mine)) mine[monday] = said;
    }
  }
  const byPlan = {}, lates = {};
  const masks = {}, parts = {};
  for (const p of plans.results) if (many(p.mask)) masks[p.id] = p.mask;
  for (const r of rsvps.results) if (here.has(r.member_id)) {
    (byPlan[r.plan_id] ||= {})[r.member_id] = r.state;
    // Only part of a longer event: kept when it names some, not all, of the event's slots.
    const some = r.part & (masks[r.plan_id] || 0);
    if (some && some !== masks[r.plan_id]) (parts[r.plan_id] ||= {})[r.member_id] = some;
    if (r.state === 'in' && r.late > 0) (lates[r.plan_id] ||= {})[r.member_id] = r.late;
  }
  return {
    group: g.results[0],
    members: members.results,
    marks: byMember,
    // Plans on a weekday have no slot an older app could show.
    plans: plans.results.filter(p => goodSlot(p.slot)).map(p => ({ id: p.id, w: p.week, i: p.slot, text: p.text, by: p.by_id, at: p.created_at, rsvp: byPlan[p.id] || {}, ...(masks[p.id] ? { s: masks[p.id] } : {}), ...(parts[p.id] ? { part: parts[p.id] } : {}) })),
    eves: evenings,
    plans2: plans.results.map(p => {
      // Plans from before dates were kept have their date read from their slot.
      const when = p.day ? { day: p.day, mins: p.mins } : slotWhen(p.week, goodSlot(p.slot) ? p.slot : 0);
      return { id: p.id, day: when.day, mins: when.mins, text: p.text, place: p.place || '', note: p.note || '', by: p.by_id, at: p.created_at, rsvp: byPlan[p.id] || {}, late: lates[p.id] || {} };
    }),
    // Whether this server can push to each kind of phone: Android, iPhone. Only yes or no.
    push: { a: pushFlag(env).includes('a'), i: pushFlag(env).includes('i') },
  };
}

// A group's tag is its version and what this server can push to: "12-ai", "12-a",
// "12-i" or "12-0". A tag of the version alone (from older pages and apps) is
// checked on the version alone, as before, so a change in push is only told to
// those that ask about it.
const pushFlag = env => (googleAccount(env) ? 'a' : '') + (appleReady(env) ? 'i' : '') || '0';
const groupTag = (env, version) => `"${version}-${pushFlag(env)}"`;
function sameTag(asked, env, version) {
  const m = typeof asked === 'string' && asked.replace(/^W\//, '').match(/^"(\d+)(?:-(ai|a|i|0))?"$/);
  return !!m && m[1] === String(version) && (m[2] === undefined || m[2] === pushFlag(env));
}

async function getGroup(env, id, request) {
  const head = await env.DB.prepare(`SELECT version FROM groups WHERE id = ? AND ${LIVE}`).bind(id).first();
  if (!head) return fail(404, 'No such group');
  if (sameTag(request.headers.get('If-None-Match'), env, head.version)) {
    return new Response(null, { status: 304, headers: { ETag: groupTag(env, head.version), ...CORS, ...PRIVATE } });
  }
  const group = await readGroup(env, id, Date.now());
  if (!group) return fail(404, 'No such group');
  return json(group, 200, { ETag: groupTag(env, group.group.version) });
}

function randomCode() {
  let code = '';
  while (code.length < 4) {
    // Bytes past 239 are thrown back, so every letter is as likely as the next.
    for (const b of crypto.getRandomValues(new Uint8Array(8))) if (b < 240 && code.length < 4) code += LETTERS[b % 20];
  }
  return code;
}

// The group's code: the one it has, with another week on it, or a new one.
async function groupCode(env, id) {
  const db = env.DB, now = Date.now(), until = now + CODE_DAYS * DAY;
  if (!await db.prepare(`SELECT id FROM groups WHERE id = ? AND ${LIVE}`).bind(id).first()) return fail(404, 'No such group');
  const have = await db.prepare('SELECT code FROM codes WHERE group_id = ? AND expires > ? ORDER BY expires DESC').bind(id, now).first();
  if (have) {
    await db.batch([db.prepare('UPDATE codes SET expires = ? WHERE code = ?').bind(until, have.code)]);
    return json({ code: have.code, until });
  }
  for (let k = 0; k < 8; k++) {
    const code = randomCode();
    // A code another group still holds is left alone; one that has run out is taken over.
    const [made] = await db.batch([db.prepare(
      'INSERT INTO codes (code, group_id, expires) VALUES (?, ?, ?) ' +
      'ON CONFLICT(code) DO UPDATE SET group_id = excluded.group_id, expires = excluded.expires WHERE codes.expires <= ?'
    ).bind(code, id, until, now)]);
    if (made.meta && made.meta.changes) return json({ code, until });
  }
  return fail(503, 'Try again');
}

// Who is asking, without keeping their address: a stub of its hash. An IPv6
// address counts by its network, since one phone can hold a great many.
async function asker(request) {
  let ip = request.headers.get('CF-Connecting-IP') || 'local';
  if (ip.includes(':')) ip = ip.split(':').slice(0, 4).join(':');
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('muster ' + ip));
  return [...new Uint8Array(hash)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}

// Where a join code leads: the group's id, null for a miss, or 'limit' once this caller has guessed too often.
// A miss counts, whoever asks (the app, or the page a code's link opens), so there is one count and no way round it.
async function codeGroup(env, raw, request) {
  const db = env.DB, now = Date.now();
  const who = await asker(request);
  const tries = await db.prepare('SELECT n FROM guesses WHERE who = ? AND since > ?').bind(who, now - HOUR).first();
  if (tries && tries.n >= GUESSES) return 'limit';
  const code = String(raw).toUpperCase();
  const hit = CODE.test(code) ? await db.prepare('SELECT group_id FROM codes WHERE code = ? AND expires > ?').bind(code, now).first() : null;
  if (hit) return { id: hit.group_id };
  // A miss counts; the count starts again an hour after its first.
  await db.batch([db.prepare(
    'INSERT INTO guesses (who, n, since) VALUES (?, 1, ?) ON CONFLICT(who) DO UPDATE SET ' +
    'n = CASE WHEN guesses.since <= ? THEN 1 ELSE guesses.n + 1 END, since = CASE WHEN guesses.since <= ? THEN excluded.since ELSE guesses.since END'
  ).bind(who, now, now - HOUR, now - HOUR)]);
  return null;
}

async function findCode(env, raw, request) {
  const hit = await codeGroup(env, raw, request);
  if (hit === 'limit') return fail(429, 'Too many tries');
  return hit ? json(hit) : fail(404, 'No such code');
}

// The word filter: slurs and a few crude words are starred out of anything typed.
// The list is kept as hashes, so the words themselves aren't written here.
const BAD = new Set([336914794, 373809855, 919192496, 1372089695, 1584456691, 1825958011, 1937589700, 2090526271, 2235558830, 2285825857, 2307522440, 2491417249, 2505785029, 2758825305, 3114006918, 3168946342, 3573646226, 3656079069, 3691556361, 4010308924, 4064161250, 4137990222, 4146676842, 4183830597, 4203129625, 4253324943]);
// The same words with doubled letters pulled to one, for words typed drawn out.
const BAD_FLAT = new Set([336914794, 373809855, 641486548, 919192496, 958105440, 1372089695, 1584456691, 1631846163, 1825958011, 1937589700, 2090526271, 2235558830, 2307522440, 2491417249, 3114006918, 3168946342, 3573646226, 3691556361, 3739672974, 3990946575, 4010308924, 4035825995, 4137990222, 4146676842, 4253324943]);
const LOOKALIKE = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };
function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
function isBad(word) {
  // Read as it sounds: lower case, digits and signs as the letters they stand for. A 1 can be an i or an l.
  const bare = word.toLowerCase().replace(/^[^a-z0-9\$]+|[^a-z0-9$]+$/g, '');
  const read = one => bare.replace(/[013457\$!]/g, c => (c === '1' ? one : LOOKALIKE[c])).replace(/[^a-z]/g, '');
  const hit = (set, x) => x.length > 2 && (set.has(hash(x)) || (x.endsWith('s') && set.has(hash(x.slice(0, -1)))));
  // Only a drawn-out word is read with its doubles pulled in, so ordinary words that differ by a double stay.
  return [read('i'), read('l')].some(w => hit(BAD, w) || (/(.)\1\1/.test(w) && (hit(BAD, w.replace(/(.)\1{2,}/g, '$1$1')) || hit(BAD_FLAT, w.replace(/(.)\1+/g, '$1')))));
}
const mask = s => s.replace(/\S+/g, w => (isBad(w) ? '***' : w));

// Letters, digits and ordinary punctuation on one line; nothing a page could trip on later.
function cleanText(s, max) {
  if (typeof s !== 'string') return '';
  return mask(s.replace(/[\x00-\x1F\x7F\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim());
}

async function deleteGroup(env, id) {
  const db = env.DB, now = Date.now();
  if (!await db.prepare(`SELECT id FROM groups WHERE id = ? AND ${LIVE}`).bind(id).first()) return fail(404, 'No such group');
  await db.batch([
    db.prepare('DELETE FROM rsvp_late WHERE group_id = ?').bind(id),
    db.prepare('DELETE FROM rsvps WHERE group_id = ?').bind(id),
    db.prepare('DELETE FROM plan_more WHERE group_id = ?').bind(id),
    db.prepare('DELETE FROM plans WHERE group_id = ?').bind(id),
    db.prepare('DELETE FROM eves WHERE group_id = ?').bind(id),
    db.prepare('DELETE FROM marks WHERE group_id = ?').bind(id),
    db.prepare('DELETE FROM members WHERE group_id = ?').bind(id),
    db.prepare('DELETE FROM codes WHERE group_id = ?').bind(id),
    db.prepare("UPDATE groups SET name = '', version = 0, created_at = ?, updated_at = ? WHERE id = ?").bind(now, now, id),
  ]);
  await aside(db, [db.prepare('DELETE FROM devices WHERE group_id = ?').bind(id), db.prepare('DELETE FROM pushes WHERE group_id = ?').bind(id)]);
  return json({ deleted: true });
}

// A weekend's Friday, not long past and not absurdly far ahead.
function goodWeek(w, now) {
  if (typeof w !== 'string' || !DATE.test(w)) return false;
  const t = Date.parse(w + 'T00:00:00Z');
  if (Number.isNaN(t) || dateKey(t) !== w || new Date(t).getUTCDay() !== 5) return false;
  return t >= now - (SHOW_DAYS + 1) * DAY && t <= now + AHEAD_DAYS * DAY;
}
// Ids must be real strings: an array holding one would pass the pattern and then break the query.
const isId = v => typeof v === 'string' && ID.test(v);
const goodSlot = i => Number.isInteger(i) && i >= 0 && i <= 4;
const goodMask = m => Number.isInteger(m) && m >= 1 && m <= 31;
const many = m => goodMask(m) && (m & (m - 1)) !== 0;
const lowest = m => Math.log2(m & -m);

// Dates, all as YYYY-MM-DD in UTC so the server's own clock never shifts them.
const addDays = (k, n) => dateKey(Date.parse(k + 'T00:00:00Z') + n * DAY);
const realDate = k => typeof k === 'string' && DATE.test(k) && dateKey(Date.parse(k + 'T00:00:00Z')) === k;
// Monday 0 to Sunday 6.
const weekday = k => (new Date(k + 'T00:00:00Z').getUTCDay() + 6) % 7;
// The Friday of a date's Monday-to-Sunday week: the week older apps file it under.
const fridayOf = k => addDays(k, 4 - weekday(k));
// A week's Monday, or a plan's date, is good when its Friday is one goodWeek takes.
const goodMonday = (w, now) => realDate(w) && weekday(w) === 0 && goodWeek(addDays(w, 4), now);
const goodDay = (k, now) => realDate(k) && goodWeek(fridayOf(k), now);
const goodMins = n => Number.isInteger(n) && n >= 0 && n <= 1439;
// Weekend nights against evenings: slots 0, 2 and 4 are Friday, Saturday and Sunday evenings.
const NIGHT_EVE = { f: 'f', m: 'n', b: 'n', '-': '-' };
const EVE_NIGHT = { f: 'f', n: 'b', '-': '-' };
// A week's evenings from its weekend's answers (slots), each unanswered night taken from the usual.
const weekendEves = (slots, usual) => '----' + [0, 2, 4].map(i => NIGHT_EVE[slots[i] && slots[i] !== '-' ? slots[i] : usual[i]] || '-').join('');
// How many weeks a usual is shown for, from the oldest week sent.
const USUAL_WEEKS = 11;
const EVENING = 17 * 60, NIGHT_MINS = 19 * 60, DAY_MINS = 12 * 60;
// A slot's date and a time to show for it: 7 pm for a night, midday for a day.
const slotWhen = (w, i) => ({ day: addDays(w, [0, 1, 1, 2, 2][i]), mins: i % 2 ? DAY_MINS : NIGHT_MINS });
// A date and time's slot: only Friday to Sunday have one; 9 marks a weekday plan older apps can't show.
function daySlot(day, mins) {
  const d = weekday(day);
  if (d === 4) return 0;
  if (d === 5) return mins < EVENING ? 1 : 2;
  if (d === 6) return mins < EVENING ? 3 : 4;
  return 9;
}

async function applyOps(env, id, request, ctx) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) return fail(413, 'Too much at once');
  let body;
  try { body = JSON.parse(raw); } catch { return fail(400, 'Not JSON'); }
  const ops = body && body.ops;
  if (!Array.isArray(ops) || !ops.length || ops.length > MAX_OPS) return fail(400, 'Bad changes');

  const now = Date.now();
  const db = env.DB;
  const [g, mem, pl] = await db.batch([
    db.prepare('SELECT name FROM groups WHERE id = ?').bind(id),
    db.prepare('SELECT id, removed FROM members WHERE group_id = ?').bind(id),
    db.prepare(
      'SELECT p.id, p.deleted, p.week, p.slot, x.day, x.mins, x.place FROM plans p ' +
      'LEFT JOIN plan_more x ON x.plan_id = p.id AND x.group_id = p.group_id WHERE p.group_id = ?'
    ).bind(id),
  ]);
  if (g.results.length && !g.results[0].name) return fail(404, 'No such group');
  let exists = g.results.length > 0;
  const members = new Map(mem.results.map(m => [m.id, !m.removed]));
  const plans = new Map(pl.results.map(p => [p.id, !p.deleted]));
  const live = map => [...map.values()].filter(Boolean).length;
  const out = [];
  // Plans this batch makes (ids not seen before), to push. Push addresses go in a
  // batch of their own, in order, after the rest: they change nothing in the group
  // (so no new version), and if they fail the rest is still saved.
  const fresh = [];
  // Plans that were here before this batch and that it edits or scraps, each with who did
  // it (when the change says, and they are in the group): told to the others if its day,
  // time or place is different once the batch is saved, or it is gone.
  const was = new Map(pl.results.filter(p => !p.deleted).map(p => [p.id, p]));
  const edited = new Map();
  const side = [];
  // Whether every push address sent was taken (null when none was sent).
  let device = null;
  // Each phone's list of hidden people, kept on its own row: apart again, as the column
  // (migrate-5.sql) may not be there yet, and without it the address is still taken.
  const hides = [];
  // One weekend slot, as a mark op sets it.
  const setMark = (m, w, i, v) => db.prepare(
    'INSERT INTO marks (member_id, week, group_id, slots, updated_at) VALUES (?, ?, ?, ?, ?) ' +
    'ON CONFLICT(member_id, week) DO UPDATE SET slots = substr(slots, 1, ?) || ? || substr(slots, ?), updated_at = excluded.updated_at WHERE group_id = excluded.group_id'
  ).bind(m, w, id, '-----'.slice(0, i) + v + '-----'.slice(i + 1), now, i, v, i + 2);
  // One evening. A week not answered this way yet starts as it was shown: from its
  // weekend's answers, each unanswered night from the usual (as weekendEves).
  const setEve = (m, w, d, v) => [
    db.prepare(
      "INSERT INTO eves (member_id, week, group_id, days, updated_at) SELECT ?, ?, ?, '----' || " +
      [1, 3, 5].map(k => `CASE COALESCE(NULLIF(substr(k.slots, ${k}, 1), '-'), substr(k.usual, ${k}, 1)) WHEN 'f' THEN 'f' WHEN 'm' THEN 'n' WHEN 'b' THEN 'n' ELSE '-' END`).join(' || ') +
      ', ? FROM (SELECT (SELECT slots FROM marks WHERE member_id = ? AND week = ? AND group_id = ?) AS slots, ' +
      '(SELECT usual FROM members WHERE id = ? AND group_id = ?) AS usual) k WHERE 1 ON CONFLICT(member_id, week) DO NOTHING'
    ).bind(m, w, id, now, m, addDays(w, 4), id, m, id),
    db.prepare('UPDATE eves SET days = substr(days, 1, ?) || ? || substr(days, ?), updated_at = ? WHERE member_id = ? AND week = ? AND group_id = ?')
      .bind(d, v, d + 2, now, m, w, id),
  ];
  // A plan's date, time, place and note. Its row is only made for a plan of this group.
  const setMore = (pid, day, mins, place, note, keep) => db.prepare(
    'INSERT INTO plan_more (plan_id, group_id, day, mins, place, note) SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM plans WHERE id = ? AND group_id <> ?) ' +
    (keep
      // From an older app: the place and note stay, and so do the date and time while the plan keeps its slot.
      ? 'ON CONFLICT(plan_id) DO UPDATE SET ' + ['day', 'mins'].map(c => `${c} = CASE WHEN EXISTS (SELECT 1 FROM plans WHERE id = excluded.plan_id AND group_id = excluded.group_id AND week = ? AND slot = ?) THEN plan_more.${c} ELSE excluded.${c} END`).join(', ')
      : 'ON CONFLICT(plan_id) DO UPDATE SET day = excluded.day, mins = excluded.mins, place = excluded.place, note = excluded.note') +
    ' WHERE plan_more.group_id = excluded.group_id'
  ).bind(pid, id, day, mins, place, note, pid, id, ...(keep ? [...keep, ...keep] : []));

  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    if (op.t === 'group') {
      const name = cleanText(op.name, 40);
      if (!name) continue;
      if (exists) out.push(db.prepare('UPDATE groups SET name = ? WHERE id = ?').bind(name, id));
      else out.push(db.prepare('INSERT INTO groups (id, name, version, created_at, updated_at) VALUES (?, ?, 0, ?, ?)').bind(id, name, now, now));
      exists = true;
      continue;
    }
    if (!exists) continue;
    if (op.t === 'member') {
      if (!isId(op.id)) continue;
      const name = op.name === undefined ? null : cleanText(op.name, 24) || null;
      const usual = typeof op.usual === 'string' && SLOTS.test(op.usual) ? op.usual : null;
      if (op.removed) {
        if (!members.has(op.id)) continue;
        out.push(
          db.prepare('DELETE FROM marks WHERE member_id = ? AND group_id = ?').bind(op.id, id),
          db.prepare('DELETE FROM eves WHERE member_id = ? AND group_id = ?').bind(op.id, id),
          db.prepare('DELETE FROM rsvp_late WHERE member_id = ? AND group_id = ?').bind(op.id, id),
          db.prepare('DELETE FROM rsvps WHERE member_id = ? AND group_id = ?').bind(op.id, id),
          db.prepare('DELETE FROM members WHERE id = ? AND group_id = ?').bind(op.id, id));
        side.push(db.prepare('DELETE FROM devices WHERE member_id = ? AND group_id = ?').bind(op.id, id));
        members.delete(op.id);
        continue;
      }
      if (!members.has(op.id)) {
        if (!name || live(members) >= MAX_MEMBERS) continue;
        // An id already used in another group stays theirs: nothing is added here.
        out.push(db.prepare('INSERT INTO members (id, group_id, name, usual, removed, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?) ON CONFLICT(id) DO NOTHING')
          .bind(op.id, id, name, usual || '-----', now, now));
        members.set(op.id, true);
      } else {
        // Rows from before leaving erased people may still be marked removed; they stay out.
        if (!members.get(op.id)) continue;
        out.push(db.prepare('UPDATE members SET name = COALESCE(?, name), usual = COALESCE(?, usual), updated_at = ? WHERE id = ? AND group_id = ?')
          .bind(name, usual, now, op.id, id));
      }
    } else if (op.t === 'mark') {
      if (!members.get(op.m) || !goodWeek(op.w, now) || !goodSlot(op.i) || typeof op.v !== 'string' || !/^[fmb-]$/.test(op.v)) continue;
      out.push(setMark(op.m, op.w, op.i, op.v));
      // A night is that evening too.
      if (op.i % 2 === 0) out.push(...setEve(op.m, addDays(op.w, -4), 4 + op.i / 2, NIGHT_EVE[op.v]));
    } else if (op.t === 'eve') {
      if (!members.get(op.m) || !goodMonday(op.w, now) || !Number.isInteger(op.d) || op.d < 0 || op.d > 6 || typeof op.v !== 'string' || !/^[fn-]$/.test(op.v)) continue;
      out.push(...setEve(op.m, op.w, op.d, op.v));
      // Friday to Sunday evenings are that weekend's nights too.
      if (op.d >= 4) out.push(setMark(op.m, addDays(op.w, 4), (op.d - 4) * 2, EVE_NIGHT[op.v]));
    } else if (op.t === 'plan' && typeof op.day === 'string' && !op.deleted) {
      // A plan on a date, from the week-of-evenings app.
      const text = cleanText(op.text, 80);
      if (!isId(op.id) || !text || !members.get(op.by) || !goodDay(op.day, now) || !goodMins(op.mins)) continue;
      // A scrapped plan stays scrapped: a late edit from a phone that was offline can't bring it back.
      if (plans.get(op.id) === false) continue;
      if (!plans.has(op.id) && live(plans) >= MAX_PLANS) continue;
      const week = fridayOf(op.day), slot = daySlot(op.day, op.mins);
      out.push(setMore(op.id, op.day, op.mins, cleanText(op.place, 80), cleanText(op.note, 140)));
      // A plan over several slots (from an older app) keeps them, and who can make which
      // part, while its date and time stay on one of them; moved anywhere else it is one slot.
      const stays = 'plans.week = excluded.week AND (plans.mask >> excluded.slot) & 1 = 1';
      out.push(db.prepare(
        'INSERT INTO plans (id, group_id, week, slot, mask, text, by_id, deleted, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, 0, ?, ?) ' +
        `ON CONFLICT(id) DO UPDATE SET week = excluded.week, slot = CASE WHEN ${stays} THEN plans.slot ELSE excluded.slot END, ` +
        `mask = CASE WHEN ${stays} THEN plans.mask ELSE 0 END, text = excluded.text, deleted = 0, updated_at = excluded.updated_at WHERE group_id = excluded.group_id`
      ).bind(op.id, id, week, slot, text, op.by, now, now));
      if (!plans.has(op.id)) fresh.push(op.id);
      else if (was.has(op.id)) edited.set(op.id, op.by);
      plans.set(op.id, true);
    } else if (op.t === 'plan') {
      if (!isId(op.id)) continue;
      if (op.deleted) {
        if (!plans.has(op.id)) continue;
        out.push(db.prepare('UPDATE plans SET deleted = 1, updated_at = ? WHERE id = ? AND group_id = ?').bind(now, op.id, id));
        // Its place and note (which may be someone's address) go at once, not at the clean-up.
        out.push(db.prepare("UPDATE plan_more SET place = '', note = '' WHERE plan_id = ? AND group_id = ?").bind(op.id, id));
        if (was.has(op.id) && plans.get(op.id)) edited.set(op.id, members.get(op.by) ? op.by : null);
        plans.set(op.id, false);
        continue;
      }
      const text = cleanText(op.text, 80);
      // Over several slots, the first one is its slot, so older apps still show it.
      const mask = many(op.s) ? op.s : 0, slot = mask ? lowest(mask) : op.i;
      if (!text || !members.get(op.by) || !goodWeek(op.w, now) || !goodSlot(slot)) continue;
      if (plans.get(op.id) === false) continue;
      if (!plans.has(op.id) && live(plans) >= MAX_PLANS) continue;
      // Its date and time, from its (first) slot, for the week-of-evenings app.
      const when = slotWhen(op.w, slot);
      out.push(setMore(op.id, when.day, when.mins, '', '', [op.w, slot]));
      out.push(db.prepare(
        'INSERT INTO plans (id, group_id, week, slot, mask, text, by_id, deleted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?) ' +
        'ON CONFLICT(id) DO UPDATE SET week = excluded.week, slot = excluded.slot, mask = excluded.mask, text = excluded.text, deleted = 0, updated_at = excluded.updated_at WHERE group_id = excluded.group_id'
      ).bind(op.id, id, op.w, slot, mask, text, op.by, now, now));
      if (!plans.has(op.id)) fresh.push(op.id);
      else if (was.has(op.id)) edited.set(op.id, op.by);
      plans.set(op.id, true);
    } else if (op.t === 'rsvp') {
      if (!plans.get(op.p) || !members.get(op.m)) continue;
      if (op.v === 'in' || op.v === 'maybe' || op.v === 'out') {
        out.push(db.prepare(
          'INSERT INTO rsvps (plan_id, member_id, group_id, state, part, updated_at) VALUES (?, ?, ?, ?, ?, ?) ' +
          'ON CONFLICT(plan_id, member_id) DO UPDATE SET state = excluded.state, part = excluded.part, updated_at = excluded.updated_at WHERE group_id = excluded.group_id'
        ).bind(op.p, op.m, id, op.v, goodMask(op.s) ? op.s : 0, now));
        // Running late is kept only while there is a time; an answer without one clears it.
        const late = Number.isInteger(op.late) && op.late >= 1 && op.late <= 1439 ? op.late : 0;
        out.push(late
          ? db.prepare(
            'INSERT INTO rsvp_late (plan_id, member_id, group_id, late) VALUES (?, ?, ?, ?) ' +
            'ON CONFLICT(plan_id, member_id) DO UPDATE SET late = excluded.late WHERE rsvp_late.group_id = excluded.group_id'
          ).bind(op.p, op.m, id, late)
          : db.prepare('DELETE FROM rsvp_late WHERE plan_id = ? AND member_id = ? AND group_id = ?').bind(op.p, op.m, id));
      } else if (op.v === '') {
        out.push(db.prepare('DELETE FROM rsvps WHERE plan_id = ? AND member_id = ? AND group_id = ?').bind(op.p, op.m, id));
        out.push(db.prepare('DELETE FROM rsvp_late WHERE plan_id = ? AND member_id = ? AND group_id = ?').bind(op.p, op.m, id));
      }
    } else if (op.t === 'device') {
      const shape = op.kind === 'a' ? ANDROID_TOKEN : op.kind === 'i' ? APPLE_TOKEN : null;
      const good = !!members.get(op.m) && !!shape && typeof op.token === 'string' && shape.test(op.token);
      device = device !== false && good;
      if (!good) continue;
      const token = op.kind === 'i' ? op.token.toLowerCase() : op.token;
      if (op.on === true) {
        // Added or renewed (and moved to this person if someone else here had it),
        // then only their newest few are kept. Each one registered is a moment newer than the last.
        lastAt = Math.max(now, lastAt + 1);
        side.push(
          db.prepare(
            'INSERT INTO devices (token, group_id, member_id, kind, at) VALUES (?, ?, ?, ?, ?) ' +
            'ON CONFLICT(token, group_id) DO UPDATE SET member_id = excluded.member_id, kind = excluded.kind, at = excluded.at'
          ).bind(token, id, op.m, op.kind, lastAt),
          db.prepare('DELETE FROM devices WHERE group_id = ? AND member_id = ? AND token NOT IN (SELECT token FROM devices WHERE group_id = ? AND member_id = ? ORDER BY at DESC LIMIT ?)')
            .bind(id, op.m, id, op.m, MAX_DEVICES));
        if (Array.isArray(op.hide)) {
          const list = [...new Set(op.hide.filter(x => isId(x) && x !== op.m))].slice(0, MAX_HIDE);
          hides.push(db.prepare('UPDATE devices SET hide = ? WHERE token = ? AND group_id = ?').bind(list.length ? JSON.stringify(list) : null, token, id));
        }
      } else {
        side.push(db.prepare('DELETE FROM devices WHERE token = ? AND group_id = ?').bind(token, id));
      }
    }
  }

  if (!exists) return fail(404, 'No such group');
  if (out.length) {
    out.push(db.prepare('UPDATE groups SET version = version + 1, updated_at = ? WHERE id = ?').bind(now, id));
    await db.batch(out);
  }
  if (!await aside(db, side) && device !== null) device = false;
  else if (hides.length) { try { await db.batch(hides); } catch (e) { /* before migrate-5.sql: nobody counts as hidden */ } }
  // Pushed after the answer, so a slow or failing push never holds up or fails the changes.
  if (fresh.length || edited.size) {
    const edits = [...edited].slice(0, MAX_NEWS).map(([pid, who]) => ({ id: pid, who, was: was.get(pid) }));
    const job = notify(env, id, fresh.slice(0, MAX_NEWS), edits).catch(e => { console.error('push failed', e && e.message); return oopsServer(env, null, e, 'push'); });
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(job);
  }
  const group = await readGroup(env, id, now);
  // Only when push addresses were sent: true when all of them were taken and saved.
  if (device !== null) group.device = device;
  return json(group, 200, { ETag: groupTag(env, group.group.version) });
}

// ---- Push ----
// A new plan goes to the phones of everyone else in the group who asked for it. So does
// a plan moved to another day or time, or given a new place (to everyone but whoever
// changed it), and a plan called off (to everyone but whoever did, and not to anyone
// who had said they can't come).
// Android: a blank message through Google (FCM) that only wakes the app, which then
// reads the group and writes the notification itself, so Google never sees a plan.
// iPhone: an alert through Apple (APNs) with the words. Secrets (set with wrangler,
// never written here): FCM_KEY, a Google service account's JSON; APNS_KEY, the .p8
// key's text, with APNS_KEY_ID. Without them that kind is skipped. The Apple team
// comes from APPLE_LINKS above, unless APNS_TEAM_ID is set.

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// "7 pm", "7:30 pm", "12 pm" for noon, "12 am" for midnight.
function clockWords(mins) {
  const h = Math.floor(mins / 60), m = mins % 60, h12 = (h + 11) % 12 + 1;
  return `${h12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'am' : 'pm'}`;
}
// What the notification says. The Android app builds the same words itself.
// Text that ends a sentence itself is followed by a space, anything else by a comma.
function planWords(name, text, day, mins) {
  text = text.trim();
  return {
    title: `${name} made a plan`,
    body: `${text}${/[.!?]$/.test(text) ? ' ' : ', '}${WEEKDAYS[weekday(day)]} ${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]} at ${clockWords(mins)}. Can you make it?`,
  };
}

// A plan moved ('moved'), given a new place ('place') or called off ('off'). The place
// itself is never in the words. With no name (whoever did it has left): "A plan changed".
function changeWords(kind, name, text, day, mins) {
  text = text.trim();
  const ends = /[.!?]$/.test(text), join = ends ? ' ' : ', ';
  const when = `${WEEKDAYS[weekday(day)]} ${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]} at ${clockWords(mins)}`;
  if (kind === 'off') return { title: name ? `${name} called off a plan` : 'A plan was called off', body: `${text}${join}${when}.` };
  return {
    title: name ? `${name} changed a plan` : 'A plan changed',
    body: kind === 'moved' ? `${text}${join}${ends ? 'Now' : 'now'} ${when}.` : `${text}${join}${when}. New place.`,
  };
}

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const textBytes = s => new TextEncoder().encode(s);
// A PEM key's body as bytes. Escaped line breaks (as a key pasted from JSON has) are taken too.
const pemBytes = pem => Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\\n|\s/g, '')), c => c.charCodeAt(0));
async function signJwt(header, claims, key, algo) {
  const head = b64url(textBytes(JSON.stringify(header))) + '.' + b64url(textBytes(JSON.stringify(claims)));
  return head + '.' + b64url(await crypto.subtle.sign(algo, key, textBytes(head)));
}

// Kept between requests while the Worker stays warm. Each remembers which secret it came from.
let googleAuth = null; // { from, token, until }
let appleAuth = null; // { from, jwt, made }

// One line per kind of failure in a send: the service, the HTTP status and the reason, never
// an address, a name, a group or a plan. Seen with `wrangler tail`. A request that could not
// connect or got no answer at all (no status) is a line of its own.
// Each kind is also kept as an error report (see "Error reports"), written once the send is done.
function logFailures(env, service, failures) {
  const seen = new Map();
  for (const f of failures) seen.set(f, (seen.get(f) || 0) + 1);
  for (const [f, n] of seen) {
    console.error(`push failed: ${service} ${f}${n > 1 ? ` (${n} times)` : ''}`);
    pushOops.push({ message: `push failed: ${service} ${f}`, place: 'push', platform: 'server' });
  }
}
// Push failures waiting to be kept as error reports.
const pushOops = [];
async function keepPushOops(env) {
  for (const r of pushOops.splice(0)) await oopsKeep(env, 'server', r);
}
// A reason as sent: letters, digits and a few signs, short.
const reasonWord = s => (typeof s === 'string' && /^[A-Za-z0-9_.-]{1,60}$/.test(s) ? s : 'no reason given');

function googleAccount(env) {
  try {
    const sa = JSON.parse(env.FCM_KEY);
    if (sa && typeof sa.project_id === 'string' && typeof sa.client_email === 'string' && typeof sa.private_key === 'string') return sa;
  } catch {}
  return null;
}

// Google's access token: a signed request swapped for one good for an hour, renewed a few minutes early.
const googleKept = env => !!googleAuth && googleAuth.from === env.FCM_KEY && googleAuth.until > Date.now() + 5 * 60 * 1000;
async function googleToken(env, sa) {
  const now = Date.now();
  if (googleKept(env)) return googleAuth.token;
  let key;
  try { key = await crypto.subtle.importKey('pkcs8', pemBytes(sa.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']); }
  catch { throw new Error('google key not usable'); }
  const iat = Math.floor(now / 1000);
  const assertion = await signJwt({ alg: 'RS256', typ: 'JWT' }, {
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600,
  }, key, { name: 'RSASSA-PKCS1-v1_5' });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  });
  if (!res.ok) {
    const why = `google token ${res.status} ${reasonWord(((await readError(res)) || {}).error)}`;
    throw new Error(why);
  }
  const got = await res.json();
  if (!got || typeof got.access_token !== 'string') throw new Error('google token missing');
  googleAuth = { from: env.FCM_KEY, token: got.access_token, until: now + (Number(got.expires_in) || 3600) * 1000 };
  return googleAuth.token;
}

// The team is the part of the app's id before the first dot; APNS_TEAM_ID, when set, is used instead.
const APPLE_TEAM = APPLE_LINKS.applinks.details[0].appIDs[0].split('.')[0];
const appleTeam = env => env.APNS_TEAM_ID || APPLE_TEAM;
const appleReady = env => !!(env.APNS_KEY && env.APNS_KEY_ID);
const appleFrom = env => env.APNS_KEY_ID + ' ' + appleTeam(env) + ' ' + env.APNS_KEY;
// Apple's token: made at most every 45 minutes (Apple refuses one renewed within 20, or older than 60).
async function appleToken(env) {
  const now = Date.now(), from = appleFrom(env);
  if (appleAuth && appleAuth.from === from && appleAuth.made > now - 45 * 60 * 1000) return appleAuth.jwt;
  let key;
  try { key = await crypto.subtle.importKey('pkcs8', pemBytes(env.APNS_KEY), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']); }
  catch { throw new Error('apple key not usable'); }
  const jwt = await signJwt({ alg: 'ES256', kid: env.APNS_KEY_ID }, { iss: appleTeam(env), iat: Math.floor(now / 1000) }, key, { name: 'ECDSA', hash: 'SHA-256' });
  appleAuth = { from, jwt, made: now };
  return jwt;
}

async function readError(res) {
  try { return await res.json(); } catch { return null; }
}

// One blank wake-up per phone. Returns the addresses Google says are dead.
async function sendAndroid(env, sa, tokens) {
  const auth = await googleToken(env, sa);
  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  const dead = [], failures = [];
  await Promise.allSettled(tokens.map(async token => {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: { token, android: { priority: 'HIGH' }, data: { w: '1' } } }),
      });
    } catch (e) { failures.push('no answer (could not connect, or the connection ended)'); return; }
    if (res.ok) return;
    const err = (await readError(res)) || {};
    const e = err.error || {}, message = typeof e.message === 'string' ? e.message : '';
    const code = ((Array.isArray(e.details) ? e.details : []).find(d => d && d.errorCode) || {}).errorCode;
    failures.push(`${res.status} ${reasonWord(code || e.status)}`);
    // Gone, or not a token at all.
    if (res.status === 404 || (res.status === 400 && /token/i.test(message))) dead.push(token);
    else if (res.status === 401) googleAuth = null;
    // A 403 (SENDER_ID_MISMATCH: made for another Firebase project, most likely the wrong key
    // stored here) deletes nothing: that would wipe every Android address. It is logged.
  }));
  logFailures(env, 'google', failures);
  return dead;
}

// One alert per plan per phone. Returns the addresses Apple says are dead.
async function sendApple(env, sends) {
  const jwt = await appleToken(env);
  const dead = new Set(), failures = [];
  await Promise.allSettled(sends.map(async ({ token, payload }) => {
    let res;
    try {
      res = await fetch(`https://api.push.apple.com/3/device/${token}`, {
        method: 'POST',
        headers: {
          authorization: 'bearer ' + jwt,
          'apns-topic': 'com.matisseduffield.muster',
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'apns-expiration': String(Math.floor(Date.now() / 1000) + 24 * 60 * 60),
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
    } catch (e) { failures.push('no answer (could not connect, or the connection ended)'); return; }
    if (res.ok) return;
    const reason = ((await readError(res)) || {}).reason;
    failures.push(`${res.status} ${reasonWord(reason)}`);
    if (res.status === 410 || (res.status === 400 && (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic'))) dead.add(token);
    else if (res.status === 403 && (reason === 'ExpiredProviderToken' || reason === 'InvalidProviderToken')) appleAuth = null;
  }));
  logFailures(env, 'apple', failures);
  return [...dead];
}

// The people a phone has hidden, from its row: a set of member ids, empty for none or anything unreadable.
function hiddenBy(text) {
  if (typeof text !== 'string') return new Set();
  try { const list = JSON.parse(text); return new Set(Array.isArray(list) ? list.filter(isId).slice(0, MAX_HIDE) : []); } catch { return new Set(); }
}

// The news from one batch, to the phones of everyone in the group but whoever made it:
// its new plans (not to a phone that has hidden the maker), and the plans it moved,
// gave a new place or called off.
async function notify(env, id, fresh, edits = []) {
  const sa = googleAccount(env), apple = appleReady(env);
  if (!sa && !apple) return;
  const db = env.DB;
  const marks = list => list.map(() => '?').join(', ');
  const planRows = () => db.prepare(
      'SELECT p.id, p.week, p.slot, p.text, p.by_id, p.deleted, x.day, x.mins, x.place, m.name FROM plans p ' +
      'LEFT JOIN plan_more x ON x.plan_id = p.id AND x.group_id = p.group_id ' +
      'LEFT JOIN members m ON m.id = p.by_id AND m.group_id = p.group_id AND m.removed = 0 ' +
      `WHERE p.group_id = ? AND p.id IN (${marks([...fresh, ...edits])})`
    ).bind(id, ...fresh, ...edits.map(e => e.id));
  const deviceRows = cols => db.prepare(
    `SELECT ${cols} FROM devices d JOIN members m ON m.id = d.member_id AND m.group_id = d.group_id AND m.removed = 0 ` +
    'WHERE d.group_id = ? ORDER BY d.at DESC'
  ).bind(id);
  // For the changed plans: who changed them, by name, and who had said they can't come.
  const more = edits.length ? [
    db.prepare(`SELECT id, name FROM members WHERE group_id = ? AND removed = 0 AND id IN (${marks(edits)})`).bind(id, ...edits.map(e => e.who || '')),
    db.prepare(`SELECT plan_id, member_id FROM rsvps WHERE group_id = ? AND state = 'out' AND plan_id IN (${marks(edits)})`).bind(id, ...edits.map(e => e.id)),
  ] : [];
  // Only plans saved in this group; and each phone with the people it has hidden.
  // Before migrate-5.sql there is no such column: nobody is hidden.
  let pl, dv, who, out;
  try { [pl, dv, who, out] = await db.batch([planRows(), deviceRows('d.token, d.kind, d.member_id, d.hide'), ...more]); }
  catch (e) { [pl, dv, who, out] = await db.batch([planRows(), deviceRows('d.token, d.kind, d.member_id'), ...more]); }
  const hidden = new Map(dv.results.map(d => [d, hiddenBy(d.hide)]));
  // Whether this phone hears of this: not from the one who did it, not about a plan whose
  // maker is hidden there, and not that a plan is off when its person wasn't coming.
  const tells = (d, p) => d.member_id !== p.by && !hidden.get(d).has(p.maker) && !(p.skip && p.skip.has(d.member_id));
  const found = new Map(pl.results.map(p => [p.id, p]));
  // A plan from an older app has its date and time from its slot, as plans2 shows it.
  const whenOf = p => (p.day && goodMins(p.mins) ? { day: p.day, mins: p.mins } : slotWhen(p.week, goodSlot(p.slot) ? p.slot : 0));
  // The server knows no time zone, so a plan is past once its day is before yesterday in UTC.
  const now = Date.now(), past = dateKey(now - DAY);
  // New plans: still live, and their maker still here.
  const made = fresh.filter(pid => found.has(pid) && !found.get(pid).deleted && found.get(pid).name).map(pid => {
    const p = found.get(pid), when = whenOf(p);
    return { id: p.id, by: p.by_id, maker: p.by_id, day: when.day, words: planWords(p.name, p.text, when.day, when.mins), more: { plan: p.id } };
  });
  // Changed plans: called off, or else on another day or at another time, or else at a new place.
  const names = new Map(((who && who.results) || []).map(m => [m.id, m.name]));
  for (const e of edits) {
    const p = found.get(e.id);
    if (!p || made.some(x => x.id === e.id)) continue;
    const before = whenOf(e.was), when = p.deleted ? before : whenOf(p);
    const kind = p.deleted ? 'off' : when.day !== before.day || when.mins !== before.mins ? 'moved' : p.place && p.place !== (e.was.place || '') ? 'place' : '';
    if (!kind) continue;
    made.push({
      id: p.id, by: e.who || '', maker: p.by_id, day: when.day,
      words: changeWords(kind, names.get(e.who), p.text, when.day, when.mins),
      skip: kind === 'off' ? new Set(out.results.filter(r => r.plan_id === p.id).map(r => r.member_id)) : null,
      // The iPhone app, woken in the background, takes off its own reminder for a plan
      // that is off and moves the one for a plan that moved.
      wake: true,
      more: kind === 'off' ? { gone: p.id } : kind === 'moved' ? { plan: p.id, day: when.day, mins: when.mins } : { plan: p.id },
    });
  }
  // Only phones of a kind this server can push to; and news with nobody to tell
  // (no such phone but its maker's) is not counted against the limits below.
  const phones = dv.results.filter(d => (d.kind === 'a' && sa) || (d.kind === 'i' && apple));
  const due = made.filter(p => p.day >= past && phones.some(d => tells(d, p)));
  if (!due.length) return;
  // Anyone with the link can make plans in anyone's name, so a group's phones are not
  // left to buzz without end: each plan is counted only while whoever made or changed
  // it has had fewer than MAKER_PUSHES in the last hour and the group fewer than
  // GROUP_PUSHES in the last day. Counted and checked in one statement each, so two
  // batches at once can't both slip through. If the count can't be kept, nothing is sent.
  // Changes are counted apart from new plans (under the person's id with a mark after
  // it), so a plan made and then tidied up can still be called off within the hour.
  const countAs = p => (p.wake ? (p.by || p.maker) + '+' : p.by);
  const counted = await db.batch(due.map(p => db.prepare(
    'INSERT INTO pushes (group_id, member_id, at) SELECT ?, ?, ? WHERE ' +
    '(SELECT COUNT(*) FROM pushes WHERE group_id = ? AND member_id = ? AND at > ?) < ? AND ' +
    '(SELECT COUNT(*) FROM pushes WHERE group_id = ? AND at > ?) < ?'
  ).bind(id, countAs(p), now, id, countAs(p), now - HOUR, MAKER_PUSHES, id, now - DAY, GROUP_PUSHES)));
  const plans = due.filter((p, k) => counted[k].meta && counted[k].meta.changes);
  if (!plans.length) return;
  // The budget is spent on every Android phone once (after Google's token, when it
  // has to be fetched), then on iPhone alerts plan by plan. The rest is not sent.
  const jobs = [];
  let left = PUSH_BUDGET;
  if (sa) {
    const all = dv.results.filter(d => d.kind === 'a' && plans.some(p => tells(d, p))).map(d => d.token);
    const swap = googleKept(env) ? 0 : 1;
    const tokens = all.slice(0, Math.max(0, left - swap));
    if (tokens.length) {
      left -= swap + tokens.length;
      jobs.push(sendAndroid(env, sa, tokens));
    }
  }
  if (apple) {
    const sends = [];
    for (const p of plans) for (const d of dv.results) {
      if (d.kind !== 'i' || !tells(d, p) || sends.length >= left) continue;
      sends.push({ token: d.token, payload: { aps: { alert: p.words, sound: 'default', ...(p.wake ? { 'content-available': 1 } : {}) }, open: '/g/' + id, ...p.more } });
    }
    if (sends.length) jobs.push(sendApple(env, sends));
  }
  const dead = [];
  for (const r of await Promise.allSettled(jobs)) {
    if (r.status === 'fulfilled') dead.push(...r.value);
    // Only the lines made here (service, status, reason); anything else could carry more.
    else {
      const why = 'push failed: ' + (r.reason && /^(google|apple) [\w .-]+$/.test(r.reason.message) ? r.reason.message : 'could not send');
      console.error(why);
      pushOops.push({ message: why, stack: r.reason && r.reason.stack, place: 'push', platform: 'server' });
    }
  }
  // A dead address is dead in every group it was given to.
  if (dead.length) await db.batch(dead.map(t => db.prepare('DELETE FROM devices WHERE token = ?').bind(t)));
  await keepPushOops(env);
}

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png' };
async function serveWeb(path, search = '', env, request) {
  let file = path.replace(/^\/+/, '');
  // A link with a stroke after it (some chat apps add one) is the same link.
  const link = file.match(/^([gj])\/([^/]+)\/?$/);
  if (!file || link) file = 'index.html';
  if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*\.(html|js|json|woff2|svg|png)$/.test(file)) return fail(404, 'Not found');
  const version = /^\?v=\d+$/.test(search) ? search : '';
  const res = await fetch(WEB + file + version, { cf: { cacheTtl: 300, cacheEverything: true } });
  if (!res.ok) return fail(404, 'Not found');
  const type = TYPES[file.split('.').pop()];
  // The page is checked every time, so it and the versions it names arrive together.
  const cache = file.endsWith('.html') ? 'no-cache' : version || file.endsWith('.woff2') ? 'public, max-age=604800' : 'public, max-age=60';
  const headers = { 'Content-Type': type, 'Cache-Control': cache, ...PRIVATE };
  const title = link && env && env.DB ? await previewTitle(env, link[1], link[2], request).catch(() => '') : '';
  if (!title) return new Response(res.body, { headers });
  return new Response((await res.text()).replace(OG_TITLE, (all, before, after) => before + title + after), { headers });
}

// What a chat app shows beside a group's link or a code's link: the page's own picture and line, with the
// group's name in the title. Whoever holds the link can already read the group, so the name tells them nothing
// new; a code is looked up through the same count of wrong guesses as the app's own asking.
const OG_TITLE = /(<meta property="og:title" content=")[^"]*(">)/;
const attr = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function previewTitle(env, kind, key, request) {
  let id = key;
  if (kind === 'j') {
    const hit = await codeGroup(env, key, request);
    if (!hit || hit === 'limit') return '';
    id = hit.id;
  } else if (!ID.test(id)) return '';
  const g = await env.DB.prepare(`SELECT name FROM groups WHERE id = ? AND ${LIVE}`).bind(id).first();
  if (!g || !g.name) return '';
  return attr(kind === 'j' ? `Join ${g.name} on Muster` : `${g.name}: when are you free?`);
}

// ---- Error reports --------------------------------------------------------------------------------------------
// POST /api/oops: the app's error reports (web/oops.js sends them as text/plain with no-cors, so no CORS is needed;
// platform is i, a or w: iPhone, Android or website),
// and anything that breaks in this Worker itself. One row per distinct error (table `oops`): how many times, first
// and last seen. No IP address, names, links or ids are kept: they're blanked by the app and again here.
// D1 writes are shared by every app on the account, so this can't flood them: the table holds at most OOPS_ROWS
// errors, a known error is written again at most once per OOPS_EVERY per server copy (the times in between are
// added up in memory and written then), and one server copy writes at most OOPS_HOURLY times an hour.
// The daily email of what broke is sent by the dailies Worker. Rows not seen for OOPS_KEEP_DAYS are deleted.
const OOPS_ROWS = 1000;
const OOPS_EVERY = 10 * 60 * 1000;
const OOPS_HOURLY = 30;
const OOPS_KEEP_DAYS = 30;
const OOPS_NOISE = /Failed to fetch|Load failed|NetworkError|network connection|Internet connection|offline|AbortError|aborted|ResizeObserver loop|^Script error\.?$/i;
const oopsState = { hour: 0, writes: 0, keys: new Map() };

function oopsClean(s, n) {
  return String(s == null ? '' : s).slice(0, n * 4)
    .replace(/(?:https?|app|file):\/\/[^\/\s)]*/g, '')
    .replace(/[?#][^\s)'":]*/g, '')
    .replace(/\/([gj])\/[^\/\s):]+/g, '/$1/~')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '~@~')
    .replace(/[\w-]{12,}/g, function (w) { return /\d/.test(w) ? '~' : w; })
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
    .slice(0, n);
}

// Quoted text in a message (or the message at the top of a stack) can be what someone typed: blanked.
const oopsQuotes = s => s.replace(/(["'`])([^"'`\n]{25,}|[^"'`\n]*\s[^"'`\n]*)\1/g, '$1~$1');

// Keep one error: side is 'app' or 'server'. Never throws.
async function oopsKeep(env, side, r) {
  try {
    if (!env.DB) return;
    const message = oopsQuotes(oopsClean(r.message, 300).replace(/\d{5,}/g, '#'));
    if (!message || OOPS_NOISE.test(message)) return;
    const row = {
      side, message,
      stack: oopsQuotes(oopsClean(r.stack, 800).replace(/(^|[^:\d])\d{5,}/g, '$1#')),
      place: oopsClean(r.place, 80),
      platform: { i: 'ios', a: 'android', w: 'web', server: 'server' }[r.platform] || 'web',
      version: String(r.version || '').replace(/[^\w.-]/g, '').slice(0, 20),
    };
    const top = (row.stack.split('\n').find(l => /:\d+/.test(l)) || '').trim();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode([side, row.platform, row.version, row.message, top].join('|')));
    const key = [...new Uint8Array(digest).slice(0, 10)].map(b => b.toString(16).padStart(2, '0')).join('');
    const now = Date.now(), hour = Math.floor(now / 3600000);
    const k = oopsState.keys.get(key) || { at: 0, n: 0 };
    k.n++;
    oopsState.keys.set(key, k);
    if (oopsState.keys.size > 500) { oopsState.keys.clear(); oopsState.keys.set(key, k); }
    if (now - k.at < OOPS_EVERY) return;
    if (oopsState.hour !== hour) { oopsState.hour = hour; oopsState.writes = 0; }
    if (oopsState.writes >= OOPS_HOURLY) return;
    oopsState.writes++;
    const n = k.n;
    k.at = now; k.n = 0;
    await env.DB.prepare(
      'INSERT INTO oops (key, side, platform, version, place, message, stack, count, first_at, last_at) ' +
      'SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9 WHERE EXISTS (SELECT 1 FROM oops WHERE key = ?1) OR (SELECT COUNT(*) FROM oops) < ?10 ' +
      'ON CONFLICT(key) DO UPDATE SET count = count + excluded.count, last_at = excluded.last_at')
      .bind(key, side, row.platform, row.version, row.place, row.message, row.stack, n, now, OOPS_ROWS).run();
  } catch (e) { /* reporting must never break the app */ }
}

// The app's report: always answers 204, whatever it sent.
async function oopsReport(request, env) {
  try {
    const text = await request.text();
    if (text.length <= 8192) {
      const r = JSON.parse(text);
      if (r && typeof r === 'object') await oopsKeep(env, 'app', r);
    }
  } catch (e) { /* not a report */ }
  return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } });
}

// This Worker's own error, from a catch that answers 500 or a nightly job that failed.
function oopsServer(env, ctx, e, place) {
  const p = oopsKeep(env, 'server', { message: (e && (e.name ? e.name + ': ' : '') + e.message) || String(e), stack: e && e.stack, place, platform: 'server' });
  if (ctx && ctx.waitUntil) ctx.waitUntil(p);
  return p;
}

// Nightly: forget errors not seen for a while.
async function oopsTidy(env) {
  try { await env.DB.prepare('DELETE FROM oops WHERE last_at < ?').bind(Date.now() - OOPS_KEEP_DAYS * 86400000).run(); } catch (e) { /* no table yet */ }
}
