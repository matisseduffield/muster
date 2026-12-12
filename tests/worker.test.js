// The real Worker against a real SQLite database built from schema.sql, in
// memory. Nothing here touches the network or the live database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const L = require('../web/lib.js');

const read = file => fs.readFileSync(path.join(__dirname, '../worker', file), 'utf8');
const load = () => import('data:text/javascript;base64,' + Buffer.from(read('worker.js')).toString('base64')).then(m => m.default);

function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(read('schema.sql'));
  const statement = (sql, args = []) => ({
    bind: (...next) => statement(sql, next),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: () => (/^\s*(SELECT|WITH)/i.test(sql) ? { results: db.prepare(sql).all(...args) } : { results: [], meta: db.prepare(sql).run(...args) }),
  });
  return {
    prepare: sql => statement(sql),
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = stmts.map(s => s.run()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    raw: db,
  };
}

const G = 'g'.repeat(22), G2 = 'h'.repeat(22), ME = 'm'.repeat(22), YOU = 'y'.repeat(22), P = 'p'.repeat(22);
const W = L.weeks(new Date(), 2)[1];

async function setup() {
  const env = { DB: fakeD1() };
  const worker = await load();
  const call = async (method, url, { body, headers } = {}) => {
    const res = await worker.fetch(new Request('https://x.test' + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  };
  const post = (ops, id = G) => call('POST', `/api/g/${id}/ops`, { body: { ops } });
  const get = (id = G, headers) => call('GET', `/api/g/${id}`, { headers });
  const start = () => post([{ t: 'group', name: 'Crew' }, { t: 'member', id: ME, name: 'Me' }, { t: 'member', id: YOU, name: 'You' }]);
  return { env, worker, call, post, get, start };
}

test('a group starts with its name and people', async () => {
  const { start, get } = await setup();
  const made = await start();
  assert.equal(made.status, 200);
  assert.equal(made.body.group.name, 'Crew');
  assert.deepEqual(made.body.members.map(m => m.name), ['Me', 'You']);
  assert.equal((await get()).body.group.version, 1);
});

test('an unknown group is a 404, for reads and for changes', async () => {
  const { get, post } = await setup();
  assert.equal((await get()).status, 404);
  assert.equal((await post([{ t: 'member', id: ME, name: 'Me' }])).status, 404);
  assert.equal((await get('short')).status, 404);
});

test('answers are kept slot by slot', async () => {
  const { start, post } = await setup();
  await start();
  await post([{ t: 'mark', m: ME, w: W, i: 0, v: 'f' }, { t: 'mark', m: ME, w: W, i: 4, v: 'b' }]);
  const r = await post([{ t: 'mark', m: ME, w: W, i: 2, v: 'm' }, { t: 'mark', m: YOU, w: W, i: 2, v: 'f' }]);
  assert.equal(r.body.marks[ME][W], 'f-m-b');
  assert.equal(r.body.marks[YOU][W], '--f--');
  const cleared = await post([{ t: 'mark', m: ME, w: W, i: 0, v: '-' }]);
  assert.equal(cleared.body.marks[ME][W], '--m-b');
});

test('bad changes are skipped without failing the rest', async () => {
  const { start, post } = await setup();
  await start();
  const thursday = L.addDays(W, -1);
  const r = await post([
    { t: 'mark', m: ME, w: thursday, i: 0, v: 'f' },
    { t: 'mark', m: ME, w: W, i: 5, v: 'f' },
    { t: 'mark', m: ME, w: W, i: 1, v: 'x' },
    { t: 'mark', m: 'z'.repeat(22), w: W, i: 1, v: 'f' },
    { t: 'mark', m: ME, w: '2020-01-03', i: 1, v: 'f' },
    null, 'nope', { t: 'who' },
    { t: 'mark', m: ME, w: W, i: 3, v: 'f' },
  ]);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.marks, { [ME]: { [W]: '---f-' } });
});

test('an unchanged group polls as 304', async () => {
  const { start, get, post } = await setup();
  await start();
  const first = await get();
  const tag = first.headers.get('ETag');
  assert.equal((await get(G, { 'If-None-Match': tag })).status, 304);
  await post([{ t: 'mark', m: ME, w: W, i: 0, v: 'f' }]);
  assert.equal((await get(G, { 'If-None-Match': tag })).status, 200);
});

test('renaming, a usual, and leaving', async () => {
  const { start, post, env } = await setup();
  await start();
  await post([{ t: 'mark', m: YOU, w: W, i: 0, v: 'f' }]);
  const r = await post([{ t: 'group', name: '  The   Crew ' }, { t: 'member', id: ME, name: 'Mat', usual: 'f-f--' }, { t: 'member', id: YOU, removed: true }]);
  assert.equal(r.body.group.name, 'The Crew');
  assert.deepEqual(r.body.members, [{ id: ME, name: 'Mat', usual: 'f-f--' }]);
  assert.deepEqual(r.body.marks, {});
  // Someone who left can't answer, and nothing of them is kept.
  assert.deepEqual((await post([{ t: 'mark', m: YOU, w: W, i: 1, v: 'f' }])).body.marks, {});
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM members WHERE id = ?').get(YOU).n, 0);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM marks WHERE member_id = ?').get(YOU).n, 0);
  // Asking to be put back does nothing; joining again starts fresh.
  assert.equal((await post([{ t: 'member', id: YOU, removed: false }])).body.members.length, 1);
  const back = await post([{ t: 'member', id: YOU, name: 'You' }]);
  assert.deepEqual(back.body.marks, {});
  assert.equal(back.body.members.length, 2);
});

test('leaving takes replies along and leaves the plan unnamed', async () => {
  const { start, post, env } = await setup();
  await start();
  await post([{ t: 'plan', id: P, w: W, i: 1, text: 'Beach', by: YOU }, { t: 'rsvp', p: P, m: YOU, v: 'in' }, { t: 'rsvp', p: P, m: ME, v: 'in' }]);
  const r = await post([{ t: 'member', id: YOU, removed: true }]);
  assert.deepEqual(r.body.plans[0].rsvp, { [ME]: 'in' });
  assert.equal(r.body.plans[0].by, YOU);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM rsvps').get().n, 1);
});

test('deleting a group erases it for everyone and it cannot come back', async () => {
  const { start, post, get, call, env } = await setup();
  await start();
  await post([{ t: 'mark', m: ME, w: W, i: 0, v: 'f' }, { t: 'plan', id: P, w: W, i: 1, text: 'Beach', by: ME }, { t: 'rsvp', p: P, m: ME, v: 'in' }]);
  const code = (await call('POST', `/api/g/${G}/code`)).body.code;
  assert.deepEqual((await call('POST', `/api/g/${G}/delete`)).body, { deleted: true });
  for (const t of ['members', 'marks', 'plans', 'rsvps', 'codes']) assert.equal(env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, t);
  assert.equal(env.DB.raw.prepare('SELECT name FROM groups WHERE id = ?').get(G).name, '');
  assert.equal((await get()).status, 404);
  assert.equal((await call('GET', `/api/code/${code}`)).status, 404);
  assert.equal((await call('POST', `/api/g/${G}/code`)).status, 404);
  assert.equal((await call('POST', `/api/g/${G}/delete`)).status, 404);
  // A phone's queued changes, even ones that start a group, don't revive it.
  assert.equal((await post([{ t: 'group', name: 'Crew' }, { t: 'member', id: ME, name: 'Me' }])).status, 404);
  assert.equal((await get()).status, 404);
  // Another group is untouched.
  await post([{ t: 'group', name: 'Other' }], G2);
  assert.equal((await get(G2)).status, 200);
});

test('the word filter stars out listed words and leaves the rest', async () => {
  const { start, post } = await setup();
  await start();
  const r = await post([
    { t: 'group', name: 'The filtertestword crew' },
    { t: 'member', id: ME, name: 'F1lt3rtestw0rds!' },
    { t: 'plan', id: P, w: W, i: 1, text: 'Pub, then FILTERTESTWORDDD. Scunthorpe after', by: ME },
  ]);
  assert.equal(r.body.group.name, 'The *** crew');
  assert.equal(r.body.members[0].name, '***');
  assert.equal(r.body.plans[0].text, 'Pub, then *** Scunthorpe after');
});

test('the nightly tidy erases people removed before leaving erased them', async () => {
  const { start, post, get, worker, env } = await setup();
  await start();
  await post([{ t: 'mark', m: YOU, w: W, i: 0, v: 'f' }]);
  env.DB.raw.prepare('UPDATE members SET removed = 1 WHERE id = ?').run(YOU);
  assert.equal((await post([{ t: 'member', id: YOU, name: 'Back' }])).body.members.length, 1);
  await worker.scheduled({}, env);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM members').get().n, 1);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM marks').get().n, 0);
  assert.equal((await get()).body.members.length, 1);
});

test('plans: called, answered, scrapped', async () => {
  const { start, post } = await setup();
  await start();
  let r = await post([{ t: 'plan', id: P, w: W, i: 2, text: 'Pub at 7', by: ME }, { t: 'rsvp', p: P, m: ME, v: 'in' }, { t: 'rsvp', p: P, m: YOU, v: 'out' }]);
  assert.equal(r.body.plans.length, 1);
  assert.deepEqual({ ...r.body.plans[0], at: 0 }, { id: P, w: W, i: 2, text: 'Pub at 7', by: ME, at: 0, rsvp: { [ME]: 'in', [YOU]: 'out' } });
  r = await post([{ t: 'rsvp', p: P, m: YOU, v: '' }, { t: 'rsvp', p: P, m: ME, v: 'sure' }]);
  assert.deepEqual(r.body.plans[0].rsvp, { [ME]: 'in' });
  r = await post([{ t: 'rsvp', p: P, m: YOU, v: 'maybe' }]);
  assert.deepEqual(r.body.plans[0].rsvp, { [ME]: 'in', [YOU]: 'maybe' });
  r = await post([{ t: 'plan', id: P, deleted: true }, { t: 'rsvp', p: P, m: YOU, v: 'in' }]);
  assert.deepEqual(r.body.plans, []);
});

test("one group can't write into another", async () => {
  const { start, post, get } = await setup();
  await start();
  await post([{ t: 'mark', m: ME, w: W, i: 0, v: 'f' }, { t: 'plan', id: P, w: W, i: 0, text: 'Ours', by: ME }]);
  await post([{ t: 'group', name: 'Other' }, { t: 'member', id: ME, name: 'Thief' }, { t: 'mark', m: ME, w: W, i: 0, v: 'b' }, { t: 'plan', id: P, w: W, i: 1, text: 'Theirs', by: ME }], G2);
  const ours = (await get()).body;
  assert.equal(ours.members[0].name, 'Me');
  assert.equal(ours.marks[ME][W], 'f----');
  assert.equal(ours.plans[0].text, 'Ours');
  const theirs = (await get(G2)).body;
  assert.deepEqual(theirs.members, []);
  assert.deepEqual(theirs.plans, []);
});

test('the daily clean-up forgets weekends long past', async () => {
  const { start, post, get, worker, env } = await setup();
  await start();
  await post([{ t: 'mark', m: ME, w: W, i: 0, v: 'f' }]);
  env.DB.raw.prepare("INSERT INTO marks VALUES (?, '2020-01-03', ?, 'fffff', 0)").run(ME, G);
  env.DB.raw.prepare("INSERT INTO plans VALUES (?, ?, '2020-01-03', 0, 'Old', ?, 0, 0, 0, 0)").run(P, G, ME);
  env.DB.raw.prepare("INSERT INTO rsvps VALUES (?, ?, ?, 'in', 0, 0)").run(P, ME, G);
  await worker.scheduled({}, env);
  const n = t => env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.deepEqual([n('marks'), n('plans'), n('rsvps')], [1, 0, 0]);
  assert.equal((await get()).body.marks[ME][W], 'f----');
});

// ---- join codes ----

test('a group gets a four-letter code that leads back to it, and keeps it', async () => {
  const { start, call } = await setup();
  await start();
  const made = await call('POST', `/api/g/${G}/code`);
  assert.equal(made.status, 200);
  assert.match(made.body.code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
  assert.ok(made.body.until > Date.now() + 6 * 24 * 60 * 60 * 1000);
  assert.equal((await call('POST', `/api/g/${G}/code`)).body.code, made.body.code);
  assert.deepEqual((await call('GET', `/api/code/${made.body.code}`)).body, { id: G });
  assert.deepEqual((await call('GET', `/api/code/${made.body.code.toLowerCase()}`)).body, { id: G });
});

test('no code for a group that does not exist', async () => {
  const { call } = await setup();
  assert.equal((await call('POST', `/api/g/${G}/code`)).status, 404);
});

test('a code that has run out leads nowhere, and the group gets a new one', async () => {
  const { start, call, env } = await setup();
  await start();
  const { code } = (await call('POST', `/api/g/${G}/code`)).body;
  env.DB.raw.prepare('UPDATE codes SET expires = ?').run(Date.now() - 1);
  assert.equal((await call('GET', `/api/code/${code}`)).status, 404);
  assert.equal((await call('POST', `/api/g/${G}/code`)).status, 200);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM codes WHERE expires > ?').get(Date.now()).n, 1);
});

test('wrong guesses are cut off, and start again after an hour', async () => {
  const { start, call, env } = await setup();
  await start();
  const { code } = (await call('POST', `/api/g/${G}/code`)).body;
  const wrong = code === 'BBBB' ? 'CCCC' : 'BBBB';
  for (let k = 0; k < 10; k++) assert.equal((await call('GET', `/api/code/${wrong}`)).status, 404);
  assert.equal((await call('GET', `/api/code/${wrong}`)).status, 429);
  assert.equal((await call('GET', `/api/code/${code}`)).status, 429);
  // Someone else is not held up.
  assert.equal((await call('GET', `/api/code/${code}`, { headers: { 'CF-Connecting-IP': '203.0.113.9' } })).status, 200);
  env.DB.raw.prepare('UPDATE guesses SET since = ?').run(Date.now() - 61 * 60 * 1000);
  assert.equal((await call('GET', `/api/code/${code}`)).status, 200);
  assert.equal((await call('GET', `/api/code/${wrong}`)).status, 404);
  assert.equal(env.DB.raw.prepare('SELECT n FROM guesses').get().n, 1);
});

// ---- link previews ----
// The page comes from the releases repo; here it is the file in web/, so the real tags are the ones checked.
async function withPage(run) {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(fs.readFileSync(path.join(__dirname, '../web/index.html'), 'utf8'));
  try { return await run(); } finally { globalThis.fetch = real; }
}
const ogTitle = html => (html.match(/<meta property="og:title" content="([^"]*)">/) || [])[1];

test("a group's link and a code's link are previewed with the group's name", async () => {
  const { worker, env, call, post } = await setup();
  await post([{ t: 'group', name: 'Tom & "the" <crew>' }, { t: 'member', id: ME, name: 'Me' }]);
  const { code } = (await call('POST', `/api/g/${G}/code`)).body;
  await withPage(async () => {
    const page = async at => (await worker.fetch(new Request('https://x.test' + at), env)).text();
    assert.equal(ogTitle(await page('/')), 'Muster');
    assert.equal(ogTitle(await page(`/j/${code}`)), 'Join Tom &amp; &quot;the&quot; &lt;crew&gt; on Muster');
    assert.equal(ogTitle(await page(`/g/${G}`)), 'Tom &amp; &quot;the&quot; &lt;crew&gt;: when are you free?');
    assert.equal(ogTitle(await page(`/g/${G2}`)), 'Muster', 'no such group');
    // A stroke on the end is the same link, not a page that isn't there.
    assert.equal(ogTitle(await page(`/g/${G}/`)), 'Tom &amp; &quot;the&quot; &lt;crew&gt;: when are you free?');
    assert.equal(ogTitle(await page(`/j/${code}/`)), 'Join Tom &amp; &quot;the&quot; &lt;crew&gt; on Muster');
    assert.equal((await worker.fetch(new Request(`https://x.test/g/${G}/more`), env)).status, 404);
    assert.match(await page(`/j/${code}`), /og:image" content="https:\/\/muster\.teloone\.au\/icons\/share\.png"/);
  });
});

test("a wrong code's page counts as a wrong guess, and a caller cut off learns nothing from a page", async () => {
  const { worker, env, call, start } = await setup();
  await start();
  const { code } = (await call('POST', `/api/g/${G}/code`)).body;
  const wrong = code === 'BBBB' ? 'CCCC' : 'BBBB';
  await withPage(async () => {
    const page = async at => (await worker.fetch(new Request('https://x.test' + at), env)).text();
    for (let k = 0; k < 10; k++) assert.equal(ogTitle(await page(`/j/${wrong}`)), 'Muster');
    assert.equal(ogTitle(await page(`/j/${code}`)), 'Muster');
  });
  assert.equal((await call('GET', `/api/code/${code}`)).status, 429);
});

test('rubbish in place of a code is a miss, not an error', async () => {
  const { call } = await setup();
  for (const bad of ['AEIO', 'BCD', 'BCDFG', '%27--', 'B1CD']) assert.equal((await call('GET', `/api/code/${bad}`)).status, 404);
});

test('the daily clean-up drops codes and guesses that have run out', async () => {
  const { start, call, env, worker } = await setup();
  await start();
  await call('POST', `/api/g/${G}/code`);
  await call('GET', '/api/code/BBBB');
  env.DB.raw.prepare('UPDATE codes SET expires = 1').run();
  env.DB.raw.prepare('UPDATE guesses SET since = 1').run();
  await worker.scheduled({}, env);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM codes').get().n, 0);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM guesses').get().n, 0);
});

test('an event over several slots, and who can make which part', async () => {
  const { start, post } = await setup();
  await start();
  // Sat day and Sat night: its slot is the first of them, whatever the app sent.
  let r = await post([{ t: 'plan', id: P, w: W, i: 4, s: 6, text: 'Beach then pub', by: ME }, { t: 'rsvp', p: P, m: ME, v: 'in' }, { t: 'rsvp', p: P, m: YOU, v: 'in', s: 4 }]);
  assert.deepEqual({ ...r.body.plans[0], at: 0 }, { id: P, w: W, i: 1, text: 'Beach then pub', by: ME, at: 0, rsvp: { [ME]: 'in', [YOU]: 'in' }, s: 6, part: { [YOU]: 4 } });
  // All of it, a slot it doesn't have, or rubbish: no part.
  for (const s of [6, 0, 16, 99, 'x']) {
    r = await post([{ t: 'rsvp', p: P, m: YOU, v: 'maybe', s }]);
    assert.equal(r.body.plans[0].part, undefined);
  }
  // Back to one slot.
  r = await post([{ t: 'plan', id: P, w: W, i: 2, s: 4, text: 'Pub', by: ME }]);
  assert.equal(r.body.plans[0].s, undefined);
  assert.equal(r.body.plans[0].i, 2);
  // A bad set of slots falls back to the one slot.
  r = await post([{ t: 'plan', id: P, w: W, i: 3, s: 64, text: 'Pub', by: ME }]);
  assert.equal(r.body.plans[0].s, undefined);
  assert.equal(r.body.plans[0].i, 3);
});

// ---- the week-of-evenings app (worker/CONTRACT.md) ----

const M = L.addDays(W, -4), TUE = L.addDays(W, -3), SAT = L.addDays(W, 1), SUN = L.addDays(W, 2);
const count = (env, t) => env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;

test('evenings are kept one by one, and bad ones are skipped', async () => {
  const { start, post } = await setup();
  await start();
  const r = await post([
    { t: 'eve', m: ME, w: M, d: 0, v: 'f' },
    { t: 'eve', m: ME, w: M, d: 2, v: 'n' },
    { t: 'eve', m: ME, w: TUE, d: 1, v: 'f' },
    { t: 'eve', m: ME, w: L.addDays(M, -35), d: 1, v: 'f' },
    { t: 'eve', m: ME, w: '2026-02-30', d: 1, v: 'f' },
    { t: 'eve', m: ME, w: M, d: 7, v: 'f' },
    { t: 'eve', m: ME, w: M, d: 1.5, v: 'f' },
    { t: 'eve', m: ME, w: M, d: '1', v: 'f' },
    { t: 'eve', m: ME, w: M, d: 1, v: 'b' },
    { t: 'eve', m: 'z'.repeat(22), w: M, d: 1, v: 'f' },
  ]);
  assert.deepEqual(r.body.eves, { [ME]: { [M]: 'f-n----' } });
  // Monday to Thursday touch nothing an older app reads.
  assert.deepEqual(r.body.marks, {});
  const cleared = await post([{ t: 'eve', m: ME, w: M, d: 0, v: '-' }]);
  assert.equal(cleared.body.eves[ME][M], '--n----');
});

test('weekend evenings and weekend nights follow each other', async () => {
  const { start, post } = await setup();
  await start();
  // Nights from an older app: free stays free, maybe and busy are not free. Days touch no evening.
  let r = await post([{ t: 'mark', m: ME, w: W, i: 0, v: 'f' }, { t: 'mark', m: ME, w: W, i: 2, v: 'm' }, { t: 'mark', m: ME, w: W, i: 4, v: 'b' }, { t: 'mark', m: ME, w: W, i: 1, v: 'f' }]);
  assert.equal(r.body.eves[ME][M], '----fnn');
  r = await post([{ t: 'mark', m: YOU, w: W, i: 3, v: 'f' }]);
  assert.equal(r.body.eves[YOU][M], '-------');
  // Evenings from the new app: not free is busy to an older app.
  r = await post([{ t: 'eve', m: ME, w: M, d: 5, v: 'f' }, { t: 'eve', m: ME, w: M, d: 6, v: 'n' }, { t: 'eve', m: ME, w: M, d: 4, v: '-' }, { t: 'eve', m: ME, w: M, d: 3, v: 'f' }]);
  assert.equal(r.body.marks[ME][W], '-ff-b');
  assert.equal(r.body.eves[ME][M], '---f-fn');
  r = await post([{ t: 'eve', m: YOU, w: M, d: 4, v: 'n' }]);
  assert.equal(r.body.marks[YOU][W], 'b--f-');
  r = await post([{ t: 'mark', m: ME, w: W, i: 2, v: '-' }]);
  assert.equal(r.body.eves[ME][M], '---f--n');
});

test('weekends answered before evenings existed show as evenings', async () => {
  const { start, post, get, env } = await setup();
  await start();
  env.DB.raw.prepare("INSERT INTO marks VALUES (?, ?, ?, 'f-m-b', 0)").run(ME, W, G);
  env.DB.raw.prepare("INSERT INTO marks VALUES (?, ?, ?, '-f---', 0)").run(YOU, W, G);
  assert.deepEqual((await get()).body.eves, { [ME]: { [M]: '----fnn' }, [YOU]: { [M]: '-------' } });
  assert.equal(count(env, 'eves'), 0);
  // The first evening answered keeps the weekend's.
  const r = await post([{ t: 'eve', m: ME, w: M, d: 0, v: 'f' }]);
  assert.equal(r.body.eves[ME][M], 'f---fnn');
  assert.equal(r.body.marks[ME][W], 'f-m-b');
});

test('a plan from an older app gets a date and a time', async () => {
  const { start, post } = await setup();
  await start();
  const Q = 'q'.repeat(22), R = 'r'.repeat(22);
  const r = await post([
    { t: 'plan', id: P, w: W, i: 2, text: 'Pub', by: ME },
    { t: 'plan', id: Q, w: W, i: 1, text: 'Beach', by: ME },
    { t: 'plan', id: R, w: W, i: 0, s: 24, text: 'Sunday', by: ME },
  ]);
  const when = Object.fromEntries(r.body.plans2.map(p => [p.id, [p.day, p.mins]]));
  assert.deepEqual(when, { [P]: [SAT, 1140], [Q]: [SAT, 720], [R]: [SUN, 720] });
  assert.deepEqual({ ...r.body.plans2[0], at: 0 }, { id: P, day: SAT, mins: 1140, text: 'Pub', place: '', note: '', by: ME, at: 0, rsvp: {}, late: {} });
});

test('a plan made before dates were kept reads its date from its slot', async () => {
  const { start, get, env } = await setup();
  await start();
  env.DB.raw.prepare('INSERT INTO plans VALUES (?, ?, ?, 4, ?, ?, 0, 0, 0, 0)').run(P, G, W, 'Old', ME);
  const p = (await get()).body.plans2[0];
  assert.deepEqual([p.day, p.mins, p.place, p.note], [SUN, 1140, '', '']);
});

test('a plan on a date: weekend ones show to older apps, weekday ones do not', async () => {
  const { start, post, env } = await setup();
  await start();
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'].map(c => c.repeat(22));
  const r = await post([
    { t: 'plan', id: ids[0], day: W, mins: 600, text: 'Fri', by: ME },
    { t: 'plan', id: ids[1], day: SAT, mins: 1019, text: 'Sat day', by: ME },
    { t: 'plan', id: ids[2], day: SAT, mins: 1020, text: 'Sat night', by: ME },
    { t: 'plan', id: ids[3], day: SUN, mins: 900, text: 'Sun day', by: ME },
    { t: 'plan', id: ids[4], day: SUN, mins: 1200, text: 'Sun night', by: ME, place: 'The Royal', note: 'Bring cash' },
    { t: 'plan', id: ids[5], day: TUE, mins: 1110, text: 'Trivia', by: YOU, place: 'Pub' },
  ]);
  assert.deepEqual(r.body.plans.map(p => [p.text, p.w, p.i]), [['Fri', W, 0], ['Sat day', W, 1], ['Sat night', W, 2], ['Sun day', W, 3], ['Sun night', W, 4]]);
  assert.deepEqual({ ...r.body.plans[4], at: 0 }, { id: ids[4], w: W, i: 4, text: 'Sun night', by: ME, at: 0, rsvp: {} });
  assert.equal(r.body.plans2.length, 6);
  assert.deepEqual({ ...r.body.plans2[5], at: 0 }, { id: ids[5], day: TUE, mins: 1110, text: 'Trivia', place: 'Pub', note: '', by: YOU, at: 0, rsvp: {}, late: {} });
  assert.deepEqual([r.body.plans2[4].place, r.body.plans2[4].note], ['The Royal', 'Bring cash']);
  // Filed under its week's Friday, so the clean-up finds it.
  assert.deepEqual({ ...env.DB.raw.prepare('SELECT week, slot FROM plans WHERE id = ?').get(ids[5]) }, { week: W, slot: 9 });
});

test('a plan on a date is checked and cleaned', async () => {
  const { env, start, post } = await setup();
  await start();
  const ok = { t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME };
  for (const bad of [{ day: '2026-02-30' }, { day: '2020-01-07' }, { day: 'soon' }, { mins: 1440 }, { mins: -1 }, { mins: '600' }, { mins: 60.5 }, { text: '' }, { by: 'z'.repeat(22) }]) {
    assert.deepEqual((await post([{ ...ok, ...bad }])).body.plans2, [], JSON.stringify(bad));
  }
  const r = await post([{ ...ok, place: 'x'.repeat(100), note: '  Bring\n' + 'y'.repeat(200) }]);
  const p = r.body.plans2[0];
  assert.equal(p.place, 'x'.repeat(80));
  assert.equal(p.note, ('Bring ' + 'y'.repeat(200)).slice(0, 140));
  const filtered = await post([{ ...ok, place: 'The filtertestword arms', note: 'filtertestword' }]);
  assert.deepEqual([filtered.body.plans2[0].place, filtered.body.plans2[0].note], ['The *** arms', '***']);
  assert.deepEqual((await post([{ t: 'plan', id: P, day: TUE, deleted: true }])).body.plans2, []);
  // A scrapped plan's place and note are wiped at once, not left for the clean-up.
  assert.deepEqual({ ...env.DB.raw.prepare('SELECT place, note FROM plan_more WHERE plan_id = ?').get(P) }, { place: '', note: '' });
  // And an edit that arrives after it was scrapped (from a phone that was offline) can't bring it back, from either app.
  assert.deepEqual((await post([{ ...ok, place: '1 Home Street' }])).body.plans2, []);
  assert.deepEqual((await post([{ t: 'plan', id: P, w: W, i: 0, text: 'Pub', by: ME }])).body.plans2, []);
  assert.deepEqual({ ...env.DB.raw.prepare('SELECT place, note FROM plan_more WHERE plan_id = ?').get(P) }, { place: '', note: '' });
});

test('a plan edited one way after being made the other stays in step', async () => {
  const { start, post } = await setup();
  await start();
  let r = await post([{ t: 'plan', id: P, day: SAT, mins: 1110, text: 'Pub', by: ME, place: 'The Royal', note: 'Upstairs' }]);
  // An older app changes the words: date, time, place and note stay.
  r = await post([{ t: 'plan', id: P, w: W, i: 2, text: 'Pub quiz', by: ME }]);
  assert.deepEqual([r.body.plans[0].i, r.body.plans2[0].day, r.body.plans2[0].mins, r.body.plans2[0].place, r.body.plans2[0].note, r.body.plans2[0].text], [2, SAT, 1110, 'The Royal', 'Upstairs', 'Pub quiz']);
  // An older app moves it to Sunday daytime, over two slots: a new date and time from its first slot.
  r = await post([{ t: 'plan', id: P, w: W, i: 3, s: 24, text: 'Pub quiz', by: ME }]);
  assert.deepEqual([r.body.plans[0].i, r.body.plans[0].s, r.body.plans2[0].day, r.body.plans2[0].mins, r.body.plans2[0].place], [3, 24, SUN, 720, 'The Royal']);
  // The new app moves it to a Tuesday: older apps no longer see it.
  r = await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub quiz', by: ME }]);
  assert.deepEqual(r.body.plans, []);
  assert.deepEqual([r.body.plans2[0].day, r.body.plans2[0].place], [TUE, '']);
  // And back to a Friday: one slot again.
  r = await post([{ t: 'plan', id: P, day: W, mins: 1140, text: 'Pub quiz', by: ME }]);
  assert.deepEqual({ ...r.body.plans[0], at: 0 }, { id: P, w: W, i: 0, text: 'Pub quiz', by: ME, at: 0, rsvp: {} });
});

test('running late is kept for those going', async () => {
  const { start, post, env } = await setup();
  await start();
  await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME }]);
  let r = await post([{ t: 'rsvp', p: P, m: ME, v: 'in', late: 1170 }, { t: 'rsvp', p: P, m: YOU, v: 'maybe', late: 1200 }]);
  assert.deepEqual(r.body.plans2[0].rsvp, { [ME]: 'in', [YOU]: 'maybe' });
  assert.deepEqual(r.body.plans2[0].late, { [ME]: 1170 });
  for (const late of [0, 1440, -5, 'x', 1170.5]) {
    r = await post([{ t: 'rsvp', p: P, m: YOU, v: 'in', late }]);
    assert.deepEqual(r.body.plans2[0].late, { [ME]: 1170 }, String(late));
  }
  r = await post([{ t: 'rsvp', p: P, m: YOU, v: 'in', late: 1200 }]);
  assert.deepEqual(r.body.plans2[0].late, { [ME]: 1170, [YOU]: 1200 });
  // An answer without a time is on time; no answer takes it away.
  r = await post([{ t: 'rsvp', p: P, m: ME, v: 'in' }, { t: 'rsvp', p: P, m: YOU, v: '' }]);
  assert.deepEqual(r.body.plans2[0].late, {});
  assert.equal(count(env, 'rsvp_late'), 0);
});

test('leaving and deleting a group take evenings, dates and late times with them', async () => {
  const { start, post, call, env } = await setup();
  await start();
  await post([
    { t: 'eve', m: YOU, w: M, d: 1, v: 'f' }, { t: 'eve', m: ME, w: M, d: 1, v: 'f' },
    { t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME },
    { t: 'rsvp', p: P, m: YOU, v: 'in', late: 1200 }, { t: 'rsvp', p: P, m: ME, v: 'in', late: 1170 },
  ]);
  const r = await post([{ t: 'member', id: YOU, removed: true }]);
  assert.deepEqual(r.body.eves, { [ME]: { [M]: '-f-----' } });
  assert.deepEqual(r.body.plans2[0].late, { [ME]: 1170 });
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM eves WHERE member_id = ?').get(YOU).n, 0);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM rsvp_late WHERE member_id = ?').get(YOU).n, 0);
  await call('POST', `/api/g/${G}/delete`);
  for (const t of ['eves', 'plan_more', 'rsvp_late']) assert.equal(count(env, t), 0, t);
});

test('the nightly clean-up forgets old evenings, dates and late times', async () => {
  const { start, post, get, worker, env } = await setup();
  await start();
  await post([{ t: 'eve', m: ME, w: M, d: 1, v: 'f' }, { t: 'eve', m: YOU, w: M, d: 1, v: 'f' }, { t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME }, { t: 'rsvp', p: P, m: YOU, v: 'in', late: 1200 }]);
  const Q = 'q'.repeat(22);
  env.DB.raw.prepare("INSERT INTO eves VALUES (?, '2019-12-30', ?, 'fffffff', 0)").run(ME, G);
  env.DB.raw.prepare("INSERT INTO plans VALUES (?, ?, '2020-01-03', 9, 'Old', ?, 0, 0, 0, 0)").run(Q, G, ME);
  env.DB.raw.prepare("INSERT INTO plan_more VALUES (?, ?, '2019-12-31', 1140, '', '')").run(Q, G);
  env.DB.raw.prepare("INSERT INTO rsvps VALUES (?, ?, ?, 'in', 0, 0)").run(Q, ME, G);
  env.DB.raw.prepare('INSERT INTO rsvp_late VALUES (?, ?, ?, 1200)').run(Q, ME, G);
  env.DB.raw.prepare('UPDATE members SET removed = 1 WHERE id = ?').run(YOU);
  await worker.scheduled({}, env);
  assert.deepEqual([count(env, 'eves'), count(env, 'plans'), count(env, 'plan_more'), count(env, 'rsvp_late')], [1, 1, 1, 0]);
  const g = (await get()).body;
  assert.deepEqual(g.eves, { [ME]: { [M]: '-f-----' } });
  assert.equal(g.plans2[0].mins, 1140);
});

test('evenings and dated plans change the version, and keep to their group', async () => {
  const { start, post, get } = await setup();
  await start();
  const tag = (await get()).headers.get('ETag');
  await post([{ t: 'eve', m: ME, w: M, d: 1, v: 'f' }, { t: 'plan', id: P, day: TUE, mins: 1140, text: 'Ours', by: ME, place: 'Here' }]);
  const now = await get(G, { 'If-None-Match': tag });
  assert.equal(now.status, 200);
  assert.equal((await get(G, { 'If-None-Match': now.headers.get('ETag') })).status, 304);
  await post([{ t: 'group', name: 'Other' }, { t: 'member', id: ME, name: 'Thief' }, { t: 'eve', m: ME, w: M, d: 1, v: 'n' }, { t: 'plan', id: P, day: SAT, mins: 600, text: 'Theirs', by: ME, place: 'There' }, { t: 'mark', m: ME, w: W, i: 0, v: 'b' }], G2);
  const ours = (await get()).body;
  assert.deepEqual(ours.eves, { [ME]: { [M]: '-f-----' } });
  assert.deepEqual([ours.plans2[0].text, ours.plans2[0].day, ours.plans2[0].place], ['Ours', TUE, 'Here']);
  assert.deepEqual((await get(G2)).body.plans2, []);
});

test("a fault in the database comes back as the app's own error, not the platform's", async () => {
  const worker = await load();
  const down = { prepare() { throw new Error('down'); }, async batch() { throw new Error('down'); } };
  const ask = (method, url, body) => worker.fetch(new Request('https://x.test' + url, { method, body: body && JSON.stringify(body) }), { DB: down });
  for (const [method, url, body] of [['GET', `/api/g/${G}`], ['POST', `/api/g/${G}/ops`, { ops: [{ t: 'group', name: 'Crew' }] }], ['POST', `/api/g/${G}/code`], ['POST', `/api/g/${G}/delete`], ['GET', '/api/code/BCDF']]) {
    const res = await ask(method, url, body);
    assert.equal(res.status, 500, url);
    assert.deepEqual(await res.json(), { error: 'Something went wrong' }, url);
  }
});

test('the database as it was before migrate-3.sql: a plain error and nothing written; after it, all works', async () => {
  const { start, post, get, env } = await setup();
  await start();
  env.DB.raw.prepare("INSERT INTO marks VALUES (?, ?, ?, 'f-m-b', 0)").run(ME, W, G);
  // The old schema is today's without the three tables migrate-3.sql adds.
  env.DB.raw.exec('DROP TABLE eves; DROP TABLE plan_more; DROP TABLE rsvp_late;');
  const version = () => env.DB.raw.prepare('SELECT version FROM groups').get().version;
  const was = version();
  for (const r of [await get(), await post([{ t: 'mark', m: YOU, w: W, i: 0, v: 'f' }, { t: 'plan', id: P, w: W, i: 2, text: 'Pub', by: ME }])]) {
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { error: 'Something went wrong' });
  }
  assert.equal(count(env, 'marks'), 1);
  assert.equal(count(env, 'plans'), 0);
  assert.equal(version(), was);
  env.DB.raw.exec(read('migrate-3.sql'));
  const r = await post([{ t: 'mark', m: YOU, w: W, i: 0, v: 'f' }, { t: 'plan', id: P, w: W, i: 2, text: 'Pub', by: ME }]);
  assert.equal(r.status, 200);
  assert.equal(r.body.eves[ME][M], '----fnn');
  assert.equal(r.body.eves[YOU][M], '----f--');
  assert.deepEqual([r.body.plans2[0].day, r.body.plans2[0].mins], [SAT, 1140]);
  assert.equal((await get()).status, 200);
});

test('a usual set in an older app shows as evenings for weeks not answered', async () => {
  const { start, post, get } = await setup();
  await start();
  // Fri night free, Sat night maybe, Sun night busy; the daytimes touch no evening.
  let r = await post([{ t: 'member', id: ME, usual: 'fbmfb' }]);
  const now = L.weeks(new Date(), 1)[0], here = L.addDays(now, -4);
  for (let k = 0; k <= 7; k++) assert.equal(r.body.eves[ME][L.addDays(here, 7 * k)], '----fnn', `week ${k}`);
  assert.equal(r.body.eves[YOU], undefined);
  // A weekend answered in an older app wins, night by night; the usual fills the nights it left.
  r = await post([{ t: 'mark', m: ME, w: W, i: 2, v: 'f' }]);
  assert.equal(r.body.eves[ME][M], '----ffn');
  // An evening answered in the new app starts from what was shown, and wins from then on.
  const later = L.addDays(M, 7);
  r = await post([{ t: 'eve', m: ME, w: later, d: 0, v: 'f' }]);
  assert.equal(r.body.eves[ME][later], 'f---fnn');
  r = await post([{ t: 'eve', m: ME, w: later, d: 6, v: '-' }, { t: 'member', id: ME, usual: '-----' }]);
  assert.equal(r.body.eves[ME][later], 'f---fn-');
  // With the usual cleared, a week answered neither way is blank again.
  assert.equal((await get()).body.eves[ME][L.addDays(M, 14)], undefined);
});

test('a plan over several slots keeps them when the new app edits it on the same day', async () => {
  const { start, post } = await setup();
  await start();
  // Sat day and Sat night, from an older app; You can make the night only.
  await post([{ t: 'plan', id: P, w: W, i: 1, s: 6, text: 'Beach then pub', by: ME }, { t: 'rsvp', p: P, m: YOU, v: 'in', s: 4 }]);
  let r = await post([{ t: 'plan', id: P, day: SAT, mins: 720, text: 'Beach then pub', by: ME, place: 'Bondi', note: '' }]);
  assert.deepEqual([r.body.plans[0].i, r.body.plans[0].s, r.body.plans[0].part, r.body.plans2[0].place], [1, 6, { [YOU]: 4 }, 'Bondi']);
  // A later start, still on one of its slots: the same.
  r = await post([{ t: 'plan', id: P, day: SAT, mins: 1140, text: 'Beach then pub', by: ME, place: 'Bondi', note: '' }]);
  assert.deepEqual([r.body.plans[0].i, r.body.plans[0].s, r.body.plans[0].part, r.body.plans2[0].mins], [1, 6, { [YOU]: 4 }, 1140]);
  // Moved to Sunday: one slot, no parts.
  r = await post([{ t: 'plan', id: P, day: SUN, mins: 720, text: 'Beach then pub', by: ME, place: 'Bondi', note: '' }]);
  assert.deepEqual([r.body.plans[0].i, r.body.plans[0].s, r.body.plans[0].part], [3, undefined, undefined]);
});

test("an older page's copy and queued changes go through the new page's send path", async () => {
  const { start, post } = await setup();
  await start();
  // What a page from before evenings kept: no eves, no plans2, old kinds of change queued.
  const queue = [
    { t: 'member', id: ME, name: 'Me', usual: 'f----' },
    { t: 'mark', m: ME, w: W, i: 4, v: 'b' },
    { t: 'plan', id: P, w: W, i: 1, s: 6, text: 'Beach', by: ME },
    { t: 'rsvp', p: P, m: YOU, v: 'in', s: 2 },
    { t: 'mark', m: YOU, w: W, i: 0, v: 'f' },
  ];
  // As sync() does: send a slice, then put what is still queued on top of the answer.
  const sending = queue.slice(0, 4);
  const res = await post(sending);
  assert.equal(res.status, 200);
  const got = res.body;
  queue.slice(sending.length).forEach(op => L.applyOp(got, op));
  assert.equal(got.eves[ME][M], '----f-n');
  assert.deepEqual([got.plans2[0].day, got.plans2[0].mins, got.plans2[0].rsvp], [SAT, 720, { [YOU]: 'in' }]);
  assert.deepEqual(got.plans[0].part, { [YOU]: 2 });
  // The old mark still queued is left to the server, which takes it next time.
  assert.equal(got.eves[YOU], undefined);
  assert.equal((await post(queue.slice(4))).body.eves[YOU][M], '----f--');
});

test('an older app sees the keys it knows, unchanged, plus three it ignores', async () => {
  const { start, post } = await setup();
  await start();
  const r = await post([{ t: 'mark', m: ME, w: W, i: 0, v: 'f' }, { t: 'plan', id: P, w: W, i: 2, text: 'Pub', by: ME }]);
  assert.deepEqual(Object.keys(r.body), ['group', 'members', 'marks', 'plans', 'eves', 'plans2', 'push']);
  assert.deepEqual(r.body.marks, { [ME]: { [W]: 'f----' } });
});

test('an error report from the app is kept once, blanked, and counted', async () => {
  const { env, worker } = { env: { DB: fakeD1() }, worker: await load() };
  const send = body => worker.fetch(new Request('https://x.test/api/oops', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(body) }), env);
  const r = await send({ message: "TypeError: x is undefined for sam@example.com 0412345678", stack: 'at draw (https://x.test/g/abcdefghij0123456789AB?x=1:10:5)', place: '/g/abcdefghij0123456789AB', platform: 'a', version: '1.2.3' });
  assert.equal(r.status, 204);
  await send({ message: 'TypeError: Failed to fetch' });
  await send('not json');
  const rows = env.DB.raw.prepare('SELECT * FROM oops').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].message, 'TypeError: x is undefined for ~@~ #');
  assert.equal(rows[0].place, '/g/~');
  assert.equal(rows[0].stack, 'at draw (/g/~:10:5)');
  assert.deepEqual([rows[0].side, rows[0].platform, rows[0].version, rows[0].count], ['app', 'android', '1.2.3', 1]);
});
