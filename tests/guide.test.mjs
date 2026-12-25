import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

globalThis.document = { documentElement: {}, addEventListener() {}, visibilityState: 'visible' };
Object.defineProperty(globalThis, 'navigator', { value: { language: 'el-GR' }, configurable: true, writable: true });
const { guideStages, goodFix, rideStops, passedAt, stopsLeft, stepOver, outOfReach } = await import('../web/js/guide.js');
const { splitAt } = await import('../web/js/trip-map.js');

const NOW = 1_731_400_000_000;
// six stops 400 m apart, going north
const at = (m, east = 0) => ({ lat: 38.24 + m / 111195, lng: 21.74 + east / 87330 });
const stops = Array.from({ length: 6 }, (_, i) => ({ code: `s${i}`, displayName: `S${i}`, ...at(i * 400) }));
const data = { routeByCode: new Map([['R', { code: 'R', stops: stops.map((s) => s.code), legSec: [60, 60, 60, 60, 60] }]]), stopByCode: new Map(stops.map((s) => [s.code, s])) };
const bus = (b, a, o = {}) => ({ kind: 'bus', lineCode: '1', routeCode: 'R', board: stops[b], alight: stops[a], boardIndex: b, alightIndex: a, departAt: NOW, vehicleCode: 'V', ...o });
const walk = (from, to, meters) => ({ kind: 'walk', from, to, seconds: meters / 1.3, meters });
const trip = (last = 200) => ({ kind: 'direct', legs: [walk(at(-200), stops[0], 200), bus(0, 5), walk(stops[5], at(2000, 200), last)] });
const fix = (m, o = {}) => ({ ...at(m, o.east || 0), source: 'gps', ts: NOW, accuracy: 10, speed: null, ...o });

test('guideStages: wait, ride, the last walk when there is one, done', () => {
  assert.deepEqual(guideStages(trip()).map((s) => s.kind), ['wait', 'ride', 'walk', 'done']);
  assert.deepEqual(guideStages(trip(10)).map((s) => s.kind), ['wait', 'ride', 'done']);
  assert.deepEqual(guideStages({ kind: 'transfer', legs: [bus(0, 2), bus(2, 5)] }).map((s) => s.kind), ['wait', 'ride', 'wait', 'ride', 'done']);
  assert.deepEqual(guideStages({ kind: 'walk', legs: [walk(at(0), at(300), 300)] }).map((s) => s.kind), ['walk', 'done']);
});

test('goodFix: only a recent, precise GPS position decides', () => {
  assert.ok(goodFix(fix(0), NOW));
  assert.equal(goodFix(fix(0, { ts: NOW - 40000 }), NOW), null);
  assert.equal(goodFix(fix(0, { accuracy: 200 }), NOW), null);
  assert.equal(goodFix(fix(0, { source: 'manual' }), NOW), null);
  assert.equal(goodFix(null, NOW), null);
});

test('stopsLeft: your position first, then the bus, then typical times; it never counts back up', () => {
  const ride = rideStops(bus(0, 5), data);
  const memo = {};
  const left = (o) => stopsLeft({ ride, boardedAt: NOW, now: NOW, memo, ...o });
  assert.deepEqual(left({ fix: fix(100) }), { left: 5, source: 'you' });
  assert.deepEqual(left({ fix: fix(900) }), { left: 3, source: 'you' });
  assert.deepEqual(left({ fix: fix(780) }), { left: 3, source: 'you' }, 'a shaky fix just before the stop does not add one');
  assert.deepEqual(left({ bus: at(1300) }), { left: 2, source: 'live' });
  assert.deepEqual(left({ fix: fix(1700) }), { left: 1, source: 'you' });
  const est = (sec) => stopsLeft({ ride, boardedAt: NOW, now: NOW + sec * 1000, memo: {} });
  assert.deepEqual(est(0), { left: 5, source: 'est' });
  assert.deepEqual(est(125), { left: 3, source: 'est' });
  assert.deepEqual(est(9999), { left: 1, source: 'est' });
  assert.equal(rideStops(bus(0, 5, { orderEstimated: true }), data), null, 'no count on a stop order we are not sure of');
});

test('passedAt: a road used twice does not jump the count', () => {
  const back = [...stops, ...stops.slice(0, 5).reverse()]; // out and back along the same road
  assert.equal(passedAt(back, at(500), 0), 1);
  assert.equal(passedAt(back, at(500), 8), 8);
  assert.equal(passedAt(stops, at(500, 900), 0), null);
  const long = Array.from({ length: 12 }, (_, i) => at(i * 400));
  assert.equal(passedAt(long, at(4100), 0), 10, 'the phone was locked for ten stops');
});

test('stepOver: gets on by itself only when it is certain', () => {
  const [wait, ride] = guideStages(trip());
  const r = rideStops(wait.leg, data);
  const run = (fixes, stage = wait, next = ride, now = NOW) => { const seen = {}; return fixes.map((f) => stepOver({ stage, next, ride: r, fix: f, now, seen })); };
  const go = [fix(300, { speed: 9 }), fix(400, { speed: 9 })];
  assert.deepEqual(run([fix(0), ...go]), [false, false, true], 'at the stop, then away on the bus: the second time');
  assert.deepEqual(run(go), [false, false], 'never seen at the stop');
  assert.deepEqual(run([fix(0), fix(300, { speed: 1.4 }), fix(400, { speed: 1.4 })]), [false, false, false], 'on foot');
  assert.deepEqual(run([fix(0), fix(0, { east: 300, speed: 9 }), fix(0, { east: 400, speed: 9 })]), [false, false, false], 'another road');
  assert.deepEqual(run([fix(0), ...go], wait, ride, NOW - 300000), [false, false, false], 'the bus is five minutes away');
  assert.deepEqual(run([null, null]), [false, false], 'no location');
});

test('stepOver: gets off by itself only on foot and away from the road', () => {
  const [, ride, walkStage] = guideStages(trip());
  const r = rideStops(ride.leg, data);
  const run = (fixes, stage = ride, next = walkStage) => { const seen = {}; return fixes.map((f) => stepOver({ stage, next, ride: r, fix: f, now: NOW, seen })); };
  assert.deepEqual(run([fix(1990), fix(2000, { east: 60, speed: 1.2 }), fix(2000, { east: 80, speed: 1.2 })]), [false, false, true]);
  assert.deepEqual(run([fix(1990), fix(1990, { speed: 0 }), fix(1990, { speed: 0 })]), [false, false, false], 'the bus stands at the stop');
  assert.deepEqual(run([fix(2000, { east: 170 }), fix(2000, { east: 190 })], walkStage, { kind: 'done' }), [false, true], 'arrived');
});

test('outOfReach: only when walking there takes clearly longer than the bus; never while moving like a bus', () => {
  const s = stops[0], inMin = (n) => NOW + n * 60000; // 800 m away: about 13 minutes on foot
  assert.equal(outOfReach(fix(800), s, inMin(3), NOW), true);
  assert.equal(outOfReach(fix(800), s, inMin(20), NOW), false);
  assert.equal(outOfReach(fix(800, { speed: 8 }), s, inMin(3), NOW), false);
  assert.equal(outOfReach(fix(20), s, inMin(-1), NOW), false, 'at the stop');
  assert.equal(outOfReach(null, s, inMin(1), NOW), false, 'no position');
});

test('splitAt: the line is cut where you are; a point off the line cuts nothing', () => {
  const line = stops.map((s) => [s.lng, s.lat]);
  const s = splitAt(line, at(1000));
  assert.equal(s.done.length, 4);
  assert.equal(s.left.length, 4);
  assert.deepEqual(s.done.at(-1), s.left[0]);
  assert.equal(splitAt(line, at(1000, 500)), null);
});

test('guide.js asks for no permission, stores nothing and sends no position', () => {
  const src = readFileSync(new URL('../web/js/guide.js', import.meta.url), 'utf8');
  assert.ok(!/\bfetch\(|localStorage|sendBeacon|geolocation|location\??\.start/.test(src));
});
