import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildIndex } from '../web/js/data.js';
import { walkEstimate } from '../web/js/walk.js';
import { planTrips, FAR_WALK_M } from '../web/js/trip.js';
import * as tables from '../web/js/timetable.js';
import { searchTrips } from '../web/js/trip-search.js';

// A trip for «now» with the timetable and the live answers together (TEL-511).
const MIN = 60000;
const { msOf, wallOf, dataAt, busesAt, boardAt, planAt } = tables;
const paper = { ...tables, searchTrips };
const read = (p) => JSON.parse(readFileSync(new URL(`../web/data/${p}`, import.meta.url), 'utf8'));
const data = buildIndex(read('stops.json'), read('lines.json'), read('routes.json'));
const tt = read('timetable.json');
const FAVIEROU = { lat: 38.25381, lng: 21.74179, name: 'Φαβιέρου' };
const D226 = { lat: 38.26745, lng: 21.75787, name: 'Πανεπιστημίου 226' };
const busesOf = (it) => it.legs.filter((l) => l.kind === 'bus');
const hm = (ms) => { const { min } = wallOf(ms); return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`; };

// The stops answer with the timetable (nothing is live); change(rows, code) → other rows, null = no answer.
function liveAt(now, change = (rows) => rows) {
  const d = dataAt(data, tt, now), board = boardAt(d, tt, now, now + 75 * MIN);
  const asked = [];
  const fetchLive = async (code) => {
    asked.push(code);
    const rows = change((await board(code)).vehicles.map((v) => ({ ...v })), code);
    if (!rows) throw new Error('down');
    return { fetchedAt: now, vehicles: rows };
  };
  return { asked, fetchLive };
}
const plan = (now, live, opts = {}) => planTrips(data, opts.from || FAVIEROU, D226, {
  now, timetable: tt, paper, ...opts, deps: { walkEstimate, walkRoute: async (a, b) => walkEstimate(a, b), fetchLive: live.fetchLive },
});
const DAY = msOf('2027-01-12', 11 * 60 + 20);
const SOUTH = { lat: 38.21787, lng: 21.74437 }; // needs a longer ride, so there is a choice of buses

test('25/12 at 16:00: no bus now, the next one is the 601 of 22:14; asking for that time finds the same bus', async () => {
  const now = msOf('2026-12-25', 16 * 60);
  const res = await plan(now, liveAt(now));
  assert.equal(res.reason, 'no-bus-now');
  assert.ok(!res.itineraries.some((i) => i.kind !== 'walk'));
  const n = res.nextBus;
  assert.equal(n.lineCode, '601');
  assert.match(hm(n.at), /^22:1[3-5]$/);
  assert.ok(n.boardName && n.arriveAt > n.at && Number.isInteger(n.boardIndex));
  const then = await planAt({ farWalkM: FAR_WALK_M }, data, tt, FAVIEROU, D226, { mode: 'leave', at: n.at - 30 * MIN }, { deps: { walkEstimate, walkRoute: async (a, b) => walkEstimate(a, b) } });
  const bus = then.itineraries.flatMap(busesOf).find((l) => l.lineCode === n.lineCode);
  assert.ok(Math.abs(bus.departAt - n.at) < 2 * MIN);
});

test('after the last bus of the day: no next bus', async () => {
  const now = msOf('2026-12-25', 23 * 60 + 30);
  const res = await plan(now, liveAt(now));
  assert.equal(res.reason, 'no-bus-now');
  assert.equal(res.nextBus, null);
});

test('holidays: the buses are those of the day, not of a normal weekday', async () => {
  const now = msOf('2026-12-28', 11 * 60 + 20); // Monday, holiday timetable
  const runs = busesAt(dataAt(data, tt, now), tt, now);
  const res = await plan(now, liveAt(now, () => null), { from: SOUTH });
  const legs = res.itineraries.flatMap(busesOf);
  assert.ok(legs.length);
  for (const l of legs) {
    const r = data.routeByCode.get(l.routeCode);
    const dep = l.departAt - r.legSec.slice(0, l.boardIndex).reduce((a, b) => a + b, 0) * 1000;
    assert.ok(runs.get(l.routeCode).some((t) => Math.abs(t - dep) < 1000), l.lineCode);
  }
});

test('live fails everywhere: the times of the timetable, marked scheduled, never live', async () => {
  const live = liveAt(DAY, () => null);
  const res = await plan(DAY, live, { from: SOUTH });
  const buses = res.itineraries.filter((i) => i.kind !== 'walk');
  assert.ok(buses.length);
  assert.equal(res.liveFailed, live.asked.length);
  for (const it of buses) {
    assert.ok(it.arriveAt);
    assert.equal(it.leaveSource, 'scheduled');
    for (const l of busesOf(it)) { assert.equal(l.departSource, 'scheduled'); assert.equal(l.vehicle, null); }
  }
});

test('without the timetable, or on a day it does not cover, the plan has only the live answers', async () => {
  const live = () => liveAt(DAY, () => null);
  for (const opts of [{ timetable: null }, { paper: undefined }, { timetable: { ...tt, validTo: '2027-01-10' } }]) {
    const res = await plan(DAY, live(), { from: SOUTH, ...opts });
    assert.ok(!res.itineraries.some((i) => i.kind !== 'walk' && i.arriveAt != null));
    assert.ok(!('nextBus' in res));
  }
  const res = await plan(DAY, liveAt(DAY), { from: SOUTH, timetable: null });
  assert.ok(res.itineraries.some((i) => i.kind !== 'walk' && i.arriveAt != null));
});

test('a live time replaces the one of the timetable; a bus that is not listed any more is out', async () => {
  const before = (await plan(DAY, liveAt(DAY))).itineraries[0];
  const leg = busesOf(before)[0], bus = leg.departAt;
  const same = (v) => v.routeCode === leg.routeCode && !v.live;
  // the same trip, 4 minutes late: every stop says so
  const first = (code) => { const i = data.routeByCode.get(leg.routeCode).stops.indexOf(code); const off = (k) => data.routeByCode.get(leg.routeCode).legSec.slice(0, k).reduce((a, b) => a + b, 0) * 1000; return bus - off(leg.boardIndex) + off(i); };
  const isIt = (v, code) => same(v) && Math.abs(DAY + v.etaSec * 1000 - first(code)) < 1000;
  const late = await plan(DAY, liveAt(DAY, (rows, code) => rows.map((v) => (isIt(v, code) ? { ...v, etaSec: v.etaSec + 240, live: true, vehicleCode: 'V1', lat: 38.2, lng: 21.7 } : v))));
  const it = late.itineraries.flatMap(busesOf).find((l) => l.routeCode === leg.routeCode && l.departSource === 'live');
  assert.equal(Math.round((it.departAt - bus) / 1000), 240);
  const gone = await plan(DAY, liveAt(DAY, (rows, code) => rows.filter((v) => !isIt(v, code))));
  assert.ok(!gone.itineraries.flatMap(busesOf).some((l) => l.routeCode === leg.routeCode && Math.abs(l.departAt - bus) < MIN));
  assert.ok(gone.itineraries.some((i) => i.kind !== 'walk' && i.arriveAt != null)); // another bus takes the place
});

test('the refresh: 20 s later, with the same buses, the same options in the same order', async () => {
  // From the last one, one of the buses needs the user to leave within 19 s: 20 s later a bus after it is added, below.
  for (const from of [FAVIEROU, SOUTH, { lat: 38.23683, lng: 21.73363 }]) {
    const missed = from !== FAVIEROU && from !== SOUTH;
    const live = (t) => { // the same clock times, seen a little later
      const l = liveAt(DAY);
      return { fetchLive: async (c) => { const r = await l.fetchLive(c); return { fetchedAt: t, vehicles: r.vehicles.map((v) => ({ ...v, etaSec: v.etaSec - (t - DAY) / 1000 })).filter((v) => v.etaSec > 0) }; } };
    };
    const a = await plan(DAY, live(DAY), { from });
    const prefer = new Map(a.itineraries.filter((i) => i.kind !== 'walk').map((i) => [i.id, busesOf(i)[0].key]));
    const b = await plan(DAY + 20000, live(DAY + 20000), { from, prefer });
    assert.ok(a.itineraries.length);
    const still = missed ? b.itineraries.slice(0, a.itineraries.length) : b.itineraries;
    assert.deepEqual(still.map((i) => i.id), a.itineraries.map((i) => i.id));
    assert.deepEqual(still.map((i) => busesOf(i).map((l) => hm(l.departAt))), a.itineraries.map((i) => busesOf(i).map((l) => hm(l.departAt))));
  }
});

test('at most 5 stops asked, 3 options, and no option without a time next to one that has it', async () => {
  for (const [i, s] of data.stops.filter((x) => data.routesByStop.has(x.code)).entries()) {
    if (i % 40) continue;
    const live = liveAt(DAY);
    const res = await plan(DAY, live, { from: { lat: s.lat, lng: s.lng } });
    assert.ok(new Set(live.asked).size === live.asked.length && live.asked.length <= 5);
    assert.ok(res.itineraries.length <= 3);
    const buses = res.itineraries.filter((x) => x.kind !== 'walk');
    assert.ok(buses.every((x) => x.arriveAt != null) || buses.every((x) => x.arriveAt == null));
  }
});

// --- the first card (before the live answers) ---
const never = () => new Promise(() => {});
const quick = async (ms) => { await new Promise((r) => { setTimeout(r, ms ? 60 : 0); }); }; // the 4 s of a round, shorter
const planSlow = async (fetchLive, opts = {}) => {
  const updates = [], asked = [], walks = [];
  const res = await planTrips(data, SOUTH, D226, {
    now: DAY, timetable: tt, paper, ...opts, onUpdate: (r) => updates.push({ r, asked: asked.length, walks: walks.length }),
    deps: { walkEstimate, sleep: quick, walkRoute: async (a, b) => { walks.push(`${a.lat},${a.lng}>${b.lat},${b.lng}`); return walkEstimate(a, b); }, fetchLive: (c) => { asked.push(c); return fetchLive(c); } },
  });
  return { res, updates, asked, walks };
};
const liveBuses = () => liveAt(DAY, (rows) => rows.map((v, i) => ({ ...v, live: true, vehicleCode: `V${i}`, lat: 38.2, lng: 21.7 }))).fetchLive;

test('the first card comes from the timetable, before any stop is asked, with nothing live in it', async () => {
  const { res, updates, walks } = await planSlow(liveBuses());
  const first = updates[0];
  assert.equal(first.asked, 0);
  assert.equal(first.walks, 0);
  assert.ok(first.r.itineraries.some((i) => i.kind !== 'walk' && i.arriveAt != null));
  assert.ok(!('nextBus' in first.r) && !first.r.reason);
  for (const l of first.r.itineraries.flatMap(busesOf)) { assert.equal(l.departSource, 'scheduled'); assert.equal(l.vehicle, null); }
  assert.ok(res.itineraries.flatMap(busesOf).some((l) => l.departSource === 'live'));
  assert.ok(walks.length <= 6 && new Set(walks).size === walks.length); // no walking leg asked twice
  // the same buses: the options of the first card keep their places
  const same = await planSlow(liveAt(DAY).fetchLive);
  assert.deepEqual(same.res.itineraries.map((i) => i.id), same.updates[0].r.itineraries.map((i) => i.id));
});

test('no first card on a refresh, without a timetable, or when no bus is near: that waits for the stops', async () => {
  for (const opts of [{ refresh: true }, { timetable: null }]) {
    const { updates } = await planSlow(liveAt(DAY).fetchLive, opts);
    assert.ok(updates.length && updates[0].asked > 0);
  }
  const now = msOf('2026-12-25', 16 * 60), { updates, res } = await planSlow(liveAt(now).fetchLive, { now });
  assert.ok(updates[0].asked > 0);
  assert.equal(res.reason, 'no-bus-now');
});

test('a stop that never answers: the plan goes on without it', async () => {
  const ok = liveAt(DAY).fetchLive;
  let n = 0;
  const { res, asked } = await planSlow((c) => (n++ ? ok(c) : never()));
  assert.equal(asked.length, 5);
  assert.equal(res.liveFailed, 1);
  assert.ok(res.itineraries.some((i) => i.kind !== 'walk' && i.arriveAt != null));
});

test('no stop of the first round answers: no second round, the timetable stays, marked scheduled', async () => {
  for (const fetchLive of [never, async () => { throw new Error('down'); }]) {
    const { res, asked, updates } = await planSlow(fetchLive);
    assert.equal(asked.length, 3);
    assert.equal(res.liveFailed, 3);
    assert.deepEqual(res.itineraries.map((i) => i.id), updates[0].r.itineraries.map((i) => i.id));
    for (const l of res.itineraries.flatMap(busesOf)) assert.equal(l.departSource, 'scheduled');
  }
});
