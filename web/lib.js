// Muster's rules, apart from the page: which week is which, who is free which
// evening, the best night, plans and their times, and what a change does.
/* ios:cut */
// (Apart so they can be tested: the same file runs in the page and under `node --test`.)
/* ios:end */
//
// A week is named by its Monday ('2026-11-30') and runs to Sunday, in the
// phone's own time. Each person has seven evenings a week, Monday first, one
// character each: f free, n not free, - no answer. An evening belongs to its
// day until 5 the next morning, so "today" turns over at 5 am, not midnight.
// Times of day are whole minutes after midnight (0 to 1439).
(function (root, factory) {
  /* ios:cut */
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else
  /* ios:end */
  root.Muster = factory();
})(/* ios:cut */typeof self !== 'undefined' ? self : /* ios:end */this, function () {
  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MON = MONTHS.map(m => m.slice(0, 3));
  const BLANK = '-------';
  const LATE = 5;

  const pad = n => String(n).padStart(2, '0');
  const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
  // By the calendar, never by hours: a day with a clock change in it is still one day.
  const addDays = (k, n) => { const d = parse(k); d.setDate(d.getDate() + n); return key(d); };
  // Monday 0 to Sunday 6.
  const dayOf = k => (parse(k).getDay() + 6) % 7;

  // The day it is for evenings: until 5 am it is still yesterday evening.
  const today = now => { const d = new Date(now.getTime()); d.setHours(d.getHours() - LATE); return key(d); };
  const mondayOf = k => addDays(k, -dayOf(k));
  const weekKey = now => mondayOf(today(now));
  const weekDays = w => Array.from({ length: 7 }, (_, i) => addDays(w, i));
  // Whole weeks from one Monday to another (rounded, so an hour lost or gained changes nothing).
  const weeksApart = (a, b) => Math.round((parse(b) - parse(a)) / (7 * 864e5));
  // Which evening of the week is today: 0 to 6, -1 before the week, 7 after it.
  function todayIn(w, now) {
    const t = today(now), end = addDays(w, 6);
    return t < w ? -1 : t > end ? 7 : dayOf(t);
  }
  const isGone = (w, d, now) => d < todayIn(w, now);

  // "This week", "Next week", "14 to 20 Dec", "28 Dec to 3 Jan"
  function weekLabel(w, now) {
    const n = weeksApart(weekKey(now), w);
    if (n === 0) return 'This week';
    if (n === 1) return 'Next week';
    const a = parse(w), b = parse(addDays(w, 6));
    return a.getMonth() === b.getMonth() ? `${a.getDate()} to ${b.getDate()} ${MON[b.getMonth()]}`
      : `${a.getDate()} ${MON[a.getMonth()]} to ${b.getDate()} ${MON[b.getMonth()]}`;
  }

  // "2:00 pm"; short drops ":00", as in "5 pm".
  function clock(mins, short) {
    const h = Math.floor(mins / 60) % 24, m = mins % 60, h12 = (h + 11) % 12 + 1;
    return `${h12}${short && !m ? '' : ':' + pad(m)} ${h < 12 ? 'am' : 'pm'}`;
  }
  // "Sunday 6 December, 2:00 pm"
  const dayWhen = k => { const d = parse(k); return `${DAYS[dayOf(k)]} ${d.getDate()} ${MONTHS[d.getMonth()]}`; };
  const planWhen = p => `${dayWhen(p.day)}, ${clock(p.mins)}`;

  // Running late: the next four whole hours after the start, up to 11 pm.
  function lateTimes(start) {
    const out = [];
    for (let h = Math.floor(start / 60) + 1; out.length < 4 && h <= 23; h++) out.push(h * 60);
    return out;
  }

  const member = (state, id) => state.members.find(m => m.id === id);
  // Someone's seven evenings for a week.
  function eves(state, id, w) {
    const s = ((state.eves || {})[id] || {})[w];
    return typeof s === 'string' && s.length === 7 ? s : BLANK;
  }
  // Who is free each evening of a week, in the group's order.
  const freeOn = (state, w, d) => state.members.filter(m => eves(state, m.id, w)[d] === 'f');
  const counts = (state, w) => DAYS.map((_, d) => freeOn(state, w, d).length);
  const answered = (state, id, w) => eves(state, id, w) !== BLANK;

  // "everyone's free", "5 of 7 are free", "1 of 7 is free", "nobody's free"; for one person, "you're free".
  function freeSay(f, n) {
    if (!f) return "nobody's free";
    if (n === 1) return "you're free";
    if (f === n) return "everyone's free";
    return `${f} of ${n} ${f === 1 ? 'is' : 'are'} free`;
  }

  // What a week comes to. The best night is the evening, today or later, with the most
  // people free; a tie goes to the earliest. Otherwise why there isn't one:
  //   alone    nobody else is in the group
  //   over     every evening of the week has gone
  //   none     nobody has answered for the week
  //   nobody   answers, but nobody is free on any evening left
  function summary(state, w, now) {
    const n = state.members.length, c = counts(state, w);
    const left = DAYS.map((_, d) => d).filter(d => !isGone(w, d, now));
    if (n < 2) return { kind: 'alone', n };
    if (!left.length) return { kind: 'over', n };
    if (!state.members.some(m => answered(state, m.id, w))) return { kind: 'none', n };
    const d = left.reduce((a, b) => (c[b] > c[a] ? b : a));
    if (!c[d]) return { kind: 'nobody', n, said: state.members.filter(m => answered(state, m.id, w)).length };
    return { kind: 'best', d, f: c[d], n, all: c[d] === n };
  }

  // How green a count is: more people free, greener. Light text on the darker greens,
  // dark text on the brighter ones. Between .44 and .66 neither would be easy to read
  // (under 4.5:1 on the card), so a green never stops in that band.
  function heat(f, n) {
    if (!f || !n) return { a: 0, dark: false };
    let a = 0.12 + 0.88 * Math.pow(Math.min(1, f / n), 1.5);
    const dark = a >= 0.58;
    a = dark ? Math.max(a, 0.66) : Math.min(a, 0.44);
    return { a: Math.round(a * 100) / 100, dark };
  }

  // A week's plans still to come (today's included), soonest first.
  function plansIn(state, w, now) {
    const end = addDays(w, 6), t = today(now);
    return sortPlans((state.plans2 || []).filter(p => p.day >= w && p.day <= end && p.day >= t));
  }
  // The first few plans after a week, soonest first: home's "Coming up", so a plan in a
  // later week is seen without going to that week.
  function plansAfter(state, w, n = 3) {
    const end = addDays(w, 6);
    return sortPlans((state.plans2 || []).filter(p => p.day > end)).slice(0, n);
  }
  const sortPlans = list => [...list].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.mins - b.mins || (a.at || 0) - (b.at || 0)));
  // Everyone's answer to a plan: in, maybe, out, each in the group's order.
  function replies(state, p) {
    const out = { in: [], maybe: [], out: [] };
    for (const m of state.members) { const v = (p.rsvp || {})[m.id]; if (out[v]) out[v].push(m); }
    return out;
  }

  // A plan's start, and an end for a calendar: three hours on, as plans have no end of their own.
  function planTimes(p) {
    const start = parse(p.day);
    start.setHours(Math.floor(p.mins / 60), p.mins % 60, 0, 0);
    const end = new Date(start.getTime());
    end.setHours(end.getHours() + 3);
    return { start, end };
  }
  // The phone's own reminder on the day of a plan: at 9 in the morning, or two hours
  // before a plan that starts before 11 (never before the day itself). The apps move a
  // reminder by the same rule when a plan moves while the page is away.
  function remindAt(p) {
    const at = parse(p.day), m = p.mins >= 660 ? 540 : Math.max(0, p.mins - 120);
    at.setHours(Math.floor(m / 60), m % 60, 0, 0);
    return at.getTime();
  }
  // Those reminders, soonest first, for the plans still to come in every group here
  // ([{ id, me, state, hidden }]): not ones I've said I can't make, nor ones by someone
  // hidden. The plan is the title; under it "Today at 7 pm", the place if it has one,
  // and the question for someone who hasn't answered. A tap opens the plan.
  function planReminders(groups, now, max = 8) {
    const out = [];
    for (const g of groups) {
      if (!g || !g.me || !g.state) continue;
      for (const p of (withoutHidden(g.state, g.hidden, g.me).plans2 || [])) {
        const mine = (p.rsvp || {})[g.me];
        if (mine === 'out' || typeof p.day !== 'string' || !Number.isInteger(p.mins) || !p.text) continue;
        const at = remindAt(p);
        if (!(at > now.getTime())) continue;
        out.push({ id: 'plan-' + p.id, at, title: p.text, body: `Today at ${clock(p.mins, true)}${p.place ? ', ' + p.place : ''}${mine ? '' : '. Can you make it?'}`, open: '/g/' + g.id, plan: p.id });
      }
    }
    return out.sort((a, b) => a.at - b.at).slice(0, max);
  }

  /* ios:cut */
  // The same plan as a calendar file, in the phone's own time zone. (For the
  // website, which has no calendar sheet to open.)
  function planIcs(p, notes, now) {
    const t = planTimes(p);
    const local = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
    const text = s => String(s).replace(/[\\;,]/g, c => '\\' + c).replace(/\s+/g, ' ').trim();
    const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Muster//EN', 'BEGIN:VEVENT', `UID:${p.id}@muster.teloone.au`, `DTSTAMP:${stamp}`,
      `DTSTART:${local(t.start)}`, `DTEND:${local(t.end)}`, `SUMMARY:${text(p.text)}`,
      ...(p.place ? [`LOCATION:${text(p.place)}`] : []), `DESCRIPTION:${text(notes)}`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  }

  // The weekends the server still keeps for older apps, each named by its Friday: the one
  // on now (Sunday night lasting until 5 on Monday morning) and the n - 1 after it. No page
  // calls this now; the server's tests use it to name the weekends they write.
  function weeks(now, n) {
    const d = new Date(now.getTime());
    d.setHours(d.getHours() - LATE);
    d.setHours(0, 0, 0, 0);
    const off = (d.getDay() + 2) % 7; // Fri 0, Sat 1, Sun 2, Mon 3 ... Thu 6
    d.setDate(d.getDate() + (off <= 2 ? -off : 7 - off));
    return Array.from({ length: n }, (_, k) => addDays(key(d), 7 * k));
  }
  /* ios:end */

  // New plans, on the phones: a notification when someone makes a plan. Pushes go
  // out when the app can take them ('a' or 'i', from the app) and the server can
  // send that kind right now (the group's `push`). The kind of push this phone
  // can have now, or false; null while the app hasn't said.
  const pushKind = (shell, server) => shell == null ? null : (shell === 'a' || shell === 'i') && !!server && server[shell] === true ? shell : false;
  // The New plans card on the group page: there wherever the app can take pushes,
  // whatever the server says. 'ready' when it can be turned on; 'unable' when the
  // server can't send right now or the phone was refused an address (the card
  // says so, its switch off); null for no card (the app can't take pushes).
  const plansCard = (shell, server, refused) => shell === 'a' || shell === 'i' ? (!refused && pushKind(shell, server) ? 'ready' : 'unable') : null;

  // People hidden on this phone (by id), out of what the page shows of a group:
  // their names, their evenings, their plans and their answers. Never me.
  function withoutHidden(state, hidden, me) {
    const out = new Set((Array.isArray(hidden) ? hidden : []).filter(id => typeof id === 'string' && id !== me));
    if (!out.size || !state) return state;
    const keep = o => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !out.has(k)));
    return {
      ...state,
      members: (state.members || []).filter(m => !out.has(m.id)),
      eves: keep(state.eves),
      plans2: (state.plans2 || []).filter(p => !out.has(p.by)).map(p => ({ ...p, rsvp: keep(p.rsvp), late: keep(p.late) })),
    };
  }

  // What the server last said about pushes, from a group it returned: { a, i },
  // or { old: true } for a server too old to say.
  const serverPush = got => got && got.push && typeof got.push === 'object' ? { a: got.push.a === true, i: got.push.i === true } : { old: true };

  // The tag a group is asked for with, so an unchanged group costs a 304. The server
  // answers 304 only when both its version and what it can push are as recorded
  // here, so a change in what it can push reaches a quiet group too. Nothing
  // recorded yet: no tag, so the whole group (and its push) comes back. A server
  // too old to say compares the version alone; it is asked without a tag when
  // probe is set (once each time the app comes to the front), in case it has
  // been updated since.
  function groupTag(version, server, probe) {
    if (!version || !server || (server.old && probe)) return null;
    if (server.old) return `"${version}"`;
    return `"${version}-${(server.a ? 'a' : '') + (server.i ? 'i' : '') || '0'}"`;
  }

  // The people hidden in a group, as the address carries them: ids, never me, at most 40.
  const hideList = (hide, me) => [...new Set((Array.isArray(hide) ? hide : []).filter(id => typeof id === 'string' && id !== me))].slice(0, 40);

  // A group can be given this phone's address once the server has the group with
  // me in it (seen: who the server itself had) and no joining or naming is still
  // waiting to be sent for it.
  const deviceReady = (cache, me) => !!(me && cache && cache.state && cache.state.group && cache.state.group.version &&
    Array.isArray(cache.state.seen) && cache.state.seen.includes(me) && !(cache.queue || []).some(op => op && op.t === 'member'));

  // The phone's push address goes to each group it is in, with who it is there:
  // when the address, the member or the group is new, and again after 14 days
  // (the server forgets one it hasn't heard of for 60). rec holds only what the
  // server has said it applied: { sent: { <group id>: { m, kind, token, at } } }.
  // Each op goes on its own, and is kept in rec (deviceDone) only once the server
  // answers `device: true`, so one not taken is worked out again and sent next time.
  // The address goes with the people hidden in that group on this phone, so the
  // server never sends this phone their plans; a change to that list sends it again.
  // groups: [{ id, me, ready, hide }] (deviceReady). tok: the address the app last said
  // ({ kind, token }) and whether it is still held (live). Addresses recorded that
  // aren't it (a backup restored onto another phone, say) are dropped without a
  // word to the server: they may be another phone's, still in use. With New plans
  // off, each group the address went to is told to forget it. A group left is
  // forgotten here: the server has dropped it already.
  const RESEND = 14 * 864e5;
  function deviceOps(rec, groups, on, tok, now) {
    const had = (rec && rec.sent) || {}, sent = {}, ops = [];
    for (const g of groups) {
      const s = had[g.id];
      if (s && !(tok && tok.token && (s.token !== tok.token || s.kind !== tok.kind))) sent[g.id] = s;
    }
    for (const g of groups) {
      const s = sent[g.id];
      if (!g.ready) continue;
      if (!on) {
        if (s) ops.push({ g: g.id, op: { t: 'device', m: s.m, kind: s.kind, token: s.token, on: false } });
        continue;
      }
      // On, but the phone hasn't said its address yet (or let it go): nothing to send.
      if (!tok || !tok.token || !tok.live || !g.me) continue;
      const hide = hideList(g.hide, g.me);
      if (s && s.m === g.me && s.at <= now && now - s.at < RESEND && (s.h || '') === hide.join(',')) continue;
      ops.push({ g: g.id, op: { t: 'device', m: g.me, kind: tok.kind, token: tok.token, on: true, hide } });
    }
    return { ops, rec: { sent } };
  }
  // The server's answer to op: kept only when it says `device: true` (applied);
  // anything else is not yet. With op null, the group is gone from the server.
  function deviceDone(rec, id, op, answer, now) {
    if (op && !(answer && answer.device === true)) return rec || { sent: {} };
    const sent = { ...((rec && rec.sent) || {}) };
    if (op && op.on) sent[id] = { m: op.m, kind: op.kind, token: op.token, at: now, h: (op.hide || []).join(',') };
    else if (!op || (sent[id] && sent[id].token === op.token)) delete sent[id];
    return { sent };
  }

  // Whether to ask about notifications now: only once, only when New plans can be
  // turned on, over a group's home with nothing open on it, and not when the
  // reminder and New plans are both on already.
  const askNotices = s => !s.asked && !!s.push && !!s.board && !s.busy && !(s.remind && s.plans);
  /* ios:cut */

  // The groups the Android app looks in when a new plan wakes it, the plans the
  // page knows of already in each (the newest 100), so only new ones notify, and
  // the people hidden there, whose plans never notify. And the plans still to come
  // as the page last saw them (the soonest 30: day, time, place, words, maker, and
  // whether I've said I can't make it), so the app can tell when one has moved, has
  // a new place or has been called off.
  function watchList(rows, now) {
    const from = now ? today(now) : '';
    return rows.filter(r => r.me).slice(0, 20).map(r => {
      const hide = (r.hidden || []).filter(id => id !== r.me).slice(0, 40);
      const coming = sortPlans((r.plans || []).filter(p => from && p.day >= from && !hide.includes(p.by))).slice(0, 30);
      return {
        id: r.id, me: r.me, seen: (r.plans || []).map(p => p.id).slice(-100), hide,
        plans: coming.map(p => ({ id: p.id, day: p.day, mins: p.mins, place: p.place || '', text: p.text, by: p.by, out: (p.rsvp || {})[r.me] === 'out' })),
      };
    });
  }
  /* ios:end */

  // How far to scroll so a question and its field (top to bottom, in pixels) sit in
  // the part of the screen the keyboard leaves (viewTop to viewBottom). The field
  // comes first: when both can't fit, its foot sits on the keyboard and the
  // question's top goes under the clock. Nothing moves when both are in sight.
  function liftBy(top, bottom, viewTop, viewBottom) {
    if (bottom > viewBottom || bottom - top > viewBottom - viewTop) return Math.round(bottom - viewBottom);
    if (top < viewTop) return Math.round(top - viewTop);
    return 0;
  }

  // A change, applied to the page's copy of the group the way the server applies it.
  // Older kinds of change still waiting to be sent are left to the server.
  function applyOp(state, op) {
    state.eves = state.eves || {};
    state.plans2 = state.plans2 || [];
    if (op.t === 'group') state.group.name = op.name;
    else if (op.t === 'member') {
      const m = member(state, op.id);
      if (op.removed) {
        state.members = state.members.filter(x => x.id !== op.id);
        delete state.eves[op.id];
        for (const p of state.plans2) { if (p.rsvp) delete p.rsvp[op.id]; if (p.late) delete p.late[op.id]; }
      } else if (m) {
        if (op.name !== undefined) m.name = op.name;
      } else if (op.name) {
        state.members.push({ id: op.id, name: op.name });
      }
    } else if (op.t === 'eve') {
      if (!member(state, op.m)) return state;
      const mine = state.eves[op.m] || (state.eves[op.m] = {});
      const s = eves(state, op.m, op.w);
      mine[op.w] = s.slice(0, op.d) + op.v + s.slice(op.d + 1);
    } else if (op.t === 'plan' && op.deleted) {
      state.plans2 = state.plans2.filter(p => p.id !== op.id);
    } else if (op.t === 'plan' && typeof op.day === 'string') {
      const p = state.plans2.find(x => x.id === op.id), more = { day: op.day, mins: op.mins, text: op.text, place: op.place || '', note: op.note || '' };
      if (p) Object.assign(p, more);
      else state.plans2.push({ id: op.id, ...more, by: op.by, at: Date.now(), rsvp: {}, late: {} });
    } else if (op.t === 'rsvp') {
      const p = state.plans2.find(x => x.id === op.p);
      if (p) {
        p.rsvp = p.rsvp || {}; p.late = p.late || {};
        if (op.v) p.rsvp[op.m] = op.v; else delete p.rsvp[op.m];
        if (op.v === 'in' && Number.isInteger(op.late) && op.late > 0) p.late[op.m] = op.late; else delete p.late[op.m];
      }
    }
    return state;
  }

  return { DAYS, SHORT, MONTHS, MON, BLANK, key, parse, addDays, dayOf, today, mondayOf, weekKey, weekDays, weeksApart, todayIn, isGone, weekLabel, clock, dayWhen, planWhen, lateTimes, member, eves, freeOn, counts, answered, freeSay, summary, heat, plansIn, plansAfter, sortPlans, replies, planTimes, remindAt, planReminders, pushKind, plansCard, withoutHidden, serverPush, groupTag, deviceReady, deviceOps, deviceDone, askNotices, /* ios:cut */planIcs, weeks, watchList, /* ios:end */liftBy, applyOp };
});
