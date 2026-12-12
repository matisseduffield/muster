// Muster on this computer: the real Worker over an in-memory SQLite database,
// with the pages read from web/. Nothing here touches the network.
//   node dev.mjs [port]      then http://localhost:5186
// It starts with one made-up group, at the address it prints.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import worker from './worker/worker.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const L = createRequire(import.meta.url)('./web/lib.js');
const port = Number(process.argv[2]) || 5186;

const db = new DatabaseSync(':memory:');
db.exec(fs.readFileSync(path.join(here, 'worker/schema.sql'), 'utf8'));
const statement = (sql, args = []) => ({
  bind: (...next) => statement(sql, next),
  first: async () => db.prepare(sql).get(...args) ?? null,
  run: () => (/^\s*(SELECT|WITH)/i.test(sql) ? { results: db.prepare(sql).all(...args) } : { results: [], meta: db.prepare(sql).run(...args) }),
});
const env = {
  DB: {
    prepare: sql => statement(sql),
    async batch(stmts) {
      db.exec('BEGIN');
      try { const out = stmts.map(s => s.run()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  },
};

// The made-up group, as in the design: Uni Mates, seven people, Sam is you. Ids are fixed
// so a screenshot script can be Sam. Its evenings are always this week's, whatever day it
// is: Monday to Sunday free counts of 1, 5, 2, 7, 3, 6 and 3, with Sam free on Tuesday,
// Thursday and Saturday. Evenings already gone this week keep their answers and show
// faded, as any past evening does; the best night is worked out from today on, so early
// in the week it is Thursday, and later it moves to the best evening still to come.
export const DEMO = 'demo-group-0000000000a';
const NAMES = ['Sam', 'Hannah', 'Tom', 'Jack', 'Luca', 'Mei', 'Priya'];
export const PEOPLE = NAMES.map((name, k) => ({ id: `demo-member-000000000${k}`, name }));
const id = name => PEOPLE[NAMES.indexOf(name)].id;
//                      M T W T F S S
const EVES = { Sam:    '-f-f-f-',
               Hannah: '-f-fff-',
               Tom:    'ff-fff-',
               Jack:   '-f-f-ff',
               Luca:   '--ff--f',
               Mei:    '-f-fff-',
               Priya:  '--ff-ff' };
async function seed() {
  const w = L.weekKey(new Date());
  const ops = [{ t: 'group', name: 'Uni Mates' }, ...PEOPLE.map(p => ({ t: 'member', ...p }))];
  for (const [name, days] of Object.entries(EVES)) [...days].forEach((v, d) => ops.push({ t: 'eve', m: id(name), w, d, v: v === 'f' ? 'f' : 'n' }));
  const plan = 'demo-plan-00000000000a';
  ops.push({ t: 'plan', id: plan, by: id('Tom'), text: "Barbecue at Tom's", day: L.addDays(w, 6), mins: 840, place: '12 Wattle Street, Norwood', note: 'Bring a plate' });
  for (const name of ['Sam', 'Tom', 'Jack', 'Luca']) ops.push({ t: 'rsvp', p: plan, m: id(name), v: 'in' });
  ops.push({ t: 'rsvp', p: plan, m: id('Priya'), v: 'in', late: 1020 }, { t: 'rsvp', p: plan, m: id('Mei'), v: 'maybe' }, { t: 'rsvp', p: plan, m: id('Hannah'), v: 'out' });
  await worker.fetch(new Request(`http://x/api/g/${DEMO}/ops`, { method: 'POST', body: JSON.stringify({ ops }) }), env);
}

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', json: 'application/json', woff2: 'font/woff2', svg: 'image/svg+xml', png: 'image/png', txt: 'text/plain' };
http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (url.pathname.startsWith('/api/')) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
    const out = await worker.fetch(new Request(url, { method: req.method, headers: req.headers, body }), env);
    res.writeHead(out.status, Object.fromEntries(out.headers));
    return res.end(Buffer.from(await out.arrayBuffer()));
  }
  let file = url.pathname.replace(/^\/+/, '');
  if (!file || /^[gj]\/[^/]+\/?$/.test(file)) file = 'index.html';
  const full = path.join(here, 'web', file);
  if (!full.startsWith(path.join(here, 'web')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[file.split('.').pop()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(full));
}).listen(port, async () => {
  await seed();
  console.log(`Muster on http://localhost:${port}  (made-up group: http://localhost:${port}/g/${DEMO})`);
});
