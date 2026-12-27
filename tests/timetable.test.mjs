import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildIndex } from '../web/js/data.js';
import { planTrips, retime } from '../web/js/trip.js';
import { wallOf, msOf, addDays, serviceOf, coversDay, dataAt, boardAt, planAt, isAtTerminus, nextAtStop, ARRIVE_MARGIN_MS } from '../web/js/timetable.js';
import { build } from '../scripts/build-timetable.mjs';
import { whenText, dayText, daysFrom } from '../web/js/when.js';
import { optionsModel } from '../web/js/trip-view.js';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const tt = read('web/data/timetable.json');
const data = buildIndex(read('web/data/stops.json'), read('web/data/lines.json'), read('web/data/routes.json'));
const at = (ymd, hhmm) => { const [a, b] = hhmm.split(':').map(Number); return msOf(ymd, a * 60 + b); };
const est = (a, b) => { const m = Math.hypot((a.lat - b.lat) * 111e3, (a.lng - b.lng) * 87e3) * 1.3; return { seconds: m / 1.3, meters: m, geometry: null, source: 'estimate' }; };
const deps = { fetchLive: () => { throw new Error('live asked'); }, walkRoute: async (a, b) => est(a, b), walkEstimate: est };
const ERMOU = { lat: 38.2466, lng: 21.7346 }, S1011 = data.stopByCode.get('1011'), HOSPITAL = data.stopByCode.get(data.routeByCode.get('6011').stops.at(-1));
const plan = (when, to = S1011, opts = {}, from = ERMOU) => planAt({ planTrips, retime }, data, tt, from, to, when, { deps, ...opts });
const busOf = (it) => it.legs.find((l) => l.kind === 'bus');

test('the data file is what the script builds from its source', () => {
  const { skipped, ...doc } = build(read('scripts/timetables/patras.json'), read('web/data/routes.json').routes, (c) => data.stopByCode.get(c)?.name);
  assert.deepEqual(JSON.parse(JSON.stringify(doc)), tt);
});

test('Athens time: winter, summer and the nights the clocks change', () => {
  for (const [d, min] of [['2026-12-28', 485], ['2027-07-01', 485], ['2027-03-28', 600], ['2027-03-28', 60], ['2027-10-31', 600]]) {
    assert.deepEqual(wallOf(msOf(d, min)), { ymd: d, min }, `${d} ${min}`);
  }
  assert.equal(new Date(msOf('2026-12-28', 485)).toISOString(), '2026-12-28T06:05:00.000Z');
  assert.deepEqual(wallOf(msOf('2026-12-28', 1440)), { ymd: '2026-12-29', min: 0 });
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('the service of each day', () => {
  const use = (d) => serviceOf(tt, d).use;
  assert.deepEqual(['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28', '2026-12-31', '2027-01-08', '2027-01-09'].map(use),
    ['holiday', 'none', 'sunday', 'sunday', 'holiday', 'saturday', 'weekday', 'saturday']);
  assert.equal(serviceOf(tt, '2026-12-27').natural, true);
  assert.equal(serviceOf(tt, '2026-12-26').natural, false);
  assert.equal(coversDay(tt, '2027-06-16'), false);
});

test('the board of a terminus has the printed times; a later stop has them plus the ride', async () => {
  const from = at('2026-12-28', '08:00');
  const d = dataAt(data, tt, from);
  const r = d.routeByCode.get('6011');
  const list = async (code) => (await boardAt(d, tt, from, from + 36e5)(code)).vehicles.filter((v) => v.routeCode === '6011');
  const first = await list(r.stops[0]);
  assert.deepEqual(first.map((v) => 480 + v.etaSec / 60), tt.services.holiday['6011'].filter((m) => m >= 480 && m <= 540));
  assert.ok(first.every((v) => v.live === false && v.vehicleCode === null));
  const second = await list(r.stops[1]);
  assert.ok(second.some((v) => v.etaSec === first[0].etaSec + r.legSec[0]));
});

test('after midnight the last buses of the day before still count; 31/12 stops at 20:00', async () => {
  const from = at('2026-12-29', '00:00');
  const d = dataAt(data, tt, from);
  const late = (await boardAt(d, tt, from, from + 36e5)(d.routeByCode.get('6011').stops[3])).vehicles;
  assert.ok(late.length > 0);
  const nye = at('2026-12-31', '20:01');
  const e = dataAt(data, tt, nye);
  assert.equal((await boardAt(e, tt, nye, at('2026-12-31', '23:00'))(e.routeByCode.get('6011').stops[0])).vehicles.length, 0);
});

test('a route stored backwards is turned round', () => {
  const d = dataAt(data, tt, at('2026-12-28', '10:00'));
  assert.equal(d.routeByCode.get('2015').stops[0], tt.start['2015']);
  assert.equal(d.routeByCode.get('2015').stops.length, data.routeByCode.get('2015').stops.length);
  assert.equal(data.routeByCode.get('2015').stops.at(-1), tt.start['2015'], 'the app data is not touched');
});

test('leave at: never before the chosen time, all from the timetable, no live request', async () => {
  const t0 = at('2026-12-28', '14:00');
  const res = await plan({ mode: 'leave', at: t0 });
  assert.equal(res.reason, null);
  const buses = res.itineraries.filter((i) => i.kind !== 'walk');
  assert.ok(buses.length > 0);
  const arr = res.itineraries.map((i) => i.arriveAt);
  assert.ok(Math.max(...arr) - Math.min(...arr) <= 60 * 60e3);
  for (const it of buses) {
    assert.ok(it.leaveAt >= t0);
    assert.equal(busOf(it).departSource, 'scheduled');
    const m = optionsModel([it], t0, 'x', { mode: 'leave', at: t0 })[0];
    assert.equal(/περίπου/.test(m.title.text), !isAtTerminus(busOf(it)));
    assert.ok(!m.steps.some((s) => s.tile));
  }
});

test('arrive by: the latest bus that is there 5 minutes before; the next one would be too late', async () => {
  const limit = at('2026-12-28', '09:00');
  const res = await plan({ mode: 'arrive', at: limit }, HOSPITAL);
  const its = res.itineraries.filter((i) => i.kind === 'direct');
  assert.ok(its.length > 0);
  for (const it of its) {
    assert.ok(it.arriveAt <= limit - ARRIVE_MARGIN_MS);
    const b = busOf(it);
    const next = b.departures.find((x) => x.departAt > b.departAt);
    // the same line may come twice, with another bus: only its latest one has no later bus in time
    if (next && !its.some((x) => busOf(x).routeCode === b.routeCode && x.leaveAt > it.leaveAt)) assert.ok(next.departAt + (it.arriveAt - b.departAt) > limit - ARRIVE_MARGIN_MS);
  }
  const leaves = its.map((i) => i.leaveAt);
  assert.ok(Math.max(...leaves) - Math.min(...leaves) <= 45 * 60e3);
  assert.deepEqual(leaves, [...leaves].sort((a, b) => b - a));
});

test('Christmas: no bus to a usual stop, but the hospital trip is found', async () => {
  const far = data.stopByCode.get(data.routeByCode.get('5014').stops.at(-1));
  assert.equal((await plan({ mode: 'leave', at: at('2026-12-25', '14:00') }, far)).reason, 'no-service');
  const h = await plan({ mode: 'leave', at: at('2026-12-25', '13:30') }, HOSPITAL);
  assert.equal(wallOf(busOf(h.itineraries.find((i) => i.kind !== 'walk')).departAt - 0).ymd, '2026-12-25');
  assert.equal((await plan({ mode: 'leave', at: at('2026-12-28', '02:00') }, far)).reason, 'no-bus');
});

test('texts: the pill, the day line and the days on offer', () => {
  assert.equal(whenText(null), 'Τώρα');
  assert.equal(whenText({ mode: 'leave', at: at('2026-12-28', '14:00') }), 'Φύγε στις 14:00');
  assert.equal(whenText({ mode: 'arrive', at: at('2026-12-28', '09:05') }), 'Φτάσε ως 09:05');
  assert.equal(dayText({ ...serviceOf(tt, '2026-12-26'), ymd: '2026-12-26' }), 'Σάββατο 26/12 · Δρομολόγια Κυριακής');
  assert.equal(dayText({ ...serviceOf(tt, '2027-01-11'), ymd: '2027-01-11' }), 'Δευτέρα 11/1');
  assert.equal(daysFrom(tt, at('2026-12-24', '12:00')).length, 5);
  assert.deepEqual(daysFrom(tt, at('2027-06-15', '12:00')), ['2027-06-15']);
  assert.deepEqual(daysFrom(null), []);
});

test('street walks: asked once each, at most 6, and the trip still fits when they are longer', async () => {
  const limit = at('2026-12-28', '14:00');
  for (const mode of ['leave', 'arrive']) {
    const asked = [];
    const slow = { ...deps, walkRoute: async (a, b) => { asked.push(`${a.lat},${a.lng}>${b.lat},${b.lng}`); const w = est(a, b); return { ...w, seconds: w.seconds * 1.5, meters: w.meters * 1.5, source: 'osrm' }; } };
    const res = await plan({ mode, at: limit }, HOSPITAL, { deps: slow });
    assert.ok(asked.length > 0 && asked.length <= 6 && new Set(asked).size === asked.length);
    assert.ok(res.itineraries.length > 0);
    assert.equal(res.itineraries[0].legs[0].source, 'osrm');
    for (const it of res.itineraries) assert.ok(mode === 'arrive' ? it.arriveAt <= limit - ARRIVE_MARGIN_MS : it.leaveAt >= limit);
  }
  const ctl = new AbortController(); ctl.abort();
  await assert.rejects(plan({ mode: 'leave', at: limit }, HOSPITAL, { signal: ctl.signal }), { name: 'AbortError' });
});

test('a near walk comes first; each option has its own id', async () => {
  const t0 = at('2026-12-28', '14:00'), near = { lat: ERMOU.lat + 0.004, lng: ERMOU.lng };
  for (const mode of ['leave', 'arrive']) {
    const first = (await plan({ mode, at: t0 }, near)).itineraries[0];
    assert.equal(first.kind, 'walk');
    if (mode === 'arrive') assert.equal(first.arriveAt, t0 - ARRIVE_MARGIN_MS); else assert.equal(first.leaveAt, t0);
    for (const to of [S1011, HOSPITAL]) {
      const ids = (await plan({ mode, at: t0 }, to)).itineraries.map((i) => i.id);
      assert.equal(new Set(ids).size, ids.length);
    }
  }
});

test('now: no option starts in the past, another trip is looked for, too-late when none is left', async () => {
  const t0 = at('2026-12-28', '10:05'), when = { mode: 'arrive', at: t0 };
  const free = (await plan(when)).itineraries;
  const now = free[0].leaveAt - 60e3; // only the latest start is still possible
  const res = await plan(when, S1011, { now });
  assert.equal(res.itineraries[0].id, free[0].id);
  assert.ok(free.some((i) => i.leaveAt < now) && res.itineraries.every((i) => i.leaveAt >= now));
  assert.equal((await plan(when, S1011, { now: at('2026-12-28', '10:00') })).reason, 'too-late');
  const near = { lat: ERMOU.lat + 0.004, lng: ERMOU.lng };
  assert.equal((await plan(when, near, { now: at('2026-12-28', '09:59') })).reason, 'too-late');
  // leave: a time that has passed counts from now
  const later = at('2026-12-28', '10:20');
  const go = await plan({ mode: 'leave', at: t0 }, S1011, { now: later });
  assert.ok(go.itineraries.length > 0 && go.itineraries.every((i) => i.leaveAt >= later));
  assert.equal((await plan({ mode: 'leave', at: t0 }, near, { now: later })).itineraries[0].leaveAt, later);
  // nothing to be late for: the usual reasons; a now that does not bind changes nothing
  const far = data.stopByCode.get(data.routeByCode.get('5014').stops.at(-1));
  assert.equal((await plan({ mode: 'leave', at: at('2026-12-25', '14:00') }, far, { now: at('2026-12-25', '13:00') })).reason, 'no-service');
  assert.deepEqual(await plan(when, S1011, { now: at('2026-12-28', '06:00') }), await plan(when));
});

test('outside the city, and a place without stops', async () => {
  const t0 = at('2026-12-28', '14:00');
  assert.equal((await plan({ mode: 'leave', at: t0 }, { lat: 37.98, lng: 23.73 })).reason, 'outside-to');
  assert.equal((await plan({ mode: 'leave', at: t0 }, S1011, {}, { lat: 37.98, lng: 23.73 })).reason, 'outside-from');
});

test('timetable.js is pure', () => {
  const src = readFileSync(new URL('../web/js/timetable.js', import.meta.url), 'utf8');
  assert.deepEqual([...src.matchAll(/^import .* from '(.+)';/gm)].map((m) => m[1]).sort(), ['./geo.js', './trip-search.js', './trip.js']);
  assert.ok(!/\bfetch\(|localStorage|setTimeout|setInterval|Date\.now/.test(src));
});

// TEL-513: the stop that is never empty
const next = (code, ymd, hhmm) => nextAtStop(data, tt, code, at(ymd, hhmm));
const T601 = data.routeByCode.get('6011').stops[0];

test('next buses of a stop: printed at the terminus, an estimate further on', () => {
  const first = next(T601, '2026-12-28', '08:00');
  const x = first.buses.find((b) => b.lineCode === '601');
  assert.deepEqual([first.inDays, x.exact], [0, true]);
  assert.ok(x.min >= 480 && tt.services.holiday[x.routeCode].includes(x.min));
  const later = next('1011', '2026-12-28', '08:00');
  assert.ok(later.buses.length && later.buses.every((b) => !b.exact && b.min >= 480));
  assert.equal(new Set(later.buses.map((b) => b.lineCode)).size, later.buses.length);
});

test('next buses: late in the evening it is tomorrow; after midnight the night before still counts', () => {
  const eve = next(data.routeByCode.get('4011').stops[2], '2026-12-28', '23:50');
  assert.deepEqual([eve.inDays, eve.ymd], [1, '2026-12-29']);
  assert.ok(eve.buses[0].min < 480);
  assert.deepEqual(eve.missing, []);
  const late = next(T601, '2026-12-28', '23:59'); // the 00:00 trip of today's service is not «tomorrow»
  assert.deepEqual([late.inDays, late.buses.map((b) => b.min)], [0, [0]]);
  const night = next(data.routeByCode.get('6011').stops[3], '2026-12-29', '00:00');
  assert.equal(night.inDays, 0);
  assert.ok(night.buses[0].min < 60);
});

test('next buses: Christmas has only 601 and 609, a stop of another line waits for the 26th', () => {
  const xmas = next(T601, '2026-12-25', '19:00');
  assert.deepEqual([xmas.inDays, xmas.buses.map((b) => b.min)], [0, [22 * 60 + 10]]);
  const other = next(data.routeByCode.get('4011').stops[2], '2026-12-25', '19:00');
  assert.ok(other.inDays >= 1);
});

test('next buses: lines without all their times are named; the last stop of a route and an old file say nothing', () => {
  assert.ok(next(data.routeByCode.get('5014').stops[5], '2026-12-28', '12:00').missing.every((l) => typeof l === 'string'));
  const with502 = data.stops.find((s) => { const l = (data.routesByStop.get(s.code) || []).map((r) => r.lineCode); return l.includes('502') && l.includes('501'); });
  assert.ok(next(with502.code, '2026-12-28', '12:00').missing.includes('502'));
  const end = data.stops.find((s) => { const r = data.routesByStop.get(s.code) || []; return r.length && r.every((x) => tt.services.weekday[x.code] && !tt.start[x.code] && x.stops.indexOf(s.code) === x.stops.length - 1); });
  assert.equal(next(end.code, '2026-12-28', '12:00'), null);
  assert.equal(next('1011', '2027-07-01', '12:00'), null);
  assert.equal(nextAtStop(data, null, '1011', at('2026-12-28', '12:00')), null);
});
