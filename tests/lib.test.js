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
