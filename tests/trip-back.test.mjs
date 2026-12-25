import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildIndex } from '../web/js/data.js';
import { msOf, dataAt, busesAt } from '../web/js/timetable.js';
import { offsetsOf } from '../web/js/trip-search.js';
import { findBack, backNote, backKey, BACK_CHECKED, SOON_MS, GAPS } from '../web/js/trip-back.js';
import { tripModel } from '../web/js/trip-view.js';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const tt = read('web/data/timetable.json');
const data = buildIndex(read('web/data/stops.json'), read('web/data/lines.json'), read('web/data/routes.json'));
const walk = (a, b) => { const m = Math.hypot((a.lat - b.lat) * 111e3, (a.lng - b.lng) * 87e3) * 1.3; return { seconds: m / 1.3, meters: m }; };
const at = (ymd, hhmm) => { const [a, b] = hhmm.split(':').map(Number); return msOf(ymd, a * 60 + b); };
const trip = (from, to, arriveAt) => ({ id: 'x', kind: 'direct', arriveAt, legs: [{ kind: 'walk', from }, { kind: 'walk', to }] });
const say = (it) => backNote(findBack(data, tt, it, { walk }), it);
const stops = data.stops.filter((s) => data.routesByStop.has(s.code));
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pairs = [];
while (pairs.length < 60) { const a = stops[(rnd() * stops.length) | 0], b = stops[(rnd() * stops.length) | 0]; if (walk(a, b).meters > 1900) pairs.push([a, b]); }

test('off for users until the timetable is checked after the holidays', () => assert.equal(BACK_CHECKED, false));

test('the bus it names exists, at that stop, never earlier than the time it says, and is not of a line with gaps', () => {
  let n = 0;
  for (const day of ['2027-01-12', '2027-01-10']) {
    const d = dataAt(data, tt, at(day, '12:00')), buses = busesAt(d, tt, at(day, '12:00'));
    for (const [a, b] of pairs) {
      const r = say(trip(a, b, at(day, '20:30')));
      if (!r || r.gone) continue;
      n++;
      assert.ok(!(r.lineCode in GAPS));
      const passes = d.routes.filter((x) => x.lineCode === r.lineCode).flatMap((x) => x.stops.flatMap((c, i) => {
        const s = data.stopByCode.get(c);
        return (s.displayName || s.name) === r.stopName ? (buses.get(x.code) || []).map((t) => (t + offsetsOf(x)[i] * 1000 - r.at) / 60000) : [];
      }));
      assert.ok(passes.some((m) => (r.atTerminus ? m === 0 : m >= 3 && m < 25)), `${r.lineCode} ${r.stopName}`);
      assert.ok(r.at > at(day, '20:30') && r.at - at(day, '20:30') <= SOON_MS);
    }
  }
  assert.ok(n >= 10, String(n));
});

test('it keeps quiet in the day, for a walk, near places, and days without a timetable', () => {
  for (const [a, b] of pairs.slice(0, 25)) for (const h of ['09:00', '12:00']) assert.equal(say(trip(a, b, at('2027-01-12', h))), null);
  const [a, b] = pairs.find(([x, y]) => say(trip(x, y, at('2027-01-12', '21:00'))));
  assert.equal(say({ ...trip(a, b, at('2027-01-12', '21:00')), kind: 'walk' }), null);
  assert.equal(say(trip(a, { lat: a.lat + 0.003, lng: a.lng }, at('2027-01-12', '21:00'))), null);
  assert.equal(say(trip(a, b, at('2027-09-12', '21:00'))), null);
  assert.equal(findBack(data, null, trip(a, b, at('2027-01-12', '21:00')), { walk }), null);
});

test('after midnight it is still the evening before; the last bus is gone', () => {
  const [a, b] = pairs.find(([x, y]) => say(trip(x, y, at('2027-01-12', '21:00')))?.gone === false);
  const late = trip(a, b, at('2027-01-13', '01:30'));
  assert.match(backKey(late), /^2027-01-12\|/);
  assert.equal(say(late).gone, true);
});

test('doubt: a line that may still run, or a later bus we are not sure of, means no word', () => {
  const T = 1e12, H = 3600000, last = { leaveAt: T, busAt: T, at: T, leg: { bi: 0, route: { lineCode: '601' }, board: { name: 'Α' } } };
  const it = (arriveAt) => ({ kind: 'direct', arriveAt });
  const none = { last, latest: T, until: -Infinity };
  assert.equal(backNote(none, it(T - H)).gone, false);
  assert.equal(backNote(none, it(T - 5 * H)), null);
  assert.equal(backNote(none, it(T + H)).gone, true);
  assert.equal(backNote({ ...none, until: T + H }, it(T - H)), null);
  assert.equal(backNote({ ...none, until: T + 2 * H }, it(T + H)), null);
  assert.equal(backNote({ ...none, latest: T + H }, it(T - H)), null);
  assert.equal(backNote({ ...none, latest: T + 2 * H }, it(T + H)), null);
  assert.equal(backNote({ ...none, latest: T + H }, it(T + 2 * H)).at, null);
});

test('the words on the card: «~» only where the time is an estimate', () => {
  const base = { id: 'x', kind: 'walk', legs: [{ kind: 'walk', from: {}, to: {}, seconds: 60, meters: 80 }], leaveAt: 0, arriveAt: 60000 };
  const b = { gone: false, at: at('2027-01-12', '22:05'), atTerminus: false, lineCode: '601', stopName: 'Πρυτανεία' };
  const text = (back) => tripModel({ ...base, back }, 0, 'Χ').back;
  assert.deepEqual(text(b), { gone: false, text: 'Τελευταίο για πίσω: ~22:05', line: '601', where: 'από «Πρυτανεία»' });
  assert.equal(text({ ...b, atTerminus: true }).text, 'Τελευταίο για πίσω: 22:05');
  assert.equal(text({ ...b, gone: true }).text, 'Δεν έχει λεωφορείο για πίσω. Το τελευταίο είναι στις ~22:05.');
  assert.equal(text({ ...b, gone: true, at: null }).text, 'Δεν έχει λεωφορείο για πίσω.');
  assert.equal(text(null), null);
});
