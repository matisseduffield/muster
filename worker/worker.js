// Muster's server: a Cloudflare Worker with a D1 database (binding DB).
//
//   GET  /api/g/:id       the whole group: { group, members, marks, plans, eves, plans2 }
//   POST /api/g/:id/ops   apply changes { ops: [...] }, answer with the group
//   POST /api/g/:id/code  the group's join code: { code, until }
//   POST /api/g/:id/delete  delete the group for everyone, at once
//   GET  /api/code/:code  the group a join code leads to: { id }
//   GET  /app          the latest Android app (a redirect to the APK)
//   GET  /, /g/:id, /j/:code, ...   the web app, served from the public muster-releases repo
//   scheduled             the daily Cron Trigger: forget weekends long past
//
// There are no accounts: a group's 22-character random id is its link, and
// anyone holding it can read and change the group. Responses carry the group's
// version as an ETag, so polling an unchanged group costs a 304.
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
//   { t: 'plan', id, w, i, text, by, s? }     call a plan; { t: 'plan', id, deleted: true } scraps it.
//                                             s: its slots as bits when it runs over more than one
//   { t: 'rsvp', p, m, v, s?, late? }         v: in | maybe | out | '' (no answer). s: the slots they can make, as bits.
//                                             late: the time they'll get there, minutes after midnight
// For the week-of-evenings app (worker/CONTRACT.md has the detail):
//   { t: 'eve', m, w, d, v }                  member m, week w (its Monday), evening d 0-6, v one of f n -
//   { t: 'plan', id, by, text, day, mins, place?, note? }   a plan on a date, starting mins after midnight
// The two kinds are kept in step: a weekend night answered one way shows the
// other way too, and a plan made either way carries both its slot and its date.
// Schema in schema.sql.

// A live group always has a name, so a blank one marks a deleted group.
const LIVE = "name <> ''";
const WEB = 'https://raw.githubusercontent.com/matisseduffield/muster-releases/main/web/';
const APK = 'https://raw.githubusercontent.com/matisseduffield/muster-releases/main/Muster.apk';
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

// The Android app, likewise: the fingerprint of the key its builds are signed with.
const ANDROID_LINKS = [{
  relation: ['delegate_permission/common.handle_all_urls'],
  target: {
    namespace: 'android_app',
    package_name: 'com.matisseduffield.muster',
    sha256_cert_fingerprints: ['C9:A9:3E:D3:E7:AC:D0:C2:63:8A:98:F5:32:E6:F7:A6:93:9D:9B:F5:6B:83:60:DD:5F:ED:8D:94:D9:76:3D:02'],
  },
}];

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS, ...PRIVATE, ...headers } });
const fail = (status, error) => json({ error }, status);
const dateKey = ms => new Date(ms).toISOString().slice(0, 10);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    try {
      const api = url.pathname.match(/^\/api\/g\/([^/]+)(\/ops|\/code|\/delete)?$/);
      if (api) {
        const id = api[1];
        if (!ID.test(id)) return fail(404, 'No such group');
        if (request.method === 'GET' && !api[2]) return await getGroup(env, id, request);
        if (request.method === 'POST' && api[2] === '/ops') return await applyOps(env, id, request);
        if (request.method === 'POST' && api[2] === '/code') return await groupCode(env, id);
        if (request.method === 'POST' && api[2] === '/delete') return await deleteGroup(env, id);
        return fail(405, 'Not allowed');
      }
      const code = url.pathname.match(/^\/api\/code\/([^/]+)$/);
      if (code) return request.method === 'GET' ? await findCode(env, code[1], request) : fail(405, 'Not allowed');
      if (url.pathname === '/.well-known/apple-app-site-association') return json(APPLE_LINKS, 200, { 'Cache-Control': 'public, max-age=3600' });
      if (url.pathname === '/.well-known/assetlinks.json') return json(ANDROID_LINKS, 200, { 'Cache-Control': 'public, max-age=3600' });
      if (url.pathname === '/app') return new Response(null, { status: 302, headers: { Location: APK, 'Cache-Control': 'no-store', ...PRIVATE } });
      if (request.method === 'GET') return await serveWeb(url.pathname, url.search);
      return fail(405, 'Not allowed');
    } catch (e) {
      return fail(500, 'Something went wrong');
    }
  },
  async scheduled(event, env) {
    const old = dateKey(Date.now() - KEEP_DAYS * DAY);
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
  },
};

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
  };
}

const sameTag = (a, b) => !!a && a.replace(/^W\//, '') === b;

async function getGroup(env, id, request) {
  const head = await env.DB.prepare(`SELECT version FROM groups WHERE id = ? AND ${LIVE}`).bind(id).first();
  if (!head) return fail(404, 'No such group');
  if (sameTag(request.headers.get('If-None-Match'), `"${head.version}"`)) {
    return new Response(null, { status: 304, headers: { ETag: `"${head.version}"`, ...CORS, ...PRIVATE } });
  }
  const group = await readGroup(env, id, Date.now());
  if (!group) return fail(404, 'No such group');
  return json(group, 200, { ETag: `"${group.group.version}"` });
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

async function findCode(env, raw, request) {
  const db = env.DB, now = Date.now();
  const who = await asker(request);
  const tries = await db.prepare('SELECT n FROM guesses WHERE who = ? AND since > ?').bind(who, now - HOUR).first();
  if (tries && tries.n >= GUESSES) return fail(429, 'Too many tries');
  const code = String(raw).toUpperCase();
  const hit = CODE.test(code) ? await db.prepare('SELECT group_id FROM codes WHERE code = ? AND expires > ?').bind(code, now).first() : null;
  if (hit) return json({ id: hit.group_id });
  // A miss counts; the count starts again an hour after its first.
  await db.batch([db.prepare(
    'INSERT INTO guesses (who, n, since) VALUES (?, 1, ?) ON CONFLICT(who) DO UPDATE SET ' +
    'n = CASE WHEN guesses.since <= ? THEN 1 ELSE guesses.n + 1 END, since = CASE WHEN guesses.since <= ? THEN excluded.since ELSE guesses.since END'
  ).bind(who, now, now - HOUR, now - HOUR)]);
  return fail(404, 'No such code');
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

async function applyOps(env, id, request) {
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
    db.prepare('SELECT id, deleted FROM plans WHERE group_id = ?').bind(id),
  ]);
  if (g.results.length && !g.results[0].name) return fail(404, 'No such group');
  let exists = g.results.length > 0;
  const members = new Map(mem.results.map(m => [m.id, !m.removed]));
  const plans = new Map(pl.results.map(p => [p.id, !p.deleted]));
  const live = map => [...map.values()].filter(Boolean).length;
  const out = [];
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
      plans.set(op.id, true);
    } else if (op.t === 'plan') {
      if (!isId(op.id)) continue;
      if (op.deleted) {
        if (!plans.has(op.id)) continue;
        out.push(db.prepare('UPDATE plans SET deleted = 1, updated_at = ? WHERE id = ? AND group_id = ?').bind(now, op.id, id));
        // Its place and note (which may be someone's address) go at once, not at the clean-up.
        out.push(db.prepare("UPDATE plan_more SET place = '', note = '' WHERE plan_id = ? AND group_id = ?").bind(op.id, id));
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
    }
  }

  if (!exists) return fail(404, 'No such group');
  if (out.length) {
    out.push(db.prepare('UPDATE groups SET version = version + 1, updated_at = ? WHERE id = ?').bind(now, id));
    await db.batch(out);
  }
  const group = await readGroup(env, id, now);
  return json(group, 200, { ETag: `"${group.group.version}"` });
}

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png' };
async function serveWeb(path, search = '') {
  let file = path.replace(/^\/+/, '');
  if (!file || /^[gj]\/[^/]+$/.test(file)) file = 'index.html';
  if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*\.(html|js|json|woff2|svg|png)$/.test(file)) return fail(404, 'Not found');
  const version = /^\?v=\d+$/.test(search) ? search : '';
  const res = await fetch(WEB + file + version, { cf: { cacheTtl: 300, cacheEverything: true } });
  if (!res.ok) return fail(404, 'Not found');
  const type = TYPES[file.split('.').pop()];
  // The page is checked every time, so it and the versions it names arrive together.
  const cache = file.endsWith('.html') ? 'no-cache' : version || file.endsWith('.woff2') ? 'public, max-age=604800' : 'public, max-age=60';
  return new Response(res.body, { headers: { 'Content-Type': type, 'Cache-Control': cache, ...PRIVATE } });
}
