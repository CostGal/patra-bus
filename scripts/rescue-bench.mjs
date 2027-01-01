// Benchmark of js/trip-rescue.js (TEL-514): on the way, does the app see in time that the change is lost, does it cry wolf,
// and is what it offers any good?
//   node scripts/rescue-bench.mjs [--n 1500] [--set day|sunday|notable|corfu] [--rough 1] [--seed a,b] [--noise 30] [--show 5]
// The same made-up days as scripts/trip-bench.mjs: buses 1′ early to 6′ late, 4% never run. The rider takes the trip with a
// change that planTrips shows, gets on, and the two stops are asked every 20 s as js/guide.js does. No network, no GPS.
import { readFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { buildIndex } from '../web/js/data.js';
import { setActiveCity } from '../web/js/cities.js';
import { haversine } from '../web/js/geo.js';
import { walkEstimate } from '../web/js/walk.js';
import { planTrips } from '../web/js/trip.js';
import * as tables from '../web/js/timetable.js';
import { searchTrips } from '../web/js/trip-search.js';
import { track, follow, changeNow, judge, nextOf, planOnBoard, offers } from '../web/js/trip-rescue.js';
import { rng, hash, busesOf, realAt, catchBus, liveOf, setRough } from './trip-bench.mjs';

const MIN = 60000;
const argv = isMainThread ? process.argv : workerData.argv;
const arg = (k, def) => { const i = argv.indexOf(`--${k}`); return i < 0 ? def : argv[i + 1]; };
const PARTS = 4;
const read = (p) => JSON.parse(readFileSync(new URL(`../web/data/${p}`, import.meta.url), 'utf8'));
const n = Number(arg('n', 1500)), set = arg('set', 'day'), show = Number(arg('show', 0));
const noise = Number(arg('noise', 0));
const dir = set === 'corfu' ? 'corfu/' : '';
setRough(arg('rough') === '1');
setActiveCity(dir ? 'corfu' : 'patra');
const raw = buildIndex(read(`${dir}stops.json`), read(`${dir}lines.json`), read(`${dir}routes.json`));
const tt = dir ? null : read('timetable.json');
const DAYS = set === 'sunday' ? ['2026-12-27 10:40', '2026-12-27 19:10'] : ['2027-01-12 08:10', '2027-01-12 11:20', '2027-01-12 18:40'];
const served = raw.stops.filter((s) => raw.routesByStop.has(s.code));

// The earliest real arrival for someone in bus b of `route`, from stop `next` on: off and on foot, or one more bus.
function best(d, buses, route, b, next, to, now) {
  const end = d.stops.map((s) => [s, haversine(s, to)]).filter((x) => x[1] <= 800).map(([s]) => [s.code, walkEstimate(s, to).seconds * 1000]);
  const ends = new Map(end);
  let top = Infinity;
  for (let j = next + 1; j < route.stops.length; j++) {
    const x1 = d.stopByCode.get(route.stops[j]), at = realAt(route, b, j);
    if (ends.has(x1.code)) top = Math.min(top, at + ends.get(x1.code));
    for (const x2 of served) {
      if (Math.abs(x2.lat - x1.lat) > 0.003 || haversine(x1, x2) > 300) continue;
      const ready = at + (x2.code === x1.code ? 0 : walkEstimate(x1, x2).seconds * 1000) + MIN;
      for (const rb of d.routesByStop.get(x2.code) || []) {
        if (rb.lineCode === route.lineCode) continue;
        const k = rb.stops.indexOf(x2.code), c = catchBus(buses.get(rb.code), rb, k, ready);
        if (c) rb.stops.forEach((s, l) => { if (l > k && ends.has(s)) top = Math.min(top, realAt(rb, c, l) + ends.get(s)); });
      }
    }
  }
  return top <= now + 90 * MIN ? top : Infinity; // later than that nobody waits for it
}

async function run(part, seed) {
const out = [];
for (let i = part; i < n; i += PARTS) {
  const [day, clock] = DAYS[i % DAYS.length].split(' '), [h, m] = clock.split(':').map(Number), t0 = tables.msOf(day, h * 60 + m);
  const g = rng(hash(`rescue${set}${i}${seed}`)), pick = () => { const s = served[Math.floor(g() * served.length)]; return { lat: s.lat + (g() - 0.5) * 0.004, lng: s.lng + (g() - 0.5) * 0.005 }; };
  const from = pick(), to = pick();
  if (haversine(from, to) < 1200) continue;
  const d = tt ? tables.dataAt(raw, tt, t0) : raw;
  const buses = busesOf(d, tt, t0, true), timetable = set === 'notable' ? null : tt;
  // --noise s: a live time is off by up to this much, differently in every answer
  const liveAt = (t) => { const f = liveOf(d, buses, t); return noise ? async (c) => { const r = await f(c); for (const v of r.vehicles) if (v.live) v.etaSec = Math.max(0, v.etaSec + (rng(hash(`${c}${t}${v.vehicleCode}`))() * 2 - 1) * noise); return r; } : f; };
  const deps = (t) => ({ walkEstimate, walkRoute: async (a, b) => walkEstimate(a, b), fetchLive: liveAt(t) });
  const res = await planTrips(raw, from, to, { deps: deps(t0), now: t0, timetable, paper: { ...tables, searchTrips } });
  // a trip someone would take: not a change that waits an hour for the only other bus
  const it = res.itineraries.find((x) => x.kind === 'transfer' && x.arriveAt != null && x.arriveAt <= res.itineraries[0].arriveAt + 20 * MIN && x.transfer.waitSec < 30 * 60);
  if (!it) continue;
  const [A, B] = it.legs.filter((l) => l.kind === 'bus'), ra = d.routeByCode.get(A.routeCode), rb = d.routeByCode.get(B.routeCode);
  const bi = A.boardIndex, ai = A.alightIndex, k = B.boardIndex, l = B.alightIndex;
  const a = catchBus(buses.get(ra.code), ra, bi, t0 + it.legs[0].seconds * 1000);
  if (!a) continue;
  const on = realAt(ra, a, bi), offAt = realAt(ra, a, ai), walkSec = it.transfer.walkSec;
  if (offAt - on < MIN) continue;
  // On the bus. The second bus is what the last plan said; on a real phone the stop is asked from here on.
  const b = track(B), memo = {}, me = track(A);
  Object.assign(me, { code: a.id, at: on + A.rideSec * 1000, live: false });
  let shown = null, ever = null, early = null, offer = null;
  const step = Number(arg('every', 20)) * 1000;
  for (let t = on + 3000; t < offAt; t += step) {
    const here = await liveAt(t)(A.alight.code), there = await liveAt(t)(B.board.code);
    follow(me, here); 
    const seen = !me.misses && me.live;
    const arrive = { at: seen ? me.at : on + A.rideSec * 1000, live: seen };
    follow(b, there, arrive.at + (walkSec + 60) * 1000);
    shown = judge(memo, changeNow({ arrive, b, walkSec, now: t }), t);
    if (shown?.kind === 'tight' && !early) early = t;
    if (shown?.kind === 'lost' && !ever) {
      ever = { t, sure: shown.sure, margin: shown.marginSec };
      const walkN = it.legs.at(-1).seconds, nx = nextOf(b, there, arrive.at + (walkSec + 60) * 1000);
      const its = await planOnBoard(raw, { routeCode: A.routeCode, alightIndex: raw.routeByCode.get(A.routeCode).stops.indexOf(A.alight.code), alightCode: A.alight.code, at: arrive.at, live: arrive.live, vehicleCode: a.id, passed: ra.stops.findIndex((_, x) => realAt(ra, a, x) > t) - 1 },
        to, { deps: deps(t), now: t, timetable, paper: { ...tables, searchTrips } });
      const rows = offers({ next: nx && { ...nx, arriveAt: nx.at + (B.rideSec + walkN) * 1000 }, its, riding: true, now: t });
      const top = rows[0];
      let real = null;
      if (top?.kind === 'next') { const c = catchBus(buses.get(rb.code), rb, k, offAt + walkSec * 1000); real = c && realAt(rb, c, l) + walkN * 1000; }
      else if (top) {
        const [a2, b2] = top.it.legs.filter((x) => x.kind === 'bus');
        real = realAt(ra, a, ra.stops.indexOf(a2.alight.code));
        if (b2) { const r2 = d.routeByCode.get(b2.routeCode), c = catchBus(buses.get(r2.code), r2, b2.boardIndex, real + (top.it.transfer.walkSec) * 1000); real = c && realAt(r2, c, b2.alightIndex); }
        real &&= real + top.it.legs.at(-1).seconds * 1000;
      }
      const top0 = best(d, buses, ra, a, ra.stops.findIndex((_, x) => realAt(ra, a, x) > t + 30000), to, t);
      offer = { text: rows.map((r) => `${r.kind} ${new Date(r.arriveAt).toISOString().slice(11, 16)} ${r.it ? r.it.legs.filter((x) => x.kind === 'bus').map((x) => `${x.lineCode}→${x.alight.name}`).join(' ') : ''}`), its: its.length, rows: rows.length, kind: top?.kind || null, real, best: top0, said: top?.arriveAt ?? null };
    }
  }
  const bus = (buses.get(rb.code) || []).find((x) => x.id === b.code);
  const margin = bus ? (realAt(rb, bus, k) - offAt) / 1000 - walkSec : null; // null: no code, or it never runs
  if (b.at == null) continue;
  out.push({ i, b: { code: b.code, src: B.departSource, wasCode: B.vehicleCode, at: b.at, misses: b.misses, until: b.until, term: b.terminus, waitMin: Math.round((b.at - offAt) / MIN) }, margin, works: bus ? margin >= 0 : false, never: !bus, ever, early, offAt, on, offer });
}
return out;
}

if (!isMainThread) {
  const got = [];
  for (const s of arg('seed', '').split(',')) got.push(...await run(workerData.part, s));
  parentPort.postMessage(got);
} else {
const out = (await Promise.all(Array.from({ length: PARTS }, (_, part) => new Promise((ok, no) => { const w = new Worker(new URL(import.meta.url), { workerData: { part, argv: process.argv } }); w.once('message', ok); w.once('error', no); })))).flat();
const pct = (list, f) => (list.length ? `${((100 * list.filter(f).length) / list.length).toFixed(1)}% (${list.filter(f).length}/${list.length})` : '-');
const works = out.filter((x) => x.works), lost = out.filter((x) => !x.works), left = lost.filter((x) => !x.never), said = out.filter((x) => x.ever && Number.isFinite(x.offer.best));
const ok = (x) => x.offer.real != null && x.offer.real <= x.offer.best + 5 * MIN;
console.log(`set ${set}${arg('rough') === '1' ? ' rough' : ''} seed "${arg('seed', '')}": ${out.length} changes, ${lost.length} lost (${lost.length - left.length} never ran)`);
console.log(`  false «lost», of the changes that work: ${pct(works, (x) => x.ever)}   of them said as sure: ${pct(works, (x) => x.ever?.sure)}`);
console.log(`  lost changes told before getting off:   ${pct(lost, (x) => x.ever)}   told, or marked tight: ${pct(lost, (x) => x.ever || x.early)}   the bus did run: ${pct(left, (x) => x.ever)}, by 10″ or more: ${pct(left.filter((x) => x.margin <= -10), (x) => x.ever)}`);
const gap = lost.filter((x) => x.ever).map((x) => (x.offAt - x.ever.t) / MIN).sort((x, y) => x - y);
console.log(`  told how long before getting off: median ${gap[gap.length >> 1]?.toFixed(1)}′`);
console.log(`  first row within 5′ of the best:        ${pct(said, ok)}   no row at all: ${pct(said, (x) => !x.offer.rows)}   another route first: ${pct(said, (x) => x.offer.kind === 'route')}`);
for (const x of out.filter((y) => (y.works && y.ever) || (!y.works && !y.ever) || (y.ever && !ok(y))).slice(0, show)) console.log(JSON.stringify(x));
}
