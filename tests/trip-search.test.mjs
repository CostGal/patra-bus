import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildIndex } from '../web/js/data.js';
import { haversine } from '../web/js/geo.js';
import { walkEstimate } from '../web/js/walk.js';
import { planTrips, retime, FAR_WALK_M } from '../web/js/trip.js';
import { msOf, dataAt, busesAt, planAt, ARRIVE_MARGIN_MS } from '../web/js/timetable.js';
import { searchTrips, LATER_MS, EARLIER_MS } from '../web/js/trip-search.js';

const MIN = 60000;
const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

// ---- a small made-up town: stops on a line, 1 km apart; times in minutes from 0
const LAT = 38.24, LNG = 21.73, KM = 1 / 111.32;
const town = (stops, routes) => {
  const list = Object.entries(stops).map(([code, km]) => ({ code, name: code, lat: LAT + km * KM, lng: LNG }));
  const rs = Object.entries(routes).map(([code, [lineCode, codes, min]]) => ({ code, lineCode, stops: codes, legSec: min.map((m) => m * 60), confidence: 1 }));
  const routesByStop = new Map();
  for (const r of rs) for (const c of new Set(r.stops)) (routesByStop.get(c) || routesByStop.set(c, []).get(c)).push(r);
  return { stops: list, stopByCode: new Map(list.map((s) => [s.code, s])), routes: rs, routesByStop };
};
const buses = (o) => new Map(Object.entries(o).map(([r, m]) => [r, m.map((x) => x * MIN)]));
const spot = (km) => ({ lat: LAT + km * KM, lng: LNG });
const find = (d, b, from, to, o = {}) => searchTrips(d, b, spot(from), spot(to), { mode: 'leave', at: 0, horizonMs: 180 * MIN, walk: walkEstimate, ...o });
const lines = (c) => (c.kind === 'transfer' ? `${c.a.route.code}>${c.b.route.code}` : c.route.code);

test('the bus that runs wins over the nearer stop without one', () => {
  const d = town({ '01': 0.05, '02': 0.6, '09': 5 }, { near: ['1', ['01', '09'], [10]], other: ['2', ['02', '09'], [10]] });
  const [c] = find(d, buses({ near: [170], other: [20] }), 0, 5);
  assert.equal(c.route.code, 'other');
  assert.equal(c.board.code, '02');
  assert.equal(c.arriveAt, 30 * MIN);
});

test('leave: 2 minutes to spare before the first bus', () => {
  const d = town({ '01': 0, '09': 5 }, { r: ['1', ['01', '09'], [10]] });
  assert.equal(find(d, buses({ r: [1, 30] }), 0, 5)[0].arriveAt, 40 * MIN);
  assert.equal(find(d, buses({ r: [2, 30] }), 0, 5)[0].leaveAt, 0);
});

test('arrive: the latest start that is there in time, the same stops with an earlier bus second', () => {
  const d = town({ '01': 0, '09': 5 }, { r: ['1', ['01', '09'], [10]] });
  const got = find(d, buses({ r: [60, 80, 90, 95] }), 0, 5, { mode: 'arrive', at: 100 * MIN });
  assert.deepEqual(got.map((c) => c.arriveAt / MIN), [100, 90, 70]);
  assert.equal(got[0].leaveAt, 88 * MIN);
});

test('a change on foot: up to 300 m, and the bus that is caught in time', () => {
  const at = (gap) => town({ '01': 0, '05': 5, '06': 5 + gap, '09': 9 }, { a: ['1', ['01', '05'], [10]], b: ['2', ['06', '09'], [10]] });
  const b = buses({ a: [5], b: [15, 17, 24] });
  const [c] = find(at(0.25), b, 0, 9); // off at 15, 4 min on foot: the 24
  assert.equal(c.kind, 'transfer');
  assert.deepEqual([c.x1.code, c.x2.code, c.arriveAt], ['05', '06', 34 * MIN]);
  assert.equal(find(at(0.35), b, 0, 9).length, 0);
  const same = town({ '01': 0, '05': 5, '09': 9 }, { a: ['1', ['01', '05'], [10]], b: ['2', ['05', '09'], [10]] });
  assert.equal(find(same, buses({ a: [5], b: [15.5, 17] }), 0, 9)[0].arriveAt, 27 * MIN); // half a minute is not enough
});

test('of two first buses that reach the same second one, the later', () => {
  const d = town({ '01': 0, '05': 5, '09': 9 }, { a: ['1', ['01', '05'], [10]], b: ['2', ['05', '09'], [10]] });
  const got = find(d, buses({ a: [5, 25], b: [50] }), 0, 9);
  assert.equal(got.length, 1);
  assert.equal(got[0].leaveAt, 23 * MIN);
});

test('three options are three trips, not three ways to change between the same buses', () => {
  const d = town({ '01': 0, '05': 5, '06': 6, '07': 7, '09': 11 }, { a: ['1', ['01', '05', '06', '07'], [10, 2, 2]], b: ['2', ['05', '06', '07', '09'], [2, 2, 10]], c: ['3', ['06', '09'], [12]] });
  const got = find(d, buses({ a: [5], b: [20], c: [22] }), 0, 11);
  assert.equal(got.length, 1);
});

test('a change that does not win 5 minutes from a direct bus is not shown', () => {
  const d = town({ '01': 0, '05': 5, '09': 9 }, { a: ['1', ['01', '05'], [10]], b: ['2', ['05', '09'], [10]], direct: ['3', ['01', '09'], [30]] });
  assert.deepEqual(find(d, buses({ a: [5], b: [20], direct: [4] }), 0, 9).map(lines), ['direct']);
  assert.deepEqual(find(d, buses({ a: [5], b: [20], direct: [15] }), 0, 9).map(lines), ['a>b', 'direct']);
});

test('over 1 km on foot goes after the others; stops farther than 800 m only when there is nothing nearer', () => {
  const d = town({ '01': 0.1, '02': 0.7, '08': 8.3, '09': 9 }, { near: ['1', ['01', '09'], [30]], far: ['2', ['02', '08'], [10]] });
  const got = find(d, buses({ near: [10], far: [20] }), 0, 9);
  assert.deepEqual(got.map(lines), ['near', 'far']);
  assert.ok(got[1].walkM > FAR_WALK_M);
  const e = town({ '01': 1.2, '09': 9 }, { r: ['1', ['01', '09'], [20]] });
  assert.equal(find(e, buses({ r: [40] }), 0, 9)[0].board.code, '01');
  assert.equal(find(e, buses({ r: [40] }), -0.5, 9).length, 0);
});

test('less walking: the nearer stop, although the bus is later', () => {
  const d = town({ '01': 0.02, '02': 0.6, '09': 9 }, { a: ['1', ['01', '09'], [30]], b: ['2', ['02', '09'], [20]] });
  const b = buses({ a: [15], b: [20] });
  assert.equal(lines(find(d, b, 0, 9)[0]), 'b');
  assert.equal(lines(find(d, b, 0, 9, { lessWalk: true })[0]), 'a');
});

// ---- the real timetable
const tt = read('web/data/timetable.json');
const data = buildIndex(read('web/data/stops.json'), read('web/data/lines.json'), read('web/data/routes.json'));
const deps = { fetchLive: () => { throw new Error('live asked'); }, walkRoute: async (a, b) => walkEstimate(a, b), walkEstimate };
const served = data.stops.filter((s) => data.routesByStop.has(s.code));

test('Patras: the trip on screen has the times of the trip that was found', async () => {
  let changes = 0, n = 0;
  for (const mode of ['leave', 'arrive']) {
    for (let i = 0; i < 40; i++) {
      const from = served[(i * 137) % served.length], to = served[(i * 311 + 90) % served.length];
      if (haversine(from, to) < 1500) continue;
      const at = msOf('2027-01-12', 480 + i * 17), limit = mode === 'arrive' ? at - ARRIVE_MARGIN_MS : at;
      const d = dataAt(data, tt, at);
      const got = searchTrips(d, busesAt(d, tt, at), from, to, { mode, at: limit, horizonMs: 180 * MIN, walk: walkEstimate });
      const near = (a, b) => assert.ok(Math.abs(a - b) < 1500, `${mode} ${i}: ${new Date(a).toISOString()} ${new Date(b).toISOString()}`);
      const its = (await planAt({ planTrips, retime }, data, tt, from, to, { mode, at }, { deps })).itineraries.filter((x) => x.kind !== 'walk');
      if (!got.length) { assert.equal(its.length, 0); continue; }
      n++;
      const spread = got.map((c) => (mode === 'arrive' ? got[0].leaveAt - c.leaveAt : c.arriveAt - got[0].arriveAt));
      assert.ok(spread.every((s) => s <= (mode === 'arrive' ? EARLIER_MS : LATER_MS)));
      for (const c of got) assert.ok(mode === 'arrive' ? c.arriveAt <= limit : c.leaveAt >= limit);
      for (const it of its) {
        const codes = it.legs.filter((l) => l.kind === 'bus').map((l) => l.routeCode).join('>');
        const c = got.find((x) => lines(x) === codes && Math.abs(x.leaveAt - it.leaveAt) < 1500);
        assert.ok(c, `${mode} ${i}: ${codes} was not found by the search`);
        near(it.arriveAt, c.arriveAt);
        if (it.kind === 'transfer') { changes++; assert.equal(it.transfer.waitSource, 'scheduled'); }
      }
    }
  }
  assert.ok(n > 40 && changes > 20, `${n} trips, ${changes} changes`);
});

test('Christmas: the 14:10 from Ερμού is found from 570 m away', () => {
  const at = msOf('2026-12-25', 13 * 60 + 50), d = dataAt(data, tt, at);
  const from = { lat: 38.24227, lng: 21.73043 }; // near Ψηλά Αλώνια
  const got = searchTrips(d, busesAt(d, tt, at), from, { lat: 38.26745, lng: 21.75787 }, { mode: 'leave', at, horizonMs: 180 * MIN, walk: walkEstimate });
  assert.equal(got[0]?.route?.code, '6011');
});

test('trip-search.js is pure', () => {
  const src = readFileSync(new URL('../web/js/trip-search.js', import.meta.url), 'utf8');
  assert.deepEqual([...src.matchAll(/^import .* from '(.+)';/gm)].map((m) => m[1]).sort(), ['./geo.js', './trip.js']);
  assert.ok(!/\bfetch\(|document|localStorage|setTimeout|setInterval|Date\.now/.test(src));
});
