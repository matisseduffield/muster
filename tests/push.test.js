// Push addresses and new-plan notifications, against the real Worker and a real
// SQLite database in memory. Google and Apple are stood in for by a fake fetch,
// and the secrets by keys made here for the run and thrown away after.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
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

const G = 'g'.repeat(22), G2 = 'h'.repeat(22), ME = 'm'.repeat(22), YOU = 'y'.repeat(22), THEM = 't'.repeat(22);
const P = 'p'.repeat(22), Q = 'q'.repeat(22), R = 'r'.repeat(22), S = 's'.repeat(22);
const W = L.weeks(new Date(), 2)[1];
const SAT = L.addDays(W, 1), TUE = L.addDays(W, -3);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const said = (weekday, k) => `${weekday} ${Number(k.slice(8))} ${MONTHS[Number(k.slice(5, 7)) - 1]}`;

// Throwaway keys standing in for the real ones.
const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const RSA_PEM = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' });
const EC_PEM = ec.privateKey.export({ type: 'pkcs8', format: 'pem' });
// The Worker keeps tokens between requests, per secret: each test gets secrets of its own.
let n = 0;
function secrets({ google = true, apple = true, team } = {}) {
  n++;
  return {
    ...(google ? { FCM_KEY: JSON.stringify({ type: 'service_account', project_id: 'test-project', client_email: `push${n}@test-project.example`, private_key: RSA_PEM }) } : {}),
    ...(apple ? { APNS_KEY: EC_PEM, APNS_KEY_ID: 'KEYID' + n, ...(team ? { APNS_TEAM_ID: team } : {}) } : {}),
  };
}
// The team the Worker takes from its own app id, read here the same way.
const TEAM = read('worker.js').match(/appIDs: \['([A-Z0-9]+)\.com\.matisseduffield\.muster'\]/)[1];

// Tokens: made-up ones of the right shape.
const atok = c => 'A' + c.repeat(40);
const itok = c => c.repeat(64);

// A fake Google and Apple. `answer(url, init)` may return a Response to override.
function fakeNet(answer = () => null) {
  const calls = [];
  let tokens = 0;
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    calls.push({ url, init });
    const special = await answer(url, init);
    if (special) return special;
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'access-' + ++tokens, expires_in: 3599, token_type: 'Bearer' });
    if (url.startsWith('https://fcm.googleapis.com/')) return Response.json({ name: 'projects/test-project/messages/1' });
    if (url.startsWith('https://api.push.apple.com/')) return new Response('', { status: 200 });
    throw new Error('unexpected fetch ' + url);
  };
  return {
    calls,
    google: () => calls.filter(c => c.url.startsWith('https://oauth2.')),
    fcm: () => calls.filter(c => c.url.startsWith('https://fcm.')),
    apple: () => calls.filter(c => c.url.startsWith('https://api.push.apple.com/')),
    restore: () => { globalThis.fetch = real; },
  };
}

async function setup(extra = {}) {
  const env = { DB: fakeD1(), ...extra };
  const worker = await load();
  const waits = [];
  const ctx = { waitUntil: p => waits.push(p), passThroughOnException() {} };
  const call = async (method, url, { body, headers } = {}) => {
    const res = await worker.fetch(new Request('https://x.test' + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null, raw: text };
  };
  const post = (ops, id = G) => call('POST', `/api/g/${id}/ops`, { body: { ops } });
  const get = (id = G, headers) => call('GET', `/api/g/${id}`, { headers });
  const start = () => post([{ t: 'group', name: 'Crew' }, { t: 'member', id: ME, name: 'Sam' }, { t: 'member', id: YOU, name: 'Alex' }]);
  const settle = () => Promise.all(waits.splice(0));
  const rows = (where = '1') => env.DB.raw.prepare(`SELECT token, group_id, member_id, kind, at FROM devices WHERE ${where} ORDER BY at`).all().map(r => ({ ...r }));
  return { env, worker, ctx, call, post, get, start, settle, rows, waits };
}

const dev = (m, kind, token, on = true) => ({ t: 'device', m, kind, token, on });
const jwtParts = jwt => jwt.split('.').map((p, i) => (i < 2 ? JSON.parse(Buffer.from(p, 'base64url').toString()) : p));

// ---- the op ----

test('a push address is checked, and malformed ones are skipped', async () => {
  const { start, post, rows, env } = await setup();
  await start();
  const version = () => env.DB.raw.prepare('SELECT version FROM groups').get().version;
  const was = version();
  const r = await post([
    dev(ME, 'x', atok('a')),
    dev(ME, 'a', 'A'.repeat(31)),
    dev(ME, 'a', 'A'.repeat(513)),
    dev(ME, 'a', 'A'.repeat(40) + '/'),
    dev(ME, 'i', 'a'.repeat(63)),
    dev(ME, 'i', 'a'.repeat(201)),
    dev(ME, 'i', 'g'.repeat(64)),
    dev(ME, 'a', ['A'.repeat(40)]),
    dev(ME, 'a', 12345678901234567890123456789012345),
    dev('z'.repeat(22), 'a', atok('b')),
    { t: 'device', kind: 'a', token: atok('c'), on: true },
    dev(ME, 'a', 'A'.repeat(32)),
    dev(ME, 'a', 'x:y.z_-' + 'A'.repeat(505)),
    dev(YOU, 'i', 'AB'.repeat(32)),
    dev(YOU, 'i', 'c'.repeat(200)),
  ]);
  assert.equal(r.status, 200);
  assert.deepEqual(rows().map(d => [d.member_id, d.kind, d.token.length]), [[ME, 'a', 32], [ME, 'a', 512], [YOU, 'i', 64], [YOU, 'i', 200]]);
  // An iPhone token is kept in lower case, so the same one sent either way is one.
  assert.equal(rows(`member_id = '${YOU}'`)[0].token, 'ab'.repeat(32));
  // Addresses change nothing in the group: no new version, and never sent back.
  assert.equal(version(), was);
  assert.ok(!r.raw.includes('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA') && !r.raw.includes('abab') && !r.raw.includes('devices'));
  assert.deepEqual(Object.keys(r.body), ['group', 'members', 'marks', 'plans', 'eves', 'plans2', 'push', 'device']);
  assert.equal(r.body.device, false);
  // Someone removed can't add one.
  await post([{ t: 'member', id: YOU, removed: true }, dev(YOU, 'a', atok('d'))]);
  assert.equal(rows(`member_id = '${YOU}'`).length, 0);
});

test('a push address is added, renewed, moved to whoever registers it, and turned off', async () => {
  const { start, post, rows, env } = await setup();
  await start();
  await post([dev(ME, 'a', atok('a')), dev(ME, 'i', itok('b'))]);
  const first = rows();
  assert.deepEqual(first.map(d => [d.member_id, d.kind, d.group_id]), [[ME, 'a', G], [ME, 'i', G]]);
  // Renewed: still one row, newer.
  env.DB.raw.prepare('UPDATE devices SET at = 1').run();
  await post([dev(ME, 'a', atok('a'))]);
  assert.equal(rows().length, 2);
  assert.ok(rows(`kind = 'a'`)[0].at > Date.now() - 60000);
  // The same phone now used by someone else in the group: it moves to them.
  await post([dev(YOU, 'a', atok('a'))]);
  assert.deepEqual(rows(`kind = 'a'`).map(d => d.member_id), [YOU]);
  // The same address in another group is its own row there.
  await post([{ t: 'group', name: 'Other' }, { t: 'member', id: THEM, name: 'Kim' }, dev(THEM, 'a', atok('a'))], G2);
  assert.equal(rows().length, 3);
  // Turned off: anything but true. Only this group's row goes.
  await post([dev(YOU, 'a', atok('a'), false)]);
  assert.deepEqual(rows().map(d => [d.group_id, d.kind]), [[G, 'i'], [G2, 'a']]);
  for (const on of [undefined, 'true', 1, null]) {
    await post([dev(ME, 'i', itok('b'))]);
    await post([{ t: 'device', m: ME, kind: 'i', token: itok('b'), ...(on === undefined ? {} : { on }) }]);
    assert.equal(rows(`group_id = '${G}'`).length, 0, String(on));
  }
});

test('at most five addresses per person per group: a sixth drops their oldest', async () => {
  const { start, post, rows } = await setup();
  await start();
  await post(['a', 'b', 'c', 'd', 'e'].map(c => dev(ME, 'a', atok(c))));
  await post([dev(YOU, 'a', atok('z'))]);
  assert.equal(rows(`member_id = '${ME}'`).length, 5);
  // Renewing the oldest makes it the newest; the next one added drops what is now oldest.
  await post([dev(ME, 'a', atok('a'))]);
  await post([dev(ME, 'i', itok('f'))]);
  assert.deepEqual(rows(`member_id = '${ME}'`).map(d => d.token).sort(), [atok('a'), atok('c'), atok('d'), atok('e'), itok('f')].sort());
  // Six in one batch: the first is dropped. Someone else's are untouched.
  await post(['1', '2', '3', '4', '5', '6'].map(c => dev(ME, 'a', atok(c))));
  assert.deepEqual(rows(`member_id = '${ME}'`).map(d => d.token), ['2', '3', '4', '5', '6'].map(atok));
  assert.equal(rows(`member_id = '${YOU}'`).length, 1);
});

test('addresses go when the person leaves or is removed, when the group is deleted, and when old', async () => {
  const { start, post, rows, call, worker, env } = await setup();
  await start();
  await post([dev(ME, 'a', atok('a')), dev(YOU, 'i', itok('b')), dev(YOU, 'a', atok('c'))]);
  await post([{ t: 'group', name: 'Other' }, { t: 'member', id: THEM, name: 'Kim' }, dev(THEM, 'a', atok('a'))], G2);
  await post([{ t: 'member', id: YOU, removed: true }]);
  assert.deepEqual(rows().map(d => [d.group_id, d.member_id]), [[G, ME], [G2, THEM]]);
  await call('POST', `/api/g/${G}/delete`);
  assert.deepEqual(rows().map(d => d.group_id), [G2]);
  // The nightly clean-up: not renewed in 60 days, or kept by someone removed the old way.
  await post([{ t: 'member', id: YOU, name: 'Alex' }, dev(YOU, 'a', atok('d')), dev(THEM, 'i', itok('e'))], G2);
  env.DB.raw.prepare('UPDATE devices SET at = ? WHERE token = ?').run(Date.now() - 61 * 24 * 3600 * 1000, atok('a'));
  env.DB.raw.prepare('UPDATE devices SET at = ? WHERE token = ?').run(Date.now() - 59 * 24 * 3600 * 1000, itok('e'));
  env.DB.raw.prepare('UPDATE members SET removed = 1 WHERE id = ?').run(YOU);
  await worker.scheduled({}, env);
  assert.deepEqual(rows().map(d => d.token), [itok('e')]);
});

// ---- sending ----

test('a new plan goes to everyone else, not its maker: Android blank, iPhone with the words', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle, env } = await setup(secrets());
    await start();
    await post([{ t: 'member', id: THEM, name: 'Kim' }, dev(ME, 'a', atok('m')), dev(ME, 'i', itok('a')), dev(YOU, 'a', atok('y')), dev(YOU, 'i', itok('b')), dev(THEM, 'i', itok('c'))]);
    await settle();
    assert.equal(net.calls.length, 0);
    const r = await post([{ t: 'plan', id: P, day: W, mins: 1140, text: "Dinner at Nonna's", by: ME, place: 'Home', note: 'Bring wine' }]);
    assert.equal(r.status, 200);
    await settle();
    // Android: exactly the blank message, to You's phone only.
    const fcm = net.fcm();
    assert.equal(fcm.length, 1);
    assert.equal(fcm[0].url, 'https://fcm.googleapis.com/v1/projects/test-project/messages:send');
    assert.equal(fcm[0].init.method, 'POST');
    assert.equal(fcm[0].init.headers.Authorization, 'Bearer access-1');
    assert.deepEqual(JSON.parse(fcm[0].init.body), { message: { token: atok('y'), android: { priority: 'HIGH' }, data: { w: '1' } } });
    // The exchange with Google: a signed request for the messaging scope.
    const google = net.google();
    assert.equal(google.length, 1);
    const form = new URLSearchParams(google[0].init.body);
    assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [head, claims, sig] = jwtParts(form.get('assertion'));
    assert.deepEqual(head, { alg: 'RS256', typ: 'JWT' });
    assert.equal(claims.iss, JSON.parse(env.FCM_KEY).client_email);
    assert.equal(claims.scope, 'https://www.googleapis.com/auth/firebase.messaging');
    assert.equal(claims.aud, 'https://oauth2.googleapis.com/token');
    assert.equal(claims.exp - claims.iat, 3600);
    const signed = form.get('assertion').split('.').slice(0, 2).join('.');
    assert.ok(crypto.verify('sha256', Buffer.from(signed), rsa.publicKey, Buffer.from(sig, 'base64url')));
    // iPhone: You and Kim, not Sam.
    const apple = net.apple();
    assert.deepEqual(apple.map(c => c.url).sort(), [itok('b'), itok('c')].map(t => 'https://api.push.apple.com/3/device/' + t));
    const h = apple[0].init.headers;
    assert.equal(h['apns-topic'], 'com.matisseduffield.muster');
    assert.equal(h['apns-push-type'], 'alert');
    assert.equal(h['apns-priority'], '10');
    const expires = Number(h['apns-expiration']) - Date.now() / 1000;
    assert.ok(expires > 23 * 3600 && expires <= 24 * 3600, String(expires));
    assert.deepEqual(JSON.parse(apple[0].init.body), {
      aps: { alert: { title: 'Sam made a plan', body: `Dinner at Nonna's, ${said('Friday', W)} at 7 pm. Can you make it?` }, sound: 'default' },
      open: '/g/' + G, plan: P,
    });
    const jwt = h.authorization.replace(/^bearer /, '');
    const [ahead, aclaims, asig] = jwtParts(jwt);
    assert.deepEqual(ahead, { alg: 'ES256', kid: env.APNS_KEY_ID });
    // No team secret: the team from the app id the Worker already serves.
    assert.equal(aclaims.iss, TEAM);
    assert.ok(Math.abs(aclaims.iat - Date.now() / 1000) < 60);
    assert.ok(crypto.verify('sha256', Buffer.from(jwt.split('.').slice(0, 2).join('.')), { key: ec.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(asig, 'base64url')));
    // Nothing of the plan reaches Google.
    for (const c of [...fcm, ...google]) assert.ok(!String(c.init.body).includes('Nonna') && !String(c.init.body).includes(G));
  } finally { net.restore(); }
});

test('new words or a new note, a re-send from an older app, or a reply pushes nothing', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle } = await setup(secrets());
    await start();
    await post([dev(YOU, 'a', atok('y')), dev(YOU, 'i', itok('b'))]);
    await post([{ t: 'plan', id: P, day: SAT, mins: 1140, text: 'Pub', by: ME, place: 'The Crown' }]);
    await settle();
    const after = net.calls.length;
    assert.ok(after > 0);
    await post([{ t: 'plan', id: P, day: SAT, mins: 1140, text: 'Pub quiz', by: ME, place: 'The Crown', note: 'Bring a pen' }]);
    // The place taken off is not news either.
    await post([{ t: 'plan', id: P, day: SAT, mins: 1140, text: 'Pub quiz', by: ME }]);
    // An older app sends the plan by its slot: Saturday night, where it already is.
    await post([{ t: 'plan', id: P, w: W, i: 2, text: 'Pub quiz', by: ME }]);
    await post([{ t: 'rsvp', p: P, m: YOU, v: 'in' }, { t: 'mark', m: YOU, w: W, i: 0, v: 'f' }]);
    // Made and scrapped in one batch: nothing to tell.
    await post([{ t: 'plan', id: Q, day: TUE, mins: 1140, text: 'Gone', by: ME }, { t: 'plan', id: Q, deleted: true }]);
    // A plan id another group already holds is not made here.
    await post([{ t: 'group', name: 'Other' }, { t: 'member', id: THEM, name: 'Kim' }, { t: 'plan', id: R, day: TUE, mins: 1140, text: 'Theirs', by: THEM }], G2);
    await post([{ t: 'plan', id: R, day: TUE, mins: 1140, text: 'Ours?', by: ME }]);
    await post([{ t: 'plan', id: R, deleted: true, by: ME }]);
    await settle();
    assert.equal(net.calls.length, after);
  } finally { net.restore(); }
});

test('a plan moved, given a new place or called off goes to everyone but whoever did it', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle } = await setup(secrets());
    await start();
    await post([{ t: 'member', id: THEM, name: 'Kim' }, dev(ME, 'a', atok('m')), dev(ME, 'i', itok('a')), dev(YOU, 'a', atok('y')), dev(YOU, 'i', itok('b')), dev(THEM, 'i', itok('c'))]);
    await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME }]);
    await settle();
    let seen = net.calls.length;
    const sent = () => {
      const calls = net.calls.slice(seen);
      seen = net.calls.length;
      return {
        fcm: calls.filter(c => c.url.startsWith('https://fcm.')).map(c => JSON.parse(c.init.body)),
        apple: calls.filter(c => c.url.startsWith('https://api.push.apple.com/')).map(c => [c.url.slice(-64), JSON.parse(c.init.body)]).sort((a, b) => (a[0] < b[0] ? -1 : 1)),
      };
    };
    const blank = [{ message: { token: atok('y'), android: { priority: 'HIGH' }, data: { w: '1' } } }];
    const SUN = L.addDays(W, 2);

    // Another day and time: the new ones, and what the iPhone app needs to move its reminder.
    await post([{ t: 'plan', id: P, day: SUN, mins: 1170, text: 'Pub', by: ME }]);
    await settle();
    let got = sent();
    assert.deepEqual(got.fcm, blank);
    let alert = { title: 'Sam changed a plan', body: `Pub, now ${said('Sunday', SUN)} at 7:30 pm.` };
    assert.deepEqual(got.apple, [itok('b'), itok('c')].map(t => [t, { aps: { alert, sound: 'default', 'content-available': 1 }, open: '/g/' + G, plan: P, day: SUN, mins: 1170 }]));

    // A new place: said, but never the place itself.
    await post([{ t: 'plan', id: P, day: SUN, mins: 1170, text: 'Pub', by: ME, place: '12 Elm Street' }]);
    await settle();
    got = sent();
    assert.deepEqual(got.fcm, blank);
    alert = { title: 'Sam changed a plan', body: `Pub, ${said('Sunday', SUN)} at 7:30 pm. New place.` };
    assert.deepEqual(got.apple, [itok('b'), itok('c')].map(t => [t, { aps: { alert, sound: 'default', 'content-available': 1 }, open: '/g/' + G, plan: P }]));
    assert.ok(!JSON.stringify(got).includes('Elm'));

    // Called off: not to Kim, who had said she can't come. The plan it opened is gone, so only the group opens.
    await post([{ t: 'rsvp', p: P, m: THEM, v: 'out' }]);
    await post([{ t: 'plan', id: P, deleted: true, by: ME }]);
    await settle();
    got = sent();
    assert.deepEqual(got.fcm, blank);
    alert = { title: 'Sam called off a plan', body: `Pub, ${said('Sunday', SUN)} at 7:30 pm.` };
    assert.deepEqual(got.apple, [[itok('b'), { aps: { alert, sound: 'default', 'content-available': 1 }, open: '/g/' + G, gone: P }]]);

    // Scrapped again, or edited after: nothing.
    await post([{ t: 'plan', id: P, deleted: true, by: ME }, { t: 'plan', id: P, day: TUE, mins: 600, text: 'Pub', by: ME }]);
    await settle();
    assert.deepEqual(sent(), { fcm: [], apple: [] });
  } finally { net.restore(); }
});

test('a change by someone else is told to the maker too; with nobody named, it is told to all', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle } = await setup(secrets({ google: false }));
    await start();
    await post([dev(ME, 'i', itok('a')), dev(YOU, 'i', itok('b'))]);
    await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Drinks!', by: ME }, { t: 'plan', id: Q, day: TUE, mins: 720, text: 'Lunch', by: ME }]);
    await settle();
    let seen = net.calls.length;
    const sent = () => { const c = net.apple().slice(seen - net.google().length); seen = net.calls.length; return c.map(x => [x.url.slice(-64), JSON.parse(x.init.body).aps.alert]); };
    // Alex moves Sam's plan: Sam hears, Alex doesn't. Words that end a sentence are followed by a new one.
    await post([{ t: 'plan', id: P, day: TUE, mins: 1200, text: 'Drinks!', by: YOU }]);
    await settle();
    assert.deepEqual(sent(), [[itok('a'), { title: 'Alex changed a plan', body: `Drinks! Now ${said('Tuesday', TUE)} at 8 pm.` }]]);
    // An older app scraps a plan without saying who: everyone hears, with no name.
    await post([{ t: 'plan', id: Q, deleted: true }]);
    await settle();
    assert.deepEqual(sent().sort(), [itok('a'), itok('b')].map(t => [t, { title: 'A plan was called off', body: `Lunch, ${said('Tuesday', TUE)} at 12 pm.` }]));
  } finally { net.restore(); }
});

test('changes are counted apart from new plans: three an hour each', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle, env } = await setup(secrets({ google: false }));
    await start();
    await post([dev(YOU, 'i', itok('b'))]);
    for (const [k, pid] of [P, Q, R].entries()) await post([{ t: 'plan', id: pid, day: TUE, mins: 1140 + k, text: 'Plan ' + k, by: ME }]);
    await settle();
    assert.equal(net.apple().length, 3);
    // Three new plans used up; three changes still go, a fourth does not.
    for (const mins of [600, 660, 720, 780]) { await post([{ t: 'plan', id: P, day: TUE, mins, text: 'Plan 0', by: ME }]); await settle(); }
    assert.equal(net.apple().length, 6);
    assert.deepEqual(env.DB.raw.prepare('SELECT member_id, COUNT(*) AS n FROM pushes GROUP BY member_id ORDER BY member_id').all().map(r => [r.member_id, r.n]), [[ME, 3], [ME + '+', 3]]);
  } finally { net.restore(); }
});

test('a plan already past is changed or called off without a word; a phone that hid its maker hears nothing', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle, env } = await setup(secrets({ google: false }));
    await start();
    await post([{ ...dev(YOU, 'i', itok('b')), hide: [ME] }]);
    await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME }]);
    await post([{ t: 'plan', id: P, day: TUE, mins: 1200, text: 'Pub', by: ME }]);
    await post([{ t: 'plan', id: P, deleted: true, by: ME }]);
    await settle();
    assert.equal(net.apple().length, 0);
    // Shown again, and a plan whose day has gone by.
    await post([{ ...dev(YOU, 'i', itok('b')), hide: [] }]);
    await post([{ t: 'plan', id: Q, day: TUE, mins: 1140, text: 'Old', by: ME }]);
    await settle();
    assert.equal(net.apple().length, 1);
    const long = L.addDays(L.key(new Date()), -3);
    env.DB.raw.prepare('UPDATE plan_more SET day = ? WHERE plan_id = ?').run(long, Q);
    await post([{ t: 'plan', id: Q, deleted: true, by: ME }]);
    await settle();
    assert.equal(net.apple().length, 1);
  } finally { net.restore(); }
});

test('the words: noon, half past, an older app plan, and a few plans at once', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle } = await setup(secrets());
    await start();
    await post([dev(YOU, 'a', atok('y')), dev(YOU, 'i', itok('b'))]);
    await post([
      { t: 'plan', id: P, day: SAT, mins: 720, text: 'Beach', by: ME },
      { t: 'plan', id: Q, day: TUE, mins: 1170, text: 'Trivia', by: ME },
      // From an older app: Saturday night, so 7 pm.
      { t: 'plan', id: R, w: W, i: 2, text: 'Pub', by: ME },
      // A fourth is over the cap.
      { t: 'plan', id: S, day: TUE, mins: 0, text: 'Late one', by: ME },
    ]);
    await settle();
    // Android: one wake-up for the lot.
    assert.equal(net.fcm().length, 1);
    const alerts = net.apple().map(c => JSON.parse(c.init.body));
    assert.deepEqual(alerts.map(a => [a.plan, a.aps.alert.body]), [
      [P, `Beach, ${said('Saturday', SAT)} at 12 pm. Can you make it?`],
      [Q, `Trivia, ${said('Tuesday', TUE)} at 7:30 pm. Can you make it?`],
      [R, `Pub, ${said('Saturday', SAT)} at 7 pm. Can you make it?`],
    ]);
    // The fourth was made, just not pushed; sent again it is an edit that moves nothing, so still nothing.
    await post([{ t: 'plan', id: S, day: TUE, mins: 0, text: 'Late one!', by: ME }]);
    await settle();
    assert.equal(net.apple().length, 3);
    // Midnight, and just after (from someone else: Sam has had their three for the hour).
    const U = 'u'.repeat(22), V = 'v'.repeat(22), KIT = 'k'.repeat(22);
    await post([{ t: 'member', id: KIT, name: 'Kit' }, { t: 'plan', id: U, day: TUE, mins: 0, text: 'Midnight', by: KIT }, { t: 'plan', id: V, day: TUE, mins: 5, text: 'Just after', by: KIT }]);
    await settle();
    assert.deepEqual(net.apple().slice(3).map(c => JSON.parse(c.init.body).aps.alert.body), [
      `Midnight, ${said('Tuesday', TUE)} at 12 am. Can you make it?`,
      `Just after, ${said('Tuesday', TUE)} at 12:05 am. Can you make it?`,
    ]);
    for (const a of alerts) assert.ok(!/[\u2013\u2014]/.test(JSON.stringify(a)));
  } finally { net.restore(); }
});

test('APNS_TEAM_ID, when set, is the team in place of the one from the app id', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle } = await setup(secrets({ google: false, team: 'OTHERTEAM1' }));
    await start();
    await post([dev(YOU, 'i', itok('b'))]);
    await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME }]);
    await settle();
    const [, claims] = jwtParts(net.apple()[0].init.headers.authorization.replace(/^bearer /, ''));
    assert.equal(claims.iss, 'OTHERTEAM1');
    assert.notEqual(TEAM, 'OTHERTEAM1');
  } finally { net.restore(); }
});

test('text that ends a sentence is followed by a space, anything else by a comma', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle } = await setup(secrets());
    await start();
    await post([dev(YOU, 'i', itok('b'))]);
    const ids = ['1', '2', '3', '4', '5', '6'].map(c => c.repeat(22));
    const texts = ['Drinks!', 'Dinner.', 'Movie?', "Dinner at Nonna's", 'Pub, then?!', 'Fish & chips:'];
    await post(texts.slice(0, 3).map((text, k) => ({ t: 'plan', id: ids[k], day: W, mins: 1140, text, by: ME })));
    const KIT = 'k'.repeat(22);
    await post([{ t: 'member', id: KIT, name: 'Kit' }, ...texts.slice(3).map((text, k) => ({ t: 'plan', id: ids[k + 3], day: W, mins: 1140, text, by: KIT }))]);
    await settle();
    const when = `${said('Friday', W)} at 7 pm. Can you make it?`;
    assert.deepEqual(net.apple().map(c => JSON.parse(c.init.body).aps.alert.body), [
      `Drinks! ${when}`, `Dinner. ${when}`, `Movie? ${when}`,
      `Dinner at Nonna's, ${when}`, `Pub, then?! ${when}`, `Fish & chips:, ${when}`,
    ]);
  } finally { net.restore(); }
});

test('one batch spends at most 40 requests: Android phones first, then iPhone alerts plan by plan', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle } = await setup(secrets());
    await start();
    // Ten more people: three with five Android phones each, seven with five iPhones each.
    const people = Array.from({ length: 10 }, (_, k) => 'n' + String(k).padStart(21, '0'));
    await post(people.map((id, k) => ({ t: 'member', id, name: 'P' + k })));
    const ops = [];
    people.forEach((id, k) => {
      for (let j = 0; j < 5; j++) ops.push(k < 3 ? dev(id, 'a', `${id}:${j}`.padEnd(40, 'x')) : dev(id, 'i', (k * 10 + j).toString(16).padStart(64, '0')));
    });
    await post(ops);
    const plan = (id, text, by = ME) => ({ t: 'plan', id, day: TUE, mins: 1140, text, by });
    // Google's token is not held yet: 1 swap + 15 Android + 24 alerts for the first plan.
    const r = await post([plan(P, 'One'), plan(Q, 'Two'), plan(R, 'Three')]);
    assert.equal(r.status, 200);
    assert.equal(r.body.plans2.length, 3);
    await settle();
    assert.equal(net.calls.length, 40);
    assert.deepEqual([net.google().length, net.fcm().length, net.apple().length], [1, 15, 24]);
    assert.deepEqual([...new Set(net.apple().map(c => JSON.parse(c.init.body).plan))], [P]);
    assert.equal(new Set(net.fcm().map(c => JSON.parse(c.init.body).message.token)).size, 15);
    // With the token held: 15 Android, then all 35 iPhones for the first plan would be 50, so 25.
    // (Made by Alex, who has no phones here, as Sam has had their three for the hour.)
    const S2 = 'w'.repeat(22), S3 = 'x'.repeat(22);
    const r2 = await post([plan(S, 'Four', YOU), plan(S2, 'Five', YOU), plan(S3, 'Six', YOU)]);
    assert.equal(r2.status, 200);
    await settle();
    assert.equal(net.calls.length, 80);
    assert.deepEqual([net.google().length, net.fcm().length, net.apple().length], [1, 30, 49]);
    assert.deepEqual([...new Set(net.apple().slice(24).map(c => JSON.parse(c.init.body).plan))], [S]);
  } finally { net.restore(); }
});

test('without the secrets nothing is sent and nothing breaks; each kind stands alone', async () => {
  const net = fakeNet();
  try {
    for (const [env, android, iphone] of [
      [{}, 0, 0],
      [{ FCM_KEY: 'not json', APNS_KEY: EC_PEM }, 0, 0],
      [{ APNS_KEY_ID: 'K', APNS_TEAM_ID: 'T' }, 0, 0],
      [{ ...secrets({ apple: false }), APNS_KEY_ID: 'K', APNS_TEAM_ID: 'T' }, 1, 0],
      [{ ...secrets({ google: false }), FCM_KEY: JSON.stringify({ project_id: 'x' }) }, 0, 1],
    ]) {
      const before = { fcm: net.fcm().length, apple: net.apple().length };
      const { start, post, settle } = await setup(env);
      await start();
      await post([dev(YOU, 'a', atok('y')), dev(YOU, 'i', itok('b'))]);
      const r = await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME }]);
      assert.equal(r.status, 200);
      assert.equal(r.body.plans2.length, 1);
      await settle();
      assert.deepEqual([net.fcm().length - before.fcm, net.apple().length - before.apple], [android, iphone], JSON.stringify(Object.keys(env)));
    }
  } finally { net.restore(); }
});

test('an address Google or Apple says is dead is forgotten, in every group', async () => {
  const dead = {
    [atok('1')]: () => Response.json({ error: { code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND' } }, { status: 404 }),
    [atok('2')]: () => Response.json({ error: { code: 400, message: 'The registration token is not a valid FCM registration token', status: 'INVALID_ARGUMENT' } }, { status: 400 }),
    [atok('3')]: () => Response.json({ error: { code: 503, message: 'Unavailable', status: 'UNAVAILABLE' } }, { status: 503 }),
    [atok('4')]: () => Response.json({ error: { code: 403, message: 'SenderId mismatch', status: 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'SENDER_ID_MISMATCH' }] } }, { status: 403 }),
    [atok('5')]: () => Response.json({ error: { code: 403, message: 'Permission denied', status: 'PERMISSION_DENIED' } }, { status: 403 }),
    [itok('1')]: () => Response.json({ reason: 'Unregistered' }, { status: 410 }),
    [itok('2')]: () => Response.json({ reason: 'BadDeviceToken' }, { status: 400 }),
    [itok('3')]: () => Response.json({ reason: 'DeviceTokenNotForTopic' }, { status: 400 }),
    [itok('4')]: () => Response.json({ reason: 'PayloadTooLarge' }, { status: 413 }),
    [itok('5')]: () => Response.json({ reason: 'BadPriority' }, { status: 400 }),
  };
  const net = fakeNet((url, init) => {
    const token = url.startsWith('https://fcm.') ? JSON.parse(init.body).message.token : url.split('/').pop();
    return dead[token] ? dead[token]() : null;
  });
  dead[atok('6')] = dead[atok('4')];
  const quiet = console.error, logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const { start, post, settle, rows } = await setup(secrets());
    await start();
    await post(['1', '2', '3'].map(c => dev(YOU, 'a', atok(c))).concat(['1', '2'].map(c => dev(YOU, 'i', itok(c)))));
    await post(['3', '4', '5'].map(c => dev(ME, 'i', itok(c))).concat(['4', '5'].map(c => dev(ME, 'a', atok(c)))));
    await post([{ t: 'member', id: 'o'.repeat(22), name: 'Leo' }, dev('o'.repeat(22), 'a', atok('6'))]);
    await post([{ t: 'group', name: 'Other' }, { t: 'member', id: THEM, name: 'Kim' }, dev(THEM, 'a', atok('1')), dev(THEM, 'i', itok('2'))], G2);
    await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: THEM }], G2);
    await settle();
    // Kim made it, so Kim's phones were not asked: all still there.
    assert.equal(rows(`group_id = '${G2}'`).length, 2);
    // In the first group a third person makes one, so Sam's and Alex's phones are all asked.
    const KIT = 'k'.repeat(22);
    await post([{ t: 'member', id: KIT, name: 'Kit' }, { t: 'plan', id: Q, day: TUE, mins: 1140, text: 'Pub', by: KIT }]);
    await settle();
    // A sender mismatch (most likely the wrong key stored) deletes nothing, and is logged once.
    assert.deepEqual(rows().map(d => d.token).sort(), [atok('3'), atok('4'), atok('5'), atok('6'), itok('4'), itok('5')].sort());
    assert.equal(logged.filter(m => m.includes('SENDER_ID_MISMATCH')).length, 1);
  } finally { net.restore(); console.error = quiet; }
});

test("Google's access token and Apple's token are reused from one send to the next", async () => {
  const net = fakeNet();
  try {
    const { start, post, settle } = await setup(secrets());
    await start();
    await post([dev(YOU, 'a', atok('y')), dev(YOU, 'i', itok('b'))]);
    await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME }]);
    await settle();
    await post([{ t: 'plan', id: Q, day: TUE, mins: 1170, text: 'Quiz', by: ME }, { t: 'plan', id: R, day: TUE, mins: 1200, text: 'Dinner', by: ME }]);
    await settle();
    assert.equal(net.google().length, 1);
    assert.deepEqual(net.fcm().map(c => c.init.headers.Authorization), ['Bearer access-1', 'Bearer access-1']);
    const auths = new Set(net.apple().map(c => c.init.headers.authorization));
    assert.equal(net.apple().length, 3);
    assert.equal(auths.size, 1);
  } finally { net.restore(); }
});

test('a push that fails never fails or holds up the changes', async () => {
  const quiet = console.error;
  console.error = () => {};
  const net = fakeNet(url => { if (!url.startsWith('https://x.test')) throw new Error('offline'); });
  try {
    const { start, post, settle, env, worker } = await setup(secrets());
    await start();
    await post([dev(YOU, 'a', atok('y')), dev(YOU, 'i', itok('b'))]);
    const r = await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME }]);
    assert.equal(r.status, 200);
    assert.equal(r.body.plans2.length, 1);
    await settle();
    assert.ok(net.calls.length >= 2);
    // Google refusing the key: Apple still goes.
    net.restore();
    const net2 = fakeNet(url => (url.startsWith('https://oauth2.') ? new Response('no', { status: 400 }) : null));
    try {
      const fresh = { ...env, ...secrets() };
      const res = await worker.fetch(new Request(`https://x.test/api/g/${G}/ops`, { method: 'POST', body: JSON.stringify({ ops: [{ t: 'plan', id: Q, day: TUE, mins: 1140, text: 'Quiz', by: ME }] }) }), fresh, { waitUntil: p => p.then(() => {}) });
      assert.equal(res.status, 200);
      // Called without a ctx (as a test or a tool might): still answers.
      const bare = await worker.fetch(new Request(`https://x.test/api/g/${G}/ops`, { method: 'POST', body: JSON.stringify({ ops: [{ t: 'plan', id: R, day: TUE, mins: 1140, text: 'Darts', by: ME }] }) }), fresh);
      assert.equal(bare.status, 200);
      await new Promise(done => setTimeout(done, 200));
      assert.equal(net2.fcm().length, 0);
      assert.equal(net2.apple().length, 2);
    } finally { net2.restore(); }
  } finally { net.restore(); console.error = quiet; }
});

test('the database before migrate-4.sql: ordinary changes and new plans still work; after it, addresses do', async () => {
  const quiet = console.error;
  console.error = () => {};
  const net = fakeNet();
  try {
    const { start, post, settle, env, call, worker, get } = await setup(secrets());
    await start();
    // The database as it was: without the two tables migrate-4.sql adds.
    env.DB.raw.exec('DROP TABLE devices; DROP TABLE pushes;');
    const n = t => env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    // Ordinary changes, a new plan, and addresses in the same batch: all but the addresses saved.
    const KIT = 'k'.repeat(22);
    let r = await post([
      { t: 'member', id: KIT, name: 'Kit' }, dev(YOU, 'a', atok('y')),
      { t: 'mark', m: ME, w: W, i: 0, v: 'f' }, { t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME },
      dev(ME, 'i', itok('m'), false),
    ]);
    assert.equal(r.status, 200);
    assert.deepEqual([r.body.members.length, r.body.marks[ME][W], r.body.plans2.length], [3, 'f----', 1]);
    await settle();
    assert.equal(net.calls.length, 0);
    // Removing someone, the nightly clean-up and deleting a group still do all the rest.
    await post([{ t: 'mark', m: KIT, w: W, i: 0, v: 'f' }]);
    r = await post([{ t: 'member', id: KIT, removed: true }]);
    assert.equal(r.status, 200);
    assert.equal(r.body.members.length, 2);
    assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM marks WHERE member_id = ?').get(KIT).n, 0);
    env.DB.raw.prepare("INSERT INTO marks VALUES (?, '2020-01-03', ?, 'fffff', 0)").run(ME, G);
    env.DB.raw.prepare('UPDATE members SET removed = 1 WHERE id = ?').run(YOU);
    await worker.scheduled({}, env);
    assert.deepEqual([n('marks'), n('members')], [1, 1]);
    assert.deepEqual((await call('POST', `/api/g/${G}/delete`)).body, { deleted: true });
    assert.deepEqual([n('members'), n('marks'), n('plans')], [0, 0, 0]);
    assert.equal((await get()).status, 404);
    // After the migration, addresses and pushes work.
    env.DB.raw.exec(read('migrate-4.sql'));
    await post([{ t: 'group', name: 'Crew' }, { t: 'member', id: ME, name: 'Sam' }, { t: 'member', id: YOU, name: 'Alex' }], G2);
    assert.equal((await post([dev(YOU, 'a', atok('y'))], G2)).status, 200);
    await post([{ t: 'plan', id: Q, day: TUE, mins: 1140, text: 'Quiz', by: ME }], G2);
    await settle();
    assert.equal(net.fcm().length, 1);
    assert.equal(n('pushes'), 1);
  } finally { net.restore(); console.error = quiet; }
});

// ---- limits on pushing, and whether the server can push ----

const REC = 'e'.repeat(22), LEE = 'l'.repeat(22), KIT = 'k'.repeat(22);
const ids = prefix => [0, 1, 2, 3].map(k => prefix + String(k).padStart(21, '0'));

test('a maker gets three plans pushed an hour; past that they are saved but not pushed', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle, env } = await setup(secrets());
    await start();
    await post([{ t: 'member', id: REC, name: 'Rae' }, dev(REC, 'a', atok('r')), dev(REC, 'i', itok('e'))]);
    const mine = ids('A'), plan = (id, by) => ({ t: 'plan', id, day: TUE, mins: 1140, text: 'Pub', by });
    await post(mine.slice(0, 3).map(id => plan(id, ME)));
    await settle();
    assert.deepEqual([net.fcm().length, net.apple().length], [1, 3]);
    // A fourth from Sam inside the hour: saved, shown, not pushed, and no Android wake either.
    const r = await post([plan(mine[3], ME)]);
    assert.equal(r.body.plans2.length, 4);
    await settle();
    assert.deepEqual([net.fcm().length, net.apple().length], [1, 3]);
    // Someone else still can.
    const yours = ids('B');
    await post([plan(yours[0], YOU)]);
    await settle();
    assert.deepEqual([net.fcm().length, net.apple().length], [2, 4]);
    // An hour on, Sam can again.
    env.DB.raw.prepare('UPDATE pushes SET at = at - ? WHERE member_id = ?').run(61 * 60 * 1000, ME);
    await post([plan(ids('C')[0], ME)]);
    await settle();
    assert.deepEqual([net.fcm().length, net.apple().length], [3, 5]);
    assert.equal(JSON.parse(net.apple().at(-1).init.body).plan, ids('C')[0]);
  } finally { net.restore(); }
});

test('a group gets ten plans pushed a day, whoever makes them', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle, env } = await setup(secrets({ google: false }));
    await start();
    await post([{ t: 'member', id: REC, name: 'Rae' }, { t: 'member', id: KIT, name: 'Kit' }, { t: 'member', id: LEE, name: 'Lee' }, dev(REC, 'i', itok('e'))]);
    const plan = (id, by) => ({ t: 'plan', id, day: TUE, mins: 1140, text: 'Pub', by });
    for (const [prefix, by] of [['A', ME], ['B', YOU], ['C', KIT]]) await post(ids(prefix).slice(0, 3).map(id => plan(id, by)));
    // Lee's two: only the first is the tenth.
    const r = await post(ids('D').slice(0, 2).map(id => plan(id, LEE)));
    assert.equal(r.body.plans2.length, 11);
    await settle();
    assert.equal(net.apple().length, 10);
    assert.equal(JSON.parse(net.apple().at(-1).init.body).plan, ids('D')[0]);
    // A day on, the group can again; the clean-up then drops the old counts.
    env.DB.raw.prepare('UPDATE pushes SET at = at - ?').run(25 * 3600 * 1000);
    await post([plan(ids('E')[0], LEE)]);
    await settle();
    assert.equal(net.apple().length, 11);
    const worker = await load();
    await worker.scheduled({}, env);
    assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM pushes').get().n, 1);
  } finally { net.restore(); }
});

test('a plan on a day already past is saved but not pushed', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle, env, call } = await setup(secrets());
    await start();
    await post([dev(YOU, 'a', atok('y')), dev(YOU, 'i', itok('b'))]);
    const utc = days => new Date(Date.now() + days * 864e5).toISOString().slice(0, 10);
    // Two days ago (UTC): past. Yesterday (UTC): still pushed, as it may be today where the group is.
    const r = await post([{ t: 'plan', id: P, day: utc(-2), mins: 1140, text: 'Gone', by: ME }]);
    assert.equal(r.body.plans2.length, 1);
    await settle();
    assert.equal(net.calls.length, 0);
    await post([{ t: 'plan', id: Q, day: utc(-1), mins: 1140, text: 'Late', by: ME }]);
    await settle();
    assert.deepEqual([net.fcm().length, net.apple().length], [1, 1]);
    // The past one used none of the allowance.
    assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM pushes').get().n, 1);
    // Deleting the group takes the counts with it.
    await call('POST', `/api/g/${G}/delete`);
    assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM pushes').get().n, 0);
  } finally { net.restore(); }
});

test('the group says whether the server can push to each kind of phone, and nothing more', async () => {
  const google = JSON.parse(secrets({ apple: false }).FCM_KEY);
  for (const [env, push] of [
    [{}, { a: false, i: false }],
    [{ FCM_KEY: JSON.stringify(google) }, { a: true, i: false }],
    [{ APNS_KEY: EC_PEM, APNS_KEY_ID: 'K1' }, { a: false, i: true }],
    [{ FCM_KEY: JSON.stringify(google), APNS_KEY: EC_PEM, APNS_KEY_ID: 'K1' }, { a: true, i: true }],
    // Half there: not ready.
    [{ FCM_KEY: 'nope', APNS_KEY: EC_PEM }, { a: false, i: false }],
    [{ FCM_KEY: JSON.stringify({ ...google, private_key: undefined }), APNS_KEY_ID: 'K1', APNS_TEAM_ID: 'T' }, { a: false, i: false }],
  ]) {
    const { start, post, get } = await setup(env);
    await start();
    const r = await post([{ t: 'mark', m: ME, w: W, i: 0, v: 'f' }]);
    assert.deepEqual(r.body.push, push, JSON.stringify(Object.keys(env)));
    const g = await get();
    assert.deepEqual(g.body.push, push);
    assert.ok(!g.raw.includes('PRIVATE KEY') && !g.raw.includes('K1') && !g.raw.includes('test-project'));
  }
});

// ---- the second review ----

test('an answer to push addresses says whether every one of them was taken', async () => {
  const quiet = console.error;
  console.error = () => {};
  try {
    const { start, post, env, rows } = await setup();
    await start();
    // No address sent: no key.
    assert.equal((await post([{ t: 'mark', m: ME, w: W, i: 0, v: 'f' }])).body.device, undefined);
    // A good one, turning one off, and someone who joins in the same batch.
    assert.equal((await post([dev(ME, 'a', atok('a'))])).body.device, true);
    assert.equal((await post([dev(ME, 'a', atok('a'), false)])).body.device, true);
    assert.equal((await post([{ t: 'member', id: KIT, name: 'Kit' }, dev(KIT, 'i', itok('c'))])).body.device, true);
    // Someone not (yet) in the group, someone removed, a malformed token, a kind not known.
    assert.equal((await post([dev(LEE, 'a', atok('l'))])).body.device, false);
    await post([{ t: 'member', id: YOU, removed: true }]);
    assert.equal((await post([dev(YOU, 'a', atok('y'))])).body.device, false);
    assert.equal((await post([dev(ME, 'a', 'short')])).body.device, false);
    assert.equal((await post([dev(ME, 'x', atok('m'))])).body.device, false);
    // One bad among good ones: false, though the good ones are kept.
    const mixed = await post([dev(ME, 'a', atok('m')), dev(LEE, 'a', atok('l'))]);
    assert.equal(mixed.body.device, false);
    assert.equal(rows(`token = '${atok('m')}'`).length, 1);
    // The table missing: false, and the rest of the batch saved.
    env.DB.raw.exec('DROP TABLE devices;');
    const r = await post([{ t: 'mark', m: ME, w: W, i: 2, v: 'f' }, dev(ME, 'a', atok('n'))]);
    assert.equal(r.status, 200);
    assert.equal(r.body.device, false);
    assert.equal(r.body.marks[ME][W], 'f-f--');
    // A removal whose address clean-up fails carries no key: no address was sent.
    assert.equal((await post([{ t: 'member', id: KIT, removed: true }])).body.device, undefined);
  } finally { console.error = quiet; }
});

test('a polling page learns when the server becomes able to push, or stops; older tags work as before', async () => {
  const { start, get, env } = await setup();
  await start();
  const v = (await get()).body.group.version;
  const ask = async tag => (await get(G, { 'If-None-Match': tag })).status;
  // The tag sent back names the version and what the server can push to.
  assert.equal((await get()).headers.get('ETag'), `"${v}-0"`);
  assert.deepEqual(await Promise.all([`"${v}"`, `"${v}-0"`, `W/"${v}-0"`, `"${v}-a"`, `"${v}-ai"`, `"${v + 1}-0"`, `"${v + 1}"`, `"${v}-x"`, `${v}-0`].map(ask)),
    [304, 304, 304, 200, 200, 200, 200, 200, 200]);
  // Keys stored for Android: a page that recorded none now gets the group; one with no suffix is unchanged.
  Object.assign(env, secrets({ apple: false }));
  assert.deepEqual(await Promise.all([`"${v}-0"`, `"${v}-a"`, `"${v}"`].map(ask)), [200, 304, 304]);
  const full = await get(G, { 'If-None-Match': `"${v}-0"` });
  assert.deepEqual([full.headers.get('ETag'), full.body.push], [`"${v}-a"`, { a: true, i: false }]);
  // And iPhone too.
  Object.assign(env, { APNS_KEY: EC_PEM, APNS_KEY_ID: 'K9' });
  assert.deepEqual(await Promise.all([`"${v}-a"`, `"${v}-ai"`].map(ask)), [200, 304]);
  assert.equal((await get()).headers.get('ETag'), `"${v}-ai"`);
  // Keys taken away: back to none.
  delete env.FCM_KEY; delete env.APNS_KEY;
  assert.deepEqual(await Promise.all([`"${v}-ai"`, `"${v}-0"`].map(ask)), [200, 304]);
});

test('the nightly clean-up drops addresses and counts left behind by a deleted group', async () => {
  const { start, post, call, worker, env, rows } = await setup();
  await start();
  await post([dev(ME, 'a', atok('a'))]);
  await post([{ t: 'group', name: 'Other' }, { t: 'member', id: THEM, name: 'Kim' }], G2);
  await call('POST', `/api/g/${G2}/delete`);
  // As if a registration had crossed the deletion, and one for a group never made.
  const at = Date.now();
  for (const g of [G2, 'n'.repeat(22)]) {
    env.DB.raw.prepare('INSERT INTO devices (token, group_id, member_id, kind, at) VALUES (?, ?, ?, ?, ?)').run(atok('z'), g, THEM, 'a', at);
    env.DB.raw.prepare('INSERT INTO pushes VALUES (?, ?, ?)').run(g, THEM, at);
  }
  env.DB.raw.prepare('INSERT INTO pushes VALUES (?, ?, ?)').run(G, ME, at);
  await worker.scheduled({}, env);
  assert.deepEqual(rows().map(d => d.group_id), [G]);
  assert.deepEqual(env.DB.raw.prepare('SELECT group_id FROM pushes').all().map(r => r.group_id), [G]);
});

test('a plan with nobody to tell uses none of the allowance', async () => {
  const net = fakeNet();
  try {
    // Android keys only.
    const { start, post, settle, env } = await setup(secrets({ apple: false }));
    await start();
    const count = () => env.DB.raw.prepare('SELECT COUNT(*) AS n FROM pushes').get().n;
    const plan = (id, by) => ({ t: 'plan', id, day: TUE, mins: 1140, text: 'Pub', by });
    // Only the maker has a phone, and the other person's is an iPhone this server can't reach.
    await post([dev(ME, 'a', atok('m')), dev(YOU, 'i', itok('y'))]);
    await post(ids('A').slice(0, 3).map(id => plan(id, ME)));
    await post([plan(ids('A')[3], ME)]);
    await settle();
    assert.deepEqual([count(), net.calls.length], [0, 0]);
    // Once someone else can be told, Sam's next plan goes: none of the four before counted.
    await post([dev(YOU, 'a', atok('y'))]);
    await post([plan(ids('B')[0], ME)]);
    await settle();
    assert.deepEqual([count(), net.fcm().length], [1, 1]);
  } finally { net.restore(); }
});

// ---- diagnostics, 2 December 2026 ----

test('a send that fails is logged in one line per kind of failure: the service, the status and the reason, nothing else', async () => {
  const net = fakeNet(url => {
    if (url.startsWith('https://api.push.apple.com/')) return Response.json({ reason: 'InternalServerError' }, { status: 500 });
    if (url.startsWith('https://fcm.')) return Response.json({ error: { code: 503, message: 'Unavailable for ' + url, status: 'UNAVAILABLE' } }, { status: 503 });
    return null;
  });
  const quiet = console.error, logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const { start, post, settle } = await setup(secrets());
    await start();
    await post([{ t: 'member', id: THEM, name: 'Kim' }, dev(YOU, 'i', itok('a')), dev(THEM, 'i', itok('c')), dev(YOU, 'a', atok('y'))]);
    await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub quiz', place: '12 Wattle Street', by: ME }]);
    await settle();
    assert.deepEqual(logged.sort(), ['push failed: apple 500 InternalServerError (2 times)', 'push failed: google 503 UNAVAILABLE']);
    // Nothing anyone typed, no address, no id.
    for (const word of [itok('a'), itok('c'), atok('y'), G, ME, YOU, THEM, P, 'Sam', 'Kim', 'Pub', 'Wattle', 'test-project']) {
      assert.ok(!logged.join('\n').includes(word), word);
    }
  } finally { net.restore(); console.error = quiet; }
});

test('no answer at all, or a reason that is not a plain word, is logged without what came back', async () => {
  const net = fakeNet(url => {
    if (url.startsWith('https://api.push.apple.com/')) throw new TypeError('fetch failed for ' + url);
    if (url.startsWith('https://fcm.')) return Response.json({ error: { status: 'Bad <b>' + url + '</b>' } }, { status: 500 });
    return null;
  });
  const quiet = console.error, logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const { start, post, settle } = await setup(secrets());
    await start();
    await post([dev(YOU, 'i', itok('a')), dev(YOU, 'a', atok('y'))]);
    await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: ME }]);
    await settle();
    assert.deepEqual(logged.sort(), ['push failed: apple no answer (could not connect, or the connection ended)', 'push failed: google 500 no reason given']);
  } finally { net.restore(); console.error = quiet; }
});

test('a key that is not a key at all is said so in plain words, and the group still says only whether keys are stored', async () => {
  const net = fakeNet();
  const quiet = console.error, logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const { start, post, settle, get } = await setup({ APNS_KEY: 'not a key', APNS_KEY_ID: 'BAD' + Date.now() });
    await start();
    await post([dev(YOU, 'i', itok('a'))]);
    for (const id of [P, Q, R]) { await post([{ t: 'plan', id, day: TUE, mins: 1140, text: 'Pub', by: ME }]); await settle(); }
    assert.deepEqual((await get()).body.push, { a: false, i: true });
    assert.deepEqual([...new Set(logged)], ['push failed: apple key not usable']);
    assert.equal(net.apple().length, 0);
  } finally { net.restore(); console.error = quiet; }
});

test('Apple refusing the key is logged, and the group still says only whether the keys are stored', async () => {
  const net = fakeNet(url => (url.startsWith('https://api.push.apple.com/') ? Response.json({ reason: 'InvalidProviderToken' }, { status: 403 }) : null));
  const quiet = console.error, logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const { start, post, settle, get } = await setup(secrets());
    await start();
    await post([dev(YOU, 'i', itok('a'))]);
    for (const id of [P, Q, R]) { await post([{ t: 'plan', id, day: TUE, mins: 1140, text: 'Pub', by: ME }]); await settle(); }
    assert.deepEqual((await get()).body.push, { a: true, i: true });
    assert.equal(logged.filter(m => m === 'push failed: apple 403 InvalidProviderToken').length, 3);
  } finally { net.restore(); console.error = quiet; }
});

// ---- people hidden on a phone, kept on its own row ----

const hideOf = (env, token) => env.DB.raw.prepare('SELECT hide FROM devices WHERE token = ?').get(token).hide;

test('a phone that has hidden a plan\'s maker is not sent it; shown again, it is', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle, env } = await setup(secrets());
    await start();
    await post([{ t: 'member', id: THEM, name: 'Kim' }, { ...dev(YOU, 'i', itok('a')), hide: [THEM] }, { ...dev(YOU, 'a', atok('a')), hide: [THEM] }]);
    assert.equal(hideOf(env, itok('a')), JSON.stringify([THEM]));
    await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Rude', by: THEM }]);
    await settle();
    // Nobody else to tell: nothing sent, and nothing counted against the allowance.
    assert.deepEqual([net.apple().length, net.fcm().length], [0, 0]);
    assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM pushes').get().n, 0);
    // Someone not hidden still reaches that phone.
    await post([{ t: 'plan', id: Q, day: TUE, mins: 1140, text: 'Pub', by: ME }]);
    await settle();
    assert.deepEqual([net.apple().length, net.fcm().length], [1, 1]);
    // Shown again: the empty list clears the row, and Kim's next plan arrives.
    await post([{ ...dev(YOU, 'i', itok('a')), hide: [] }, { ...dev(YOU, 'a', atok('a')), hide: [] }]);
    assert.equal(hideOf(env, itok('a')), null);
    await post([{ t: 'plan', id: R, day: TUE, mins: 1140, text: 'Quiz', by: THEM }]);
    await settle();
    assert.deepEqual([net.apple().length, net.fcm().length], [2, 2]);
    assert.ok(JSON.parse(net.apple()[1].init.body).aps.alert.title.startsWith('Kim'));
  } finally { net.restore(); }
});

test('a registration without a list leaves the list kept as it was; a list is checked and capped', async () => {
  const { start, post, env } = await setup();
  await start();
  await post([{ ...dev(YOU, 'i', itok('a')), hide: [THEM] }]);
  // An older app, or a renewal with no list: the hidden stay hidden (the safer way).
  const r = await post([dev(YOU, 'i', itok('a'))]);
  assert.equal(r.body.device, true);
  assert.equal(hideOf(env, itok('a')), JSON.stringify([THEM]));
  // Only real ids, once each, never the phone's own person, at most 40; anything else in place of a list is no list.
  const many = Array.from({ length: 60 }, (_, k) => String(k).padStart(22, 'x'));
  await post([{ ...dev(YOU, 'i', itok('a')), hide: [YOU, THEM, THEM, 'short', 7, null, ['x'], ...many] }]);
  const kept = JSON.parse(hideOf(env, itok('a')));
  assert.equal(kept.length, 40);
  assert.deepEqual(kept.slice(0, 2), [THEM, many[0]]);
  assert.ok(!kept.includes(YOU));
  await post([{ ...dev(YOU, 'i', itok('a')), hide: 'everyone' }]);
  assert.equal(JSON.parse(hideOf(env, itok('a'))).length, 40);
  // Taken back (New plans off): the row and its list go.
  await post([dev(YOU, 'i', itok('a'), false)]);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM devices').get().n, 0);
});

test('before migrate-5.sql (no hide column): addresses are still taken, plans still sent, nobody counts as hidden', async () => {
  const net = fakeNet();
  try {
    const { start, post, settle, env } = await setup(secrets());
    env.DB.raw.exec('ALTER TABLE devices DROP COLUMN hide');
    await start();
    const r = await post([{ t: 'member', id: THEM, name: 'Kim' }, { ...dev(YOU, 'i', itok('a')), hide: [THEM] }]);
    assert.equal(r.status, 200);
    assert.equal(r.body.device, true);
    await post([{ t: 'plan', id: P, day: TUE, mins: 1140, text: 'Pub', by: THEM }]);
    await settle();
    assert.equal(net.apple().length, 1);
    // Then the column is added, as migrate-5.sql does: lists are kept and used.
    env.DB.raw.exec(read('migrate-5.sql'));
    await post([{ ...dev(YOU, 'i', itok('a')), hide: [THEM] }]);
    await post([{ t: 'plan', id: Q, day: TUE, mins: 1140, text: 'Quiz', by: THEM }]);
    await settle();
    assert.equal(net.apple().length, 1);
    // A list that can't be read counts as nobody hidden.
    env.DB.raw.prepare('UPDATE devices SET hide = ?').run('not json');
    await post([{ t: 'plan', id: R, day: TUE, mins: 1140, text: 'Darts', by: THEM }]);
    await settle();
    assert.equal(net.apple().length, 2);
  } finally { net.restore(); }
});
