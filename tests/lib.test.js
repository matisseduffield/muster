// Muster's rules (web/lib.js), in Adelaide's time so the clock changes are real ones:
// summer time starts on Sunday 4 October 2026 and ends on Sunday 4 April 2027.
process.env.TZ = 'Australia/Adelaide';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../web/lib.js');

const at = (y, m, d, h = 12, min = 0) => new Date(y, m - 1, d, h, min);
const group = (names, eves = {}, plans2 = []) => ({
  group: { id: 'g', name: 'G', version: 1 },
  members: names.map(n => ({ id: n, name: n })),
  eves, plans2,
});

test('the zone the tests run in is the one they mean', () => {
  // 3 am on the night summer time starts does not exist: the clock goes 2 to 3.
  assert.equal(new Date(2026, 9, 4, 12).getTimezoneOffset(), -630);
  assert.equal(new Date(2026, 6, 4, 12).getTimezoneOffset(), -570);
});

test('which week it is: Monday to Sunday, turning over at 5 on Monday morning', () => {
  assert.equal(L.weekKey(at(2026, 11, 30)), '2026-11-30');      // Monday
  assert.equal(L.weekKey(at(2026, 12, 2)), '2026-11-30');       // Wednesday
  assert.equal(L.weekKey(at(2026, 12, 6, 23)), '2026-11-30');   // Sunday night
  assert.equal(L.weekKey(at(2026, 12, 7, 4, 59)), '2026-11-30'); // still Sunday evening
  assert.equal(L.weekKey(at(2026, 12, 7, 5)), '2026-12-07');
  // Across a year
  assert.equal(L.weekKey(at(2027, 1, 1)), '2026-12-28');
  assert.deepEqual(L.weekDays('2026-12-28'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
  // Across a month
  assert.deepEqual(L.weekDays('2027-03-29').slice(2, 5), ['2027-03-31', '2027-04-01', '2027-04-02']);
  // A leap day
  assert.equal(L.addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(L.weekKey(at(2028, 3, 1)), '2028-02-28');
});

test('weeks across the clock changes are still seven days', () => {
  // Summer time starts on Sunday 4 October 2026, at 2 am.
  assert.equal(L.weekKey(at(2026, 10, 4, 3, 30)), '2026-09-28');
  assert.equal(L.weekKey(at(2026, 10, 5, 6)), '2026-10-05');
  assert.equal(L.addDays('2026-10-03', 1), '2026-10-04');
  assert.equal(L.addDays('2026-10-04', 1), '2026-10-05');
  assert.equal(L.weeksApart('2026-09-28', '2026-10-05'), 1);
  assert.equal(L.dayOf('2026-10-04'), 6);
  // And ends on Sunday 4 April 2027, at 3 am.
  assert.equal(L.weekKey(at(2027, 4, 4, 2, 30)), '2027-03-29');
  assert.equal(L.addDays('2027-04-04', 1), '2027-04-05');
  assert.equal(L.weeksApart('2027-03-29', '2027-04-05'), 1);
  assert.equal(L.weeksApart('2026-09-28', '2027-04-05'), 27);
  // Before 5 am on the morning of a change, it is still the evening before.
  assert.equal(L.today(at(2026, 10, 4, 4)), '2026-10-03');
  assert.equal(L.today(at(2027, 4, 4, 4)), '2027-04-03');
});

test('today in a week, and evenings gone', () => {
  const w = '2026-11-30';
  assert.equal(L.todayIn(w, at(2026, 12, 2)), 2);
  assert.equal(L.todayIn(w, at(2026, 11, 29)), -1);
  assert.equal(L.todayIn(w, at(2026, 12, 8)), 7);
  assert.equal(L.isGone(w, 1, at(2026, 12, 2)), true);
  assert.equal(L.isGone(w, 2, at(2026, 12, 2)), false);
  // Today being Sunday: only Sunday is left
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].filter(d => !L.isGone(w, d, at(2026, 12, 6, 20))), [6]);
  // 1 am on Monday: still Sunday's evening
  assert.equal(L.todayIn(w, at(2026, 12, 7, 1)), 6);
});

test('week labels', () => {
  const now = at(2026, 12, 2);
  assert.equal(L.weekLabel('2026-11-30', now), 'This week');
  assert.equal(L.weekLabel('2026-12-07', now), 'Next week');
  assert.equal(L.weekLabel('2026-12-14', now), '14 to 20 Dec');
  assert.equal(L.weekLabel('2026-12-28', now), '28 Dec to 3 Jan');
  assert.equal(L.weekLabel('2027-01-25', now), '25 to 31 Jan');
  assert.equal(L.weekLabel('2027-03-29', now), '29 Mar to 4 Apr');
  // On Sunday, next week is still next week
  assert.equal(L.weekLabel('2026-12-07', at(2026, 12, 6, 22)), 'Next week');
});

test('times', () => {
  assert.equal(L.clock(840), '2:00 pm');
  assert.equal(L.clock(1140), '7:00 pm');
  assert.equal(L.clock(0), '12:00 am');
  assert.equal(L.clock(720), '12:00 pm');
  assert.equal(L.clock(570), '9:30 am');
  assert.equal(L.clock(1020, true), '5 pm');
  assert.equal(L.clock(1050, true), '5:30 pm');
  assert.equal(L.planWhen({ day: '2026-12-06', mins: 840 }), 'Sunday 6 December, 2:00 pm');
  assert.equal(L.dayWhen('2027-01-01'), 'Friday 1 January');
});

test('running late: the next four whole hours, never past 11 pm', () => {
  assert.deepEqual(L.lateTimes(840), [900, 960, 1020, 1080]);
  assert.deepEqual(L.lateTimes(1170), [1200, 1260, 1320, 1380]); // 7:30 pm: 8 to 11
  assert.deepEqual(L.lateTimes(1290), [1320, 1380]);             // 9:30 pm: 10 and 11
  assert.deepEqual(L.lateTimes(1380), []);
  assert.deepEqual(L.lateTimes(1410), []);
  assert.deepEqual(L.lateTimes(0), [60, 120, 180, 240]);
});

test('counts and the best night', () => {
  const w = '2026-11-30', wed = at(2026, 12, 2);
  const s = group(['a', 'b', 'c'], {
    a: { [w]: 'ff-f--f' },
    b: { [w]: 'f--fn-f' },
    c: { [w]: 'nf-n--f' },
  });
  assert.deepEqual(L.counts(s, w), [2, 2, 0, 2, 0, 0, 3]);
  assert.deepEqual(L.freeOn(s, w, 3).map(m => m.id), ['a', 'b']);
  // Monday and Tuesday have gone; Sunday has everyone.
  assert.deepEqual(L.summary(s, w, wed), { kind: 'best', d: 6, f: 3, n: 3, all: true });
  // A tie goes to the earliest evening still to come.
  s.eves.c[w] = 'nf-n--n';
  assert.deepEqual(L.summary(s, w, wed), { kind: 'best', d: 3, f: 2, n: 3, all: false });
  // Gone evenings never win, however many were free.
  s.eves = { a: { [w]: 'ff-----' }, b: { [w]: 'ff-----' }, c: { [w]: 'f--f---' } };
  assert.deepEqual(L.summary(s, w, wed), { kind: 'best', d: 3, f: 1, n: 3, all: false });
  // Today being Sunday
  s.eves.a[w] = 'fffffff';
  assert.deepEqual(L.summary(s, w, at(2026, 12, 6, 19)), { kind: 'best', d: 6, f: 1, n: 3, all: false });
});

test('weeks with nothing to show', () => {
  const w = '2026-11-30', wed = at(2026, 12, 2);
  assert.deepEqual(L.summary(group([]), w, wed), { kind: 'alone', n: 0 });
  assert.deepEqual(L.summary(group(['a'], { a: { [w]: 'fffffff' } }), w, wed), { kind: 'alone', n: 1 });
  assert.deepEqual(L.summary(group(['a', 'b']), w, wed), { kind: 'none', n: 2 });
  assert.deepEqual(L.summary(group(['a', 'b'], { a: { [w]: 'nnnnnnn' } }), w, wed), { kind: 'nobody', n: 2, said: 1 });
  // Free only on evenings that have gone
  assert.equal(L.summary(group(['a', 'b'], { a: { [w]: 'ff-----' } }), w, wed).kind, 'nobody');
  // A week that has gone altogether
  assert.deepEqual(L.summary(group(['a', 'b'], { a: { [w]: 'fffffff' } }), w, at(2026, 12, 8)), { kind: 'over', n: 2 });
  // Answers for another week say nothing about this one
  assert.equal(L.summary(group(['a', 'b'], { a: { '2026-12-07': 'fffffff' } }), w, wed).kind, 'none');
});

test('what the group comes to, in words', () => {
  assert.equal(L.freeSay(7, 7), "everyone's free");
  assert.equal(L.freeSay(5, 7), '5 of 7 are free');
  assert.equal(L.freeSay(1, 7), '1 of 7 is free');
  assert.equal(L.freeSay(0, 7), "nobody's free");
  assert.equal(L.freeSay(1, 1), "you're free");
});

test('the greens, and the ink on them', () => {
  assert.deepEqual(L.heat(0, 7), { a: 0, dark: false });
  assert.deepEqual(L.heat(7, 7), { a: 1, dark: true });
  assert.deepEqual(L.heat(1, 7), { a: 0.17, dark: false });
  assert.deepEqual(L.heat(3, 7), { a: 0.37, dark: false });
  assert.deepEqual(L.heat(5, 7), { a: 0.66, dark: true });
  assert.deepEqual(L.heat(6, 7), { a: 0.82, dark: true });
  // Nothing stops between .44 and .66, where neither ink reads well.
  for (let n = 1; n <= 40; n++) for (let f = 1; f <= n; f++) {
    const h = L.heat(f, n);
    assert.ok(h.a <= 0.44 || h.a >= 0.66, `${f} of ${n}: ${h.a}`);
    assert.equal(h.dark, h.a >= 0.66);
  }
});

test('a week\'s plans: still to come, soonest first', () => {
  const w = '2026-11-30';
  const s = group(['a'], {}, [
    { id: 'p1', day: '2026-12-06', mins: 840, at: 1 },
    { id: 'p2', day: '2026-12-03', mins: 1140, at: 2 },
    { id: 'p3', day: '2026-12-03', mins: 1080, at: 3 },
    { id: 'p4', day: '2026-12-01', mins: 1140, at: 4 },  // gone
    { id: 'p5', day: '2026-12-07', mins: 1140, at: 5 },  // next week
    { id: 'p6', day: '2026-12-02', mins: 600, at: 6 },   // today, earlier on: still shown
  ]);
  assert.deepEqual(L.plansIn(s, w, at(2026, 12, 2, 20)).map(p => p.id), ['p6', 'p3', 'p2', 'p1']);
  assert.deepEqual(L.plansIn(s, '2026-12-07', at(2026, 12, 2)).map(p => p.id), ['p5']);
  assert.deepEqual(L.plansIn(group([]), w, at(2026, 12, 2)), []);
});

test('coming up: the first plans after a week, soonest first', () => {
  const s = group(['a'], {}, [
    { id: 'p1', day: '2026-12-06', mins: 840, at: 1 },   // this week
    { id: 'p2', day: '2027-01-15', mins: 1140, at: 2 },
    { id: 'p3', day: '2026-12-08', mins: 1140, at: 3 },
    { id: 'p4', day: '2026-12-08', mins: 1080, at: 4 },
    { id: 'p5', day: '2026-12-20', mins: 1140, at: 5 },
  ]);
  assert.deepEqual(L.plansAfter(s, '2026-11-30').map(p => p.id), ['p4', 'p3', 'p5']);
  assert.deepEqual(L.plansAfter(s, '2026-11-30', 9).map(p => p.id), ['p4', 'p3', 'p5', 'p2']);
  assert.deepEqual(L.plansAfter(s, '2026-12-14').map(p => p.id), ['p2']);
  assert.deepEqual(L.plansAfter(group([]), '2026-11-30'), []);
});

test('replies, in the group\'s order', () => {
  const s = group(['a', 'b', 'c', 'd']);
  const r = L.replies(s, { rsvp: { c: 'in', a: 'in', b: 'out', z: 'in' } });
  assert.deepEqual(r.in.map(m => m.id), ['a', 'c']);
  assert.deepEqual(r.out.map(m => m.id), ['b']);
  assert.deepEqual(r.maybe, []);
});

test('a plan\'s times, for the calendar', () => {
  const t = L.planTimes({ day: '2026-12-06', mins: 840 });
  assert.equal(t.start.getTime(), at(2026, 12, 6, 14).getTime());
  assert.equal(t.end.getTime(), at(2026, 12, 6, 17).getTime());
  // Late on the night summer time ends: three real hours on.
  const u = L.planTimes({ day: '2027-04-03', mins: 1380 });
  assert.equal(u.end.getTime() - u.start.getTime(), 3 * 3600e3);
  const ics = L.planIcs({ id: 'x', day: '2026-12-06', mins: 840, text: 'BBQ, at Tom\'s', place: '12 Wattle St' }, 'Bring a plate', new Date(Date.UTC(2026, 10, 30)));
  assert.match(ics, /DTSTART:20261206T140000\r\n/);
  assert.match(ics, /DTEND:20261206T170000\r\n/);
  assert.match(ics, /SUMMARY:BBQ\\, at Tom's\r\n/);
  assert.match(ics, /LOCATION:12 Wattle St\r\n/);
  assert.doesNotMatch(L.planIcs({ id: 'x', day: '2026-12-06', mins: 840, text: 'a', place: '' }, '', new Date()), /LOCATION/);
});

test('changes, as the server makes them', () => {
  const w = '2026-11-30';
  const s = group(['a', 'b']);
  delete s.eves; delete s.plans2; // a copy kept by an older version of the page
  L.applyOp(s, { t: 'eve', m: 'a', w, d: 3, v: 'f' });
  assert.equal(s.eves.a[w], '---f---');
  L.applyOp(s, { t: 'eve', m: 'a', w, d: 3, v: 'n' });
  L.applyOp(s, { t: 'eve', m: 'a', w, d: 0, v: 'f' });
  assert.equal(L.eves(s, 'a', w), 'f--n---');
  assert.equal(L.answered(s, 'a', w), true);
  assert.equal(L.answered(s, 'b', w), false);
  // Someone not in the group changes nothing
  L.applyOp(s, { t: 'eve', m: 'zz', w, d: 0, v: 'f' });
  assert.equal(s.eves.zz, undefined);
  L.applyOp(s, { t: 'member', id: 'c', name: 'Cat' });
  L.applyOp(s, { t: 'member', id: 'c', name: 'Caitlin' });
  assert.equal(L.member(s, 'c').name, 'Caitlin');
  L.applyOp(s, { t: 'group', name: 'New' });
  assert.equal(s.group.name, 'New');

  L.applyOp(s, { t: 'plan', id: 'p', by: 'a', text: 'Pub', day: '2026-12-03', mins: 1140, place: '', note: '' });
  assert.equal(s.plans2.length, 1);
  L.applyOp(s, { t: 'rsvp', p: 'p', m: 'a', v: 'in', late: 1260 });
  L.applyOp(s, { t: 'rsvp', p: 'p', m: 'b', v: 'maybe', late: 1260 });
  assert.deepEqual(s.plans2[0].rsvp, { a: 'in', b: 'maybe' });
  assert.deepEqual(s.plans2[0].late, { a: 1260 });
  // Answering again without a time is on time
  L.applyOp(s, { t: 'rsvp', p: 'p', m: 'a', v: 'in' });
  assert.deepEqual(s.plans2[0].late, {});
  L.applyOp(s, { t: 'rsvp', p: 'p', m: 'a', v: 'in', late: 1260 });
  L.applyOp(s, { t: 'rsvp', p: 'p', m: 'a', v: '' });
  assert.deepEqual(s.plans2[0].rsvp, { b: 'maybe' });
  assert.deepEqual(s.plans2[0].late, {});
  // Editing keeps the answers
  L.applyOp(s, { t: 'plan', id: 'p', by: 'a', text: 'Pub quiz', day: '2026-12-04', mins: 1170, place: 'The Exeter', note: '' });
  assert.equal(s.plans2.length, 1);
  assert.deepEqual([s.plans2[0].text, s.plans2[0].day, s.plans2[0].mins, s.plans2[0].place], ['Pub quiz', '2026-12-04', 1170, 'The Exeter']);
  assert.deepEqual(s.plans2[0].rsvp, { b: 'maybe' });
  // Someone removed takes their evenings and answers with them
  L.applyOp(s, { t: 'rsvp', p: 'p', m: 'a', v: 'in', late: 1260 });
  L.applyOp(s, { t: 'member', id: 'a', removed: true });
  assert.equal(s.eves.a, undefined);
  assert.deepEqual(s.plans2[0].rsvp, { b: 'maybe' });
  assert.deepEqual(s.plans2[0].late, {});
  L.applyOp(s, { t: 'plan', id: 'p', deleted: true });
  assert.deepEqual(s.plans2, []);
  // Older kinds of change, still queued from before, are left to the server
  assert.doesNotThrow(() => L.applyOp(s, { t: 'mark', m: 'b', w: '2026-12-04', i: 0, v: 'f' }));
  assert.doesNotThrow(() => L.applyOp(s, { t: 'plan', id: 'q', w: '2026-12-04', i: 0, text: 'Old', by: 'b' }));
  assert.deepEqual(s.plans2, []);
});

test('New plans works only where the app takes pushes and the server can send that kind; not knowing is not no', () => {
  assert.equal(L.pushKind('a', { a: true, i: false }), 'a');
  assert.equal(L.pushKind('i', { a: false, i: true }), 'i');
  // The app hasn't said yet: unknown (null), which is not false.
  assert.equal(L.pushKind(null, { a: true, i: true }), null);
  assert.equal(L.pushKind(undefined, { a: true, i: true }), null);
  // The server can't send to this kind (no key stored yet), is older and says nothing, or hasn't been heard.
  assert.equal(L.pushKind('a', { a: false, i: true }), false);
  assert.equal(L.pushKind('i', { old: true }), false);
  assert.equal(L.pushKind('i', null), false);
  assert.equal(L.pushKind('i', { i: 'yes' }), false);
  // The app can't take pushes (no Firebase, no Play services, Apple said no).
  assert.equal(L.pushKind(false, { a: true, i: true }), false);
  assert.equal(L.pushKind('x', { x: true }), false);
  // What a group says about pushes; a server too old to say.
  assert.deepEqual(L.serverPush({ push: { a: true, i: false } }), { a: true, i: false });
  assert.deepEqual(L.serverPush({ push: { a: 1, i: 'yes' } }), { a: false, i: false });
  assert.deepEqual(L.serverPush({ group: {} }), { old: true });
  assert.deepEqual(L.serverPush(null), { old: true });
});

test('a group is asked for with a tag naming its version and what the server can push', () => {
  assert.equal(L.groupTag(7, { a: true, i: true }), '"7-ai"');
  assert.equal(L.groupTag(7, { a: true, i: false }), '"7-a"');
  assert.equal(L.groupTag(7, { a: false, i: true }), '"7-i"');
  assert.equal(L.groupTag(7, { a: false, i: false }), '"7-0"');
  assert.equal(L.groupTag(7, { a: false, i: false }, true), '"7-0"');
  // Nothing heard from the server yet: no tag, so the whole group (and its push) comes back.
  assert.equal(L.groupTag(7, null), null);
  // A group the server doesn't have yet.
  assert.equal(L.groupTag(0, { a: true, i: true }), null);
  // A server too old to say: the plain version, as before; once each time the app is in front, no tag.
  assert.equal(L.groupTag(7, { old: true }), '"7"');
  assert.equal(L.groupTag(7, { old: true }, true), null);
});

test('a group gets the address only once the server has me in it and no joining is waiting', () => {
  const cache = (seen, queue = [], version = 3) => ({ state: { group: { version }, seen }, queue });
  assert.equal(L.deviceReady(cache(['m1', 'm2']), 'm1'), true);
  assert.equal(L.deviceReady(cache(['m1'], [{ t: 'eve' }]), 'm1'), true);
  assert.equal(L.deviceReady(cache(['m2']), 'm1'), false);
  assert.equal(L.deviceReady(cache(['m1'], [{ t: 'member', id: 'm1', name: 'A' }]), 'm1'), false);
  assert.equal(L.deviceReady(cache(['m1'], [], 0), 'm1'), false);
  assert.equal(L.deviceReady({ state: { group: { version: 3 } }, queue: [] }, 'm1'), false);
  assert.equal(L.deviceReady(null, 'm1'), false);
  assert.equal(L.deviceReady(cache(['m1']), null), false);
});

test('New plans: the address goes to each group on its own, counts only when the server applied it, and is taken back when off', () => {
  const day = 864e5, t0 = Date.UTC(2026, 11, 1), tok = { kind: 'a', token: 'tok-1', live: true }, yes = { device: true };
  const groups = [{ id: 'g1', me: 'm1', ready: true }, { id: 'g2', me: 'm2', ready: true }];
  const on = (g, m, token = 'tok-1', kind = 'a', hide = []) => ({ g, op: { t: 'device', m, kind, token, on: true, hide } });
  const off = (g, m, token = 'tok-1') => ({ g, op: { t: 'device', m, kind: 'a', token, on: false } });
  // Off, never sent: nothing.
  assert.deepEqual(L.deviceOps(null, groups, false, tok, t0), { ops: [], rec: { sent: {} } });
  // On, but the app hasn't said its address (or never will), or has let it go: nothing.
  assert.deepEqual(L.deviceOps(null, groups, true, null, t0).ops, []);
  assert.deepEqual(L.deviceOps(null, groups, true, { ...tok, live: false }, t0).ops, []);
  // On with an address: one op for each group, with me in that group.
  let r = L.deviceOps(null, groups, true, tok, t0);
  assert.deepEqual(r.ops, [on('g1', 'm1'), on('g2', 'm2')]);
  assert.deepEqual(r.rec, { sent: {} });
  // Only an answer saying it was applied counts. A 200 without it (an older server,
  // or one that ignored the op) or with device: false is not yet.
  assert.deepEqual(L.deviceDone(r.rec, 'g1', r.ops[0].op, { group: {} }, t0), { sent: {} });
  assert.deepEqual(L.deviceDone(r.rec, 'g1', r.ops[0].op, { device: false }, t0), { sent: {} });
  assert.deepEqual(L.deviceDone(r.rec, 'g1', r.ops[0].op, null, t0), { sent: {} });
  assert.deepEqual(L.deviceOps(r.rec, groups, true, tok, t0 + 1000).ops, r.ops);
  // g1 applied; g2 not: only g2 goes again.
  let rec = L.deviceDone(r.rec, 'g1', r.ops[0].op, yes, t0);
  assert.deepEqual(rec, { sent: { g1: { m: 'm1', kind: 'a', token: 'tok-1', at: t0, h: '' } } });
  assert.deepEqual(L.deviceOps(rec, groups, true, tok, t0 + day).ops, [on('g2', 'm2')]);
  rec = L.deviceDone(rec, 'g2', r.ops[1].op, yes, t0);
  // Nothing new: nothing sent, and nothing changed.
  assert.deepEqual(L.deviceOps(rec, groups, true, tok, t0 + 13 * day), { ops: [], rec });
  // 14 days on, or a clock set back: sent again.
  assert.equal(L.deviceOps(rec, groups, true, tok, t0 + 14 * day).ops.length, 2);
  assert.equal(L.deviceOps(rec, groups, true, tok, t0 - day).ops.length, 2);
  // A new group, or a new me in a group: only that one.
  assert.deepEqual(L.deviceOps(rec, [...groups, { id: 'g3', me: 'm3', ready: true }], true, tok, t0 + day).ops, [on('g3', 'm3')]);
  assert.deepEqual(L.deviceOps(rec, [{ id: 'g1', me: 'mX', ready: true }, groups[1]], true, tok, t0 + day).ops, [on('g1', 'mX')]);
  // A group not ready (not on the server yet, or me not in it yet): it waits.
  assert.deepEqual(L.deviceOps(rec, [...groups, { id: 'g4', me: 'm4', ready: false }], true, tok, t0 + day).ops, []);
  // A different address than the one recorded (a backup restored onto another phone):
  // what was recorded is dropped without telling the server, and the new one registered.
  r = L.deviceOps(rec, groups, true, { kind: 'a', token: 'tok-2', live: true }, t0 + day);
  assert.deepEqual(r.ops, [on('g1', 'm1', 'tok-2'), on('g2', 'm2', 'tok-2')]);
  assert.deepEqual(r.rec, { sent: {} });
  // ...even when switched off: the old phone's address is never taken back from here.
  assert.deepEqual(L.deviceOps(rec, groups, false, { kind: 'a', token: 'tok-2', live: false }, t0 + day), { ops: [], rec: { sent: {} } });
  // A group left: forgotten here, nothing sent for it (the server drops it).
  r = L.deviceOps(rec, [groups[1]], true, tok, t0 + day);
  assert.deepEqual(r.ops, []);
  assert.deepEqual(Object.keys(r.rec.sent), ['g2']);
  // Off: every group the address went to is told, as the member it was sent as, open or not,
  // with the address let go of or not yet heard again.
  r = L.deviceOps(rec, [...groups, { id: 'g9', me: 'm9', ready: true }], false, { ...tok, live: false }, t0 + day);
  assert.deepEqual(r.ops, [off('g1', 'm1'), off('g2', 'm2')]);
  assert.deepEqual(L.deviceOps(rec, groups, false, null, t0 + day).ops, [off('g1', 'm1'), off('g2', 'm2')]);
  // ...and keeps being told until the server has applied it: only g1 did.
  rec = L.deviceDone(rec, 'g1', r.ops[0].op, yes, t0 + day);
  rec = L.deviceDone(rec, 'g2', r.ops[1].op, { group: {} }, t0 + day);
  assert.deepEqual(L.deviceOps(rec, groups, false, null, t0 + 2 * day).ops, [off('g2', 'm2')]);
  rec = L.deviceDone(rec, 'g2', off('g2', 'm2').op, yes, t0 + 2 * day);
  assert.deepEqual(rec, { sent: {} });
  // A late answer about an older address never wipes out a newer one.
  const newer = { sent: { g1: { m: 'm1', kind: 'a', token: 'tok-2', at: t0 } } };
  assert.deepEqual(L.deviceDone(newer, 'g1', off('g1', 'm1').op, yes, t0), newer);
  // The server says the group is gone: forgotten.
  assert.deepEqual(L.deviceDone(newer, 'g1', null, null, t0), { sent: {} });
  // A group without me in it never gets an address.
  assert.deepEqual(L.deviceOps(null, [{ id: 'g1', me: null, ready: true }], true, tok, t0).ops, []);
});

test('New plans: the people hidden in a group go with the address, and a change to them sends it again', () => {
  const t0 = Date.UTC(2026, 11, 1), tok = { kind: 'i', token: 'ab', live: true }, yes = { device: true };
  const g = hide => [{ id: 'g1', me: 'm1', ready: true, hide }];
  // Never me, once each, at most 40.
  let r = L.deviceOps(null, g(['h1', 'm1', 'h1', 'h2']), true, tok, t0);
  assert.deepEqual(r.ops[0].op.hide, ['h1', 'h2']);
  assert.equal(L.deviceOps(null, g(Array.from({ length: 50 }, (_, k) => 'x' + k)), true, tok, t0).ops[0].op.hide.length, 40);
  let rec = L.deviceDone(r.rec, 'g1', r.ops[0].op, yes, t0);
  assert.equal(rec.sent.g1.h, 'h1,h2');
  // Unchanged: nothing sent.
  assert.deepEqual(L.deviceOps(rec, g(['h1', 'h2']), true, tok, t0 + 1000).ops, []);
  // Someone shown again, or hidden: sent at once with the new list.
  assert.deepEqual(L.deviceOps(rec, g(['h1']), true, tok, t0 + 1000).ops[0].op.hide, ['h1']);
  assert.deepEqual(L.deviceOps(rec, g([]), true, tok, t0 + 1000).ops[0].op.hide, []);
  // An address recorded before lists went with it, nobody hidden: not sent again for that.
  rec = { sent: { g1: { m: 'm1', kind: 'i', token: 'ab', at: t0 } } };
  assert.deepEqual(L.deviceOps(rec, g([]), true, tok, t0 + 1000).ops, []);
  assert.deepEqual(L.deviceOps(rec, g(['h1']), true, tok, t0 + 1000).ops[0].op.hide, ['h1']);
});

test('the list the Android app looks in: up to 20 groups, the newest 100 plans each', () => {
  assert.deepEqual(L.watchList([]), []);
  const plans = Array.from({ length: 130 }, (_, i) => ({ id: 'p' + i }));
  const rows = Array.from({ length: 25 }, (_, i) => ({ id: 'g' + i, me: 'm' + i, plans: i ? [] : plans }));
  rows.splice(1, 0, { id: 'gx', me: null, plans });
  const list = L.watchList(rows);
  assert.equal(list.length, 20);
  assert.equal(list[0].seen.length, 100);
  assert.equal(list[0].seen[0], 'p30');
  assert.equal(list[0].seen[99], 'p129');
  assert.deepEqual(list[1], { id: 'g1', me: 'm1', seen: [], hide: [], plans: [] });
  // No copy of a group yet: no plans known.
  assert.deepEqual(L.watchList([{ id: 'g', me: 'm', plans: null }]), [{ id: 'g', me: 'm', seen: [], hide: [], plans: [] }]);
  // People hidden in a group go with it, so their plans never notify; never me.
  assert.deepEqual(L.watchList([{ id: 'g', me: 'm', plans: [], hidden: ['a', 'm', 'b'] }])[0].hide, ['a', 'b']);
});

test('the list also holds the plans to come as they stand, so the Android app can tell a change', () => {
  const now = at(2026, 12, 11, 15);
  const plans = [
    { id: 'late', day: '2026-12-19', mins: 1140, text: 'Later', by: 'a', rsvp: {} },
    { id: 'gone', day: '2026-12-10', mins: 1140, text: 'Yesterday', by: 'a', rsvp: {} },
    { id: 'soon', day: '2026-12-11', mins: 1170, text: 'Tonight', place: 'The Crown', by: 'a', rsvp: { m: 'out' } },
    { id: 'hid', day: '2026-12-12', mins: 600, text: 'Hidden', by: 'h', rsvp: {} },
  ];
  const [g] = L.watchList([{ id: 'g', me: 'm', plans, hidden: ['h'] }], now);
  assert.deepEqual(g.plans, [
    { id: 'soon', day: '2026-12-11', mins: 1170, place: 'The Crown', text: 'Tonight', by: 'a', out: true },
    { id: 'late', day: '2026-12-19', mins: 1140, place: '', text: 'Later', by: 'a', out: false },
  ]);
  assert.equal(g.seen.length, 4);
  // The soonest 30.
  const many = Array.from({ length: 40 }, (_, i) => ({ id: 'p' + i, day: L.addDays('2026-12-11', 40 - i), mins: 600, text: 'P', by: 'a' }));
  const kept = L.watchList([{ id: 'g', me: 'm', plans: many }], now)[0].plans;
  assert.equal(kept.length, 30);
  assert.equal(kept[0].id, 'p39');
  // Until 5 in the morning it is still yesterday evening: last night's plan is still to come.
  assert.equal(L.watchList([{ id: 'g', me: 'm', plans }], at(2026, 12, 11, 4))[0].plans[0].id, 'gone');
});

test('a reminder on the day of a plan: 9 in the morning, or two hours before an early one', () => {
  const when = (day, mins) => new Date(L.remindAt({ day, mins }));
  assert.deepEqual(when('2026-12-12', 1140), at(2026, 12, 12, 9));
  assert.deepEqual(when('2026-12-12', 660), at(2026, 12, 12, 9));
  assert.deepEqual(when('2026-12-12', 659), at(2026, 12, 12, 8, 59));
  assert.deepEqual(when('2026-12-12', 420), at(2026, 12, 12, 5));
  assert.deepEqual(when('2026-12-12', 60), at(2026, 12, 12, 0));
  // The day the clocks go forward (2 am becomes 3 am) is still 9 that morning.
  assert.deepEqual(when('2026-10-04', 1140), at(2026, 10, 4, 9));

  const now = at(2026, 12, 11, 15);
  const state = (plans2, names = ['m', 'a', 'h']) => group(names, {}, plans2);
  const g1 = { id: 'G1', me: 'm', hidden: ['h'], state: state([
    { id: 'p1', day: '2026-12-13', mins: 1140, text: 'Dinner', place: "Nonna's", by: 'a', rsvp: { m: 'in' } },
    { id: 'p2', day: '2026-12-12', mins: 600, text: 'Run', place: '', by: 'm', rsvp: {} },
    { id: 'p3', day: '2026-12-12', mins: 1200, text: 'Not for me', by: 'a', rsvp: { m: 'out' } },
    { id: 'p4', day: '2026-12-12', mins: 1200, text: 'Hidden', by: 'h', rsvp: {} },
    // Today's: its morning has gone, so nothing.
    { id: 'p5', day: '2026-12-11', mins: 1200, text: 'Tonight', by: 'a', rsvp: { m: 'in' } },
    { id: 'p6', day: '2026-12-14', mins: 1230, text: 'Maybe', place: 'Pub', by: 'a', rsvp: { m: 'maybe' } },
  ]) };
  const g2 = { id: 'G2', me: 'x', state: state([{ id: 'q1', day: '2026-12-12', mins: 1140, text: 'Other group', by: 'a', rsvp: {} }], ['x', 'a']) };
  assert.deepEqual(L.planReminders([g1, g2, { id: 'G3', me: 'm', state: null }, { id: 'G4', me: null, state: state([]) }], now), [
    { id: 'plan-p2', at: at(2026, 12, 12, 8).getTime(), title: 'Run', body: 'Today at 10 am. Can you make it?', open: '/g/G1', plan: 'p2' },
    { id: 'plan-q1', at: at(2026, 12, 12, 9).getTime(), title: 'Other group', body: 'Today at 7 pm. Can you make it?', open: '/g/G2', plan: 'q1' },
    { id: 'plan-p1', at: at(2026, 12, 13, 9).getTime(), title: 'Dinner', body: "Today at 7 pm, Nonna's", open: '/g/G1', plan: 'p1' },
    { id: 'plan-p6', at: at(2026, 12, 14, 9).getTime(), title: 'Maybe', body: 'Today at 8:30 pm, Pub', open: '/g/G1', plan: 'p6' },
  ]);
  // Before 9 on the day it is still to come; and only the soonest few are kept.
  assert.equal(L.planReminders([g1], at(2026, 12, 11, 8))[0].id, 'plan-p5');
  assert.equal(L.planReminders([g1, g2], now, 2).length, 2);
});

test('the New plans card is there wherever the app takes pushes, whatever the server says', () => {
  // The app takes pushes and the server can send that kind: it can be turned on.
  assert.equal(L.plansCard('i', { a: false, i: true }), 'ready');
  assert.equal(L.plansCard('a', { a: true, i: false }), 'ready');
  // The server can't send right now, is too old to say, or hasn't been heard: still there, unable.
  assert.equal(L.plansCard('i', { a: true, i: false }), 'unable');
  assert.equal(L.plansCard('i', { old: true }), 'unable');
  assert.equal(L.plansCard('i', null), 'unable');
  assert.equal(L.plansCard('a', { a: false, i: true }), 'unable');
  // The phone was refused an address: still there, unable.
  assert.equal(L.plansCard('i', { a: true, i: true }, true), 'unable');
  // No card where pushes can't arrive at all (a browser), or before the app has said.
  assert.equal(L.plansCard(false, { a: true, i: true }), null);
  assert.equal(L.plansCard(null, { a: true, i: true }), null);
  assert.equal(L.plansCard(undefined, { a: true, i: true }), null);
  // Turning it on still needs both.
  assert.equal(L.pushKind('i', { a: true, i: false }), false);
});

test('people hidden on this phone: their names, evenings, plans and answers are out of what shows', () => {
  const s = {
    group: { id: 'g', name: 'Crew', version: 3 },
    members: [{ id: 'me', name: 'Sam' }, { id: 'h', name: 'Hal' }, { id: 'k', name: 'Kim' }],
    eves: { me: { '2026-12-07': 'f------' }, h: { '2026-12-07': 'f------' }, k: { '2026-12-07': 'n------' } },
    plans2: [
      { id: 'p1', by: 'h', day: '2026-12-08', mins: 1140, text: 'Rude', rsvp: { h: 'in' }, late: {} },
      { id: 'p2', by: 'k', day: '2026-12-09', mins: 1140, text: 'Pub', rsvp: { k: 'in', h: 'maybe', me: 'in' }, late: { h: 1200, me: 1260 } },
    ],
    seen: ['me', 'h', 'k'],
  };
  const before = JSON.stringify(s);
  const v = L.withoutHidden(s, ['h'], 'me');
  assert.deepEqual(v.members.map(m => m.id), ['me', 'k']);
  assert.deepEqual(Object.keys(v.eves), ['me', 'k']);
  assert.deepEqual(v.plans2.map(p => p.id), ['p2']);
  assert.deepEqual(v.plans2[0].rsvp, { k: 'in', me: 'in' });
  assert.deepEqual(v.plans2[0].late, { me: 1260 });
  assert.deepEqual(L.counts(v, '2026-12-07'), [1, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(v.group, s.group);
  // What is kept and sent is never changed.
  assert.equal(JSON.stringify(s), before);
  // Nobody hidden, or only me (which can't be): the group as it is.
  assert.equal(L.withoutHidden(s, [], 'me'), s);
  assert.equal(L.withoutHidden(s, ['me'], 'me'), s);
  assert.equal(L.withoutHidden(s, null, 'me'), s);
  assert.equal(L.withoutHidden(null, ['h'], 'me'), null);
  // Someone hidden who has since left changes nothing.
  assert.deepEqual(L.withoutHidden(s, ['gone'], 'me').members.length, 3);
});

test('notifications are asked about once, only where New plans can work, over a group with nothing open on it', () => {
  const base = { asked: false, push: true, board: true, busy: false, remind: false, plans: false };
  assert.equal(L.askNotices(base), true);
  assert.equal(L.askNotices({ ...base, asked: true }), false);
  assert.equal(L.askNotices({ ...base, board: false }), false);
  assert.equal(L.askNotices({ ...base, busy: true }), false);
  // New plans can't work here yet (the app or the server says no): not asked, and so still
  // to be asked the first time it can.
  assert.equal(L.askNotices({ ...base, push: false }), false);
  assert.equal(L.askNotices({ ...base, push: undefined }), false);
  // The reminder already on: still asked, for New plans.
  assert.equal(L.askNotices({ ...base, remind: true }), true);
  assert.equal(L.askNotices({ ...base, plans: true }), true);
  assert.equal(L.askNotices({ ...base, remind: true, plans: true }), false);
});

test('a new plan\'s notification words, which the Android app writes the same way', () => {
  // The server's words: dayWhen, " at ", the short clock. app/src/test holds Kotlin to these same lines.
  const when = (day, mins) => `${L.dayWhen(day)} at ${L.clock(mins, true)}`;
  assert.equal(when('2026-12-11', 1140), 'Friday 11 December at 7 pm');
  assert.equal(when('2026-12-05', 1170), 'Saturday 5 December at 7:30 pm');
  assert.equal(when('2027-01-01', 720), 'Friday 1 January at 12 pm');
  assert.equal(when('2026-12-07', 0), 'Monday 7 December at 12 am');
  assert.equal(when('2026-12-06', 5), 'Sunday 6 December at 12:05 am');
});

test('a broken or missing week of evenings reads as no answers', () => {
  const s = group(['a'], { a: { '2026-11-30': 'ff' } });
  assert.equal(L.eves(s, 'a', '2026-11-30'), '-------');
  assert.equal(L.eves(group(['a']), 'a', '2026-11-30'), '-------');
});

test('the weekends older apps still use, for the server tests', () => {
  assert.deepEqual(L.weeks(at(2026, 11, 30), 2), ['2026-12-04', '2026-12-11']);
  assert.deepEqual(L.weeks(at(2026, 12, 6, 23), 1), ['2026-12-04']);
  assert.deepEqual(L.weeks(at(2026, 12, 7, 4), 1), ['2026-12-04']);
  assert.deepEqual(L.weeks(at(2026, 12, 24), 3), ['2026-12-25', '2027-01-01', '2027-01-08']);
});

test('with the keyboard up, the question and its field are scrolled into the part left above it', () => {
  // A 568-point screen with 260 points of keyboard: 308 left, 20 of them under the clock.
  assert.equal(L.liftBy(240, 410, 20, 292), 118);   // covered: the field's foot comes to sit on the keyboard
  assert.equal(L.liftBy(60, 230, 20, 292), 0);      // in sight: nothing moves
  assert.equal(L.liftBy(-40, 130, 20, 292), -60);   // scrolled past: back down until the question shows
  assert.equal(L.liftBy(100, 400, 20, 160), 240);   // too tall to fit (landscape, large text): the field wins
  assert.equal(L.liftBy(240.4, 410.6, 20, 292), 119); // whole pixels
  assert.equal(L.liftBy(60, 230, 0, 800), 0);        // no keyboard: unchanged
});

// ---- the invite's QR code ----
test('qr: an invite link becomes a 29-square code with its three finders, the same every time', () => {
  const m = L.qr('https://muster.teloone.au/j/VPMQ');
  assert.equal(m.length, 29);
  assert.ok(m.every(r => r.length === 29));
  // A finder in three corners: a dark ring, a light ring, a dark middle of three by three.
  for (const [x0, y0] of [[0, 0], [22, 0], [0, 22]]) {
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      const d = Math.max(Math.abs(x - 3), Math.abs(y - 3));
      assert.equal(m[y0 + y][x0 + x], d !== 2, `finder at ${x0},${y0}`);
    }
  }
  // Checked once with a QR reader (jsQR) to read back as the link; held to that here.
  const bits = m.map(r => r.map(b => (b ? 1 : 0)).join('')).join('\n');
  assert.equal(require('node:crypto').createHash('sha256').update(bits).digest('hex').slice(0, 16), 'b6b4bf4fd371d528');
  // Short links use the smallest code that holds them; too long is refused.
  assert.equal(L.qr('a').length, 21);
  assert.throws(() => L.qr('x'.repeat(200)));
});
