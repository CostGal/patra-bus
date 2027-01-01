// Benchmark of the A→B planner (TEL-451): how often does it show the good trip?
//   node scripts/trip-bench.mjs [--n 60] [--only city-day,corfu] [--fail 5] [--json out.json] [--seed x] [--rough 1]
// It makes up trips (always the same ones; --seed gives others), plays a day of buses with delays and buses that never come, asks the planner as the app
// does, then rides what it proposed and compares with an exhaustive search over the same buses. No network.
// The search here is on purpose separate from web/js: do not import the planner's own search into it.
import { readFileSync, writeFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { buildIndex } from '../web/js/data.js';
import { setActiveCity } from '../web/js/cities.js';
import { haversine } from '../web/js/geo.js';
import { walkEstimate } from '../web/js/walk.js';
import { planTrips, retime } from '../web/js/trip.js';
import { planAt, dataAt, serviceOf, msOf, wallOf, ARRIVE_MARGIN_MS } from '../web/js/timetable.js';
import * as tables from '../web/js/timetable.js';
import { searchTrips } from '../web/js/trip-search.js'; // only handed to planTrips, as js/app.js does

const MIN = 60000;
const read = (p) => JSON.parse(readFileSync(new URL(`../web/data/${p}`, import.meta.url), 'utf8'));
const FAR = 1000;                  // Kostas: more than 1 km on foot is not a good bus trip
const ACCESS = 800, CHANGE = 300;  // metres in a straight line, to a stop and between two stops
const LATE = 10 * MIN;             // a trip that arrives this much after the best one is a miss
const HORIZON = 90 * MIN;          // a good trip arrives within this
const LIVE_AHEAD = 75 * MIN, TERMINUS_AHEAD = 25 * MIN, LIVE_SEEN = 25 * MIN; // what a stop's live answer lists
const D226 = { lat: 38.26745, lng: 21.75787, name: 'Πανεπιστημίου 226' };

// mode: now (live + timetable), notable (live only), leave / arrive (chosen time).
const WEEK = ['2027-01-12 08:10', '2027-01-12 11:20', '2027-01-12 18:40'];
export const SETS = {
  'city-day': { mode: 'now', at: WEEK },
  'city-late': { mode: 'now', at: ['2027-01-12 21:30', '2027-01-09 21:50', '2027-01-12 06:10'] },
  'city-sunday': { mode: 'now', at: ['2026-12-27 10:40', '2026-12-27 19:10', '2026-12-28 12:15'] },
  'city-xmas': { mode: 'now', at: ['2026-12-25 13:45', '2026-12-25 21:45', '2026-12-25 14:50'] },
  'to-226': { mode: 'now', at: [...WEEK, '2026-12-25 13:50', '2026-12-27 19:10'], to: D226 },
  'no-table': { mode: 'notable', at: WEEK },
  corfu: { mode: 'notable', at: WEEK, city: 'corfu/' },
  leave: { mode: 'leave', at: [...WEEK, '2026-12-27 19:10'] },
  arrive: { mode: 'arrive', at: ['2027-01-12 09:00', '2027-01-12 14:00', '2026-12-27 19:30'] },
};

export function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export const hash = (str) => { let h = 2166136261; for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };

// The buses of the day: route code → [{ id, dep, delay }]. `real`: with delays and 4% of trips that never run.
export function busesOf(d, tt, at, real) {
  const { ymd } = wallOf(at);
  const s = tt ? serviceOf(tt, ymd) : null;
  const out = new Map();
  for (const r of d.routes) {
    let mins;
    if (tt) mins = ((s.use === 'none' ? s.only : tt.services[s.use])?.[r.code] || []).filter((m) => !s.last || m <= s.last);
    else { const g = rng(hash(`every${r.code}`)); const gap = 15 + Math.floor(g() * 60); mins = []; for (let m = 360 + Math.floor(g() * gap); m < 1380; m += gap) mins.push(m); }
    const list = [];
    for (const m of mins) {
      const g = rng(hash(`${ymd}${r.code}${m}`));
      if (g() < 0.04 && real) continue;
      list.push({ id: `${r.code}_${m}`, dep: msOf(ymd, m), delay: real ? Math.round((g() * 7 - 1) * MIN) : 0, speed: real ? 0.9 + 0.25 * g() : 1 });
    }
    out.set(r.code, list.sort((a, b) => a.dep + a.delay - b.dep - b.delay));
  }
  return out;
}

const offs = new WeakMap();
export const offsets = (r) => { let o = offs.get(r); if (!o) { o = [0]; for (let i = 0; i < r.stops.length - 1; i++) o.push(o[i] + (r.legSec?.[i] ?? 90) * 1000); offs.set(r, o); } return o; };
// --rough 1: the real rides are not the ones in routes.json. Each leg of a route is 0.7–1.4 of what we think (the same all
// day, so the stop's own list knows it) and each bus is 10% faster to 15% slower; a stop lists only 40′ ahead.
let rough = false;
export const setRough = (on) => { rough = on; }; // for scripts/rescue-bench.mjs
const roughOffs = new WeakMap();
function planned(r) {
  if (!rough) return offsets(r);
  let o = roughOffs.get(r);
  if (!o) { o = [0]; const g = rng(hash(`legs${r.code}`)); for (let i = 0; i < r.stops.length - 1; i++) o.push(o[i] + (r.legSec?.[i] ?? 90) * 1000 * (0.7 + 0.7 * g())); roughOffs.set(r, o); }
  return o;
}
export const realAt = (r, b, i) => b.dep + b.delay + planned(r)[i] * (rough ? b.speed : 1); // when bus b is really at stop i
export function catchBus(list, r, i, from) { let best = null; for (const b of list || []) { const at = realAt(r, b, i); if (at >= from && (!best || at < realAt(r, best, i))) best = b; } return best; }
const near = (d, p, m) => d.served.map((s) => ({ s, m: haversine(p, s) })).filter((x) => x.m <= m);
const lookup = new WeakMap();
function changes(d, stop) { let m = lookup.get(d); if (!m) lookup.set(d, m = new Map()); if (!m.has(stop.code)) m.set(stop.code, near(d, stop, CHANGE)); return m.get(stop.code); }

// Exhaustive: the earliest arrival with ≤ 2 buses and ≤ 1 km on foot, over every stop in reach. null: none in 90′.
function bestTrip(d, buses, from, to, t) {
  const add = (map, k, l) => { const a = map.get(k) || []; if (a.some((x) => x.arr <= l.arr && x.w <= l.w)) return false; map.set(k, [...a.filter((x) => !(l.arr <= x.arr && l.w <= x.w)), l]); return true; };
  const end = new Map(near(d, to, ACCESS).map(({ s }) => [s.code, walkEstimate(s, to)]));
  let lab = new Map(), best = null;
  for (const { s } of near(d, from, ACCESS)) { const w = walkEstimate(from, s); if (w.meters <= FAR) add(lab, s.code, { arr: t + w.seconds * 1000, w: w.meters, path: [] }); }
  const seen = new Map();
  for (let k = 1; k <= 2; k++) {
    const got = new Map();
    for (const r of d.routes) {
      const list = buses.get(r.code); if (!list?.length) continue;
      r.stops.forEach((c, i) => {
        for (const l of lab.get(c) || []) {
          const b = catchBus(list, r, i, l.arr + (k === 1 ? 2 * MIN : MIN));
          if (!b || realAt(r, b, i) > t + HORIZON) continue;
          for (let j = i + 1; j < r.stops.length; j++) {
            const L = { arr: realAt(r, b, j), w: l.w, path: [...l.path, { route: r, bus: b, at: realAt(r, b, i), from: c, to: r.stops[j] }] };
            if (add(seen, r.stops[j], L)) add(got, r.stops[j], L);
          }
        }
      });
    }
    lab = new Map();
    for (const [c, ls] of got) {
      const e = end.get(c);
      for (const l of ls) if (e && l.w + e.meters <= FAR) { const arr = l.arr + e.seconds * 1000; if (arr <= t + HORIZON && (!best || arr < best.arr)) best = { ...l, arr, w: l.w + e.meters }; }
      const s = d.stopByCode.get(c);
      if (k === 1 && s) for (const { s: x } of changes(d, s)) { const w = x === s ? { seconds: 0, meters: 0 } : walkEstimate(s, x); for (const l of ls) if (l.w + w.meters <= FAR) add(lab, x.code, { arr: l.arr + w.seconds * 1000, w: l.w + w.meters, path: l.path }); }
    }
  }
  return best;
}

// What a stop's live answer would say at `t`: near buses live with their delay, later ones as scheduled.
export function liveOf(d, buses, t) {
  return async (code) => {
    const vehicles = [];
    for (const r of d.routesByStop.get(String(code)) || []) {
      const i = r.stops.indexOf(String(code)), o = planned(r)[i];
      for (const b of buses.get(r.code) || []) {
        const real = realAt(r, b, i), live = b.dep + b.delay - t < 5 * MIN && real - t < LIVE_SEEN;
        const at = live ? real : b.dep + o;
        if (at < t || at > t + (i === 0 ? TERMINUS_AHEAD : rough ? 40 * MIN : LIVE_AHEAD)) continue;
        vehicles.push({ routeCode: r.code, lineCode: r.lineCode, etaSec: (at - t) / 1000, live, vehicleCode: b.id, lat: live ? 38.2 : undefined, lng: live ? 21.7 : undefined });
      }
    }
    return { fetchedAt: t, vehicles, ...(vehicles.length ? {} : { noService: true }) };
  };
}

// Ride a proposed trip on the real buses: when does it get there? null: a bus never comes.
function ride(d, buses, it, t) {
  let at = Math.max(t, it.leaveAt ?? t);
  if (it.leaveAt < t) at = t;
  for (const l of it.legs) {
    if (l.kind === 'walk') { at += l.seconds * 1000; continue; }
    const r = d.routeByCode.get(l.routeCode); if (!r) return null;
    const i = r.stops.indexOf(l.board.code), j = r.stops.indexOf(l.alight.code, i + 1); if (i < 0 || j < 0) return null;
    const b = catchBus(buses.get(r.code), r, i, at); if (!b) return null;
    at = realAt(r, b, j);
  }
  return at;
}

// The best trip on paper as something ride() can ride: what a planner that knows only the timetable would get.
function asTrip(d, b, from, to, t) {
  const S = (c) => d.stopByCode.get(c), legs = []; let at = from;
  for (const p of b.path) { legs.push({ kind: 'walk', ...walkEstimate(at, S(p.from)) }, { kind: 'bus', routeCode: p.route.code, board: S(p.from), alight: S(p.to) }); at = S(p.to); }
  return { leaveAt: Math.max(t, b.path[0].at - 2 * MIN - legs[0].seconds * 1000), legs: [...legs, { kind: 'walk', ...walkEstimate(at, to) }] };
}

const walkM = (it) => it.legs.reduce((s, l) => s + (l.kind === 'walk' ? l.meters : 0), 0);
const hm = (ms) => { if (ms == null) return '--'; const m = wallOf(ms).min; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const showIt = (it) => `${it.kind} ${hm(it.leaveAt)}→${hm(it.arriveAt)} ${Math.round(walkM(it))}m ${it.legs.filter((l) => l.kind === 'bus').map((l) => `[${l.lineCode} ${hm(l.departAt)} ${l.board.name}→${l.alight.name}]`).join(' ')}`;
const showBest = (d, b) => `${hm(b.arr)} ${Math.round(b.w)}m ${b.path.map((p) => `[${p.route.lineCode} ${hm(p.at)} ${d.stopByCode.get(p.from)?.name}→${d.stopByCode.get(p.to)?.name}]`).join(' ')}`;

async function runSet(name, n, part, parts, seed, isRough) {
  rough = isRough && !['leave', 'arrive'].includes(SETS[name].mode);
  const cfg = SETS[name], dir = cfg.city || '';
  const raw = buildIndex(read(`${dir}stops.json`), read(`${dir}lines.json`), read(`${dir}routes.json`));
  const tt = dir ? null : read('timetable.json');
  setActiveCity(dir ? 'corfu' : 'patra');
  const served = raw.stops.filter((s) => raw.routesByStop.has(s.code));
  // the middle of town is where the stops are: half of the trips start there
  const mid = served.map((s) => [s, served.filter((x) => haversine(s, x) < 700).length]).sort((a, b) => b[1] - a[1]).slice(0, Math.ceil(served.length / 4)).map((x) => x[0]);
  const rows = [];
  for (let i = part; i < n; i += parts) {
    const at = cfg.at[i % cfg.at.length].split(' '), [h, m] = at[1].split(':').map(Number), t0 = msOf(at[0], h * 60 + m);
    const g = rng(hash(`${name}${i}${seed}`));
    const d = tt ? dataAt(raw, tt, t0) : raw; d.served = d.stops.filter((s) => d.routesByStop.has(s.code));
    const chosen = cfg.mode === 'leave' || cfg.mode === 'arrive';
    const buses = busesOf(d, tt, t0, !chosen);
    let from, to, best, t = t0;
    for (let tries = 0; tries < 60 && !best; tries++) { // until there is a good bus trip to find
      const pick = (a) => { const s = a[Math.floor(g() * a.length)]; return { lat: s.lat + (g() - 0.5) * 0.004, lng: s.lng + (g() - 0.5) * 0.005, name: s.name }; };
      from = pick(g() < 0.5 ? mid : served); to = cfg.to || pick(served);
      if (haversine(from, to) < 1200) continue;
      const foot = walkEstimate(from, to).seconds * 1000;
      if (cfg.mode !== 'arrive') { best = bestTrip(d, buses, from, to, t0); if (best && best.arr > t0 + foot - 5 * MIN) best = null; continue; }
      for (let back = 10; back <= 90 && !best; back += 5) { const b = bestTrip(d, buses, from, to, t0 - back * MIN); if (b && b.arr <= t0 - ARRIVE_MARGIN_MS && back * MIN < foot) { best = b; t = t0 - back * MIN; } }
    }
    if (!best) continue;
    const asked = new Set();
    const live = liveOf(d, buses, t0);
    const deps = { walkEstimate, walkRoute: async (a, b) => walkEstimate(a, b), fetchLive: (c) => { asked.add(String(c)); return live(c); } };
    const ms0 = performance.now();
    let res, error = null;
    try {
      res = chosen ? await planAt({ planTrips, retime }, raw, tt, from, to, { mode: cfg.mode, at: t0 }, { deps })
        : await planTrips(raw, from, to, { deps, now: t0, timetable: cfg.mode === 'now' ? tt : null, paper: { ...tables, searchTrips } });
    } catch (e) { error = String(e?.stack || e); res = { itineraries: [] }; }
    const cpu = performance.now() - ms0;
    const its = res.itineraries, bus = its.filter((x) => x.kind !== 'walk');
    const real = bus.map((x) => ({ x, arr: x.arriveAt == null || walkM(x) > FAR + 50 ? null : ride(d, buses, x, t0) }));
    let cls, top;
    if (cfg.mode === 'arrive') {
      const ok = (x) => x && x.kind !== 'walk' && x.leaveAt >= t - LATE && ride(d, buses, x, x.leaveAt) <= t0;
      cls = !bus.length ? 'none' : bus.some(ok) ? 'ok' : 'late'; top = ok(its[0]);
    } else {
      const got = real.filter((x) => x.arr != null).map((x) => x.arr);
      cls = !got.length ? 'none' : Math.min(...got) < best.arr + LATE ? 'ok' : 'late';
      const a = its[0] && (its[0].kind === 'walk' ? its[0].arriveAt : real.find((r) => r.x === its[0])?.arr); top = a != null && a < best.arr + LATE;
    }
    let paper = null;
    if (cfg.mode === 'now') { const b = bestTrip(d, busesOf(d, tt, t0, false), from, to, t0), a = b && ride(d, buses, asTrip(d, b, from, to, t0), t0); paper = a != null && a < best.arr + LATE; }
    rows.push({
      set: name, i, cls, paper, top, cpu, stops: asked.size, error,
      empty: bus.some((x) => x.arriveAt == null),                                      // a card without an arrival time
      lie: cfg.mode !== 'arrive' && real.some((r) => r.arr != null && Math.abs(r.arr - r.x.arriveAt) > LATE), // says one time, gets there at another
      text: `${name} #${i} ${at.join(' ')} ${from.name} (${from.lat.toFixed(5)},${from.lng.toFixed(5)}) → ${to.name} (${to.lat.toFixed(5)},${to.lng.toFixed(5)}) ${cls}${res.reason ? ` ${res.reason}` : ''}\n${its.map((x) => `    app  ${showIt(x)}`).join('\n')}\n    best ${showBest(d, best)}`,
    });
  }
  return rows;
}

const pct = (a, f) => (a.length ? `${Math.round((100 * a.filter(f).length) / a.length)}%` : '-');
const q = (a, p) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] ?? 0;

if (isMainThread && process.argv[1]?.endsWith('trip-bench.mjs')) {
  const arg = (k, def) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? def : process.argv[i + 1]; };
  const n = Number(arg('n', 60)), only = arg('only', '')?.split(',').filter(Boolean), fail = Number(arg('fail', 0));
  const names = Object.keys(SETS).filter((s) => !only.length || only.includes(s));
  const parts = 4;
  const rows = (await Promise.all(Array.from({ length: parts }, (_, part) => new Promise((ok, no) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { names, n, part, parts, seed: arg('seed', ''), rough: arg('rough') === '1' } }); w.once('message', ok); w.once('error', no);
  })))).flat();
  const line = (a) => ({ trips: a.length, good: pct(a, (r) => r.cls === 'ok'), late: pct(a, (r) => r.cls === 'late'), none: pct(a, (r) => r.cls === 'none'), 'timetable only': a.some((r) => r.paper !== null) ? pct(a.filter((r) => r.paper !== null), (r) => r.paper) : '-', 'first good': pct(a, (r) => r.top), 'empty card': pct(a, (r) => r.empty), 'wrong time': pct(a, (r) => r.lie), 'max live': Math.max(0, ...a.map((r) => r.stops)), 'ms p50': +q(a.map((r) => r.cpu), 0.5).toFixed(1), 'ms p95': +q(a.map((r) => r.cpu), 0.95).toFixed(1), errors: a.filter((r) => r.error).length });
  console.table(Object.fromEntries([...names.map((s) => [s, line(rows.filter((r) => r.set === s))]), ['ALL', line(rows)]]));
  for (const s of names) for (const r of rows.filter((x) => x.set === s && (x.cls !== 'ok' || x.error)).slice(0, fail)) console.log(`\n${r.text}${r.error ? `\n    ${r.error}` : ''}`);
  if (arg('json')) writeFileSync(arg('json'), JSON.stringify(rows));
} else if (!isMainThread && workerData?.names) {
  const out = [];
  for (const s of workerData.names) out.push(...await runSet(s, workerData.n, workerData.part, workerData.parts, workerData.seed, workerData.rough));
  parentPort.postMessage(out);
}
