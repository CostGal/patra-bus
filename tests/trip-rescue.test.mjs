// js/trip-rescue.js (TEL-514): is the bus still coming, will the change work, what else is there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { track, follow, stateOf, isGone, lateSec, nextOf, boardedBus, changeNow, judge, offers, planOnBoard, LATE_SEC } from '../web/js/trip-rescue.js';
import { buildIndex } from '../web/js/data.js';
import { walkEstimate } from '../web/js/walk.js';

const T = 1_799_745_600_000, MIN = 60000;
const leg = (o = {}) => ({ kind: 'bus', routeCode: 'R', lineCode: '1', boardIndex: 3, departAt: T + 5 * MIN, departSource: 'live', vehicleCode: 'V', ...o });
const v = (vehicleCode, min, live = true, routeCode = 'R') => ({ vehicleCode, routeCode, lineCode: '1', etaSec: min * 60, live });
const res = (at, ...vehicles) => ({ fetchedAt: at, vehicles });

test('a bus on its way: its time follows the answers, and how late it got counts from what was said first', () => {
  const m = track(leg());
  follow(m, res(T, v('V', 5), v('X', 20)));
  assert.equal(stateOf(m, T), 'coming');
  follow(m, res(T + MIN, v('V', 8), v('X', 19)));
  assert.equal(m.at, T + 9 * MIN);
  assert.equal(lateSec(m), 240);
  assert.ok(lateSec(m) >= LATE_SEC);
});

test('«passed»: only when two answers in a row miss a live bus that was due; the same answer twice is one', () => {
  const m = track(leg({ departAt: T + 30000 }));
  follow(m, res(T, v('V', 0.5)));
  const gone = res(T + 20000, v('X', 20));
  follow(m, gone); follow(m, gone);
  assert.equal(stateOf(m, T + 21000), 'coming');
  follow(m, res(T + 40000, v('X', 20)));
  assert.equal(stateOf(m, T + 41000), 'passed');
  follow(m, res(T + 60000, v('V', 0.1)));
  assert.equal(stateOf(m, T + 61000), 'coming', 'it was only missing from the list');
});

test('a live bus that leaves the list minutes before its time is «lost from the stop», not «passed», after three answers', () => {
  const m = track(leg({ departAt: T + 6 * MIN }));
  follow(m, res(T, v('V', 6)));
  follow(m, res(T + 20000)); follow(m, res(T + 40000));
  assert.equal(stateOf(m, T + 40000), 'coming');
  follow(m, res(T + 60000));
  assert.equal(stateOf(m, T + 60000), 'unseen');
});

test('a scheduled bus: «overdue» at its time, «not shown» only five minutes later', () => {
  const m = track(leg({ departAt: T + MIN, departSource: 'scheduled' }));
  for (let s = 0; s <= 6 * 60; s += 20) {
    follow(m, res(T + s * 1000, ...(s < 60 ? [v('V', 1 - s / 60, false)] : []), v('X', 30, false)));
    const st = stateOf(m, T + s * 1000);
    if (s >= 60 && s < 360) assert.equal(st, 'overdue', String(s));
    if (s < 60) assert.ok(!isGone(st), String(s));
  }
  assert.equal(stateOf(m, T + 6 * MIN), 'unshown');
});

test('a scheduled bus that turns live under another code is the same bus; the one next to it in the list is not', () => {
  const m = track(leg({ departSource: 'scheduled', vehicleCode: 'S' }));
  follow(m, res(T, v('S', 5, false), v('N', 9, false)));
  follow(m, res(T + 20000, v('N', 9, false)));
  assert.equal(m.misses, 1, 'N was listed next to it');
  follow(m, res(T + 40000, v('L', 6), v('N', 9, false)));
  assert.equal(m.code, 'L');
  assert.equal(m.misses, 0);
});

test('a guessed time is no promise: the first bus that can be caught is taken from the stop', () => {
  const m = track(leg({ departSource: 'estimated', vehicleCode: null }));
  assert.equal(stateOf(m, T), 'none');
  follow(m, res(T, v('A', 2), v('B', 12)), T + 5 * MIN);
  assert.equal(m.code, 'B');
});

test('nextOf: the next one of the line after ours, never ours', () => {
  const m = track(leg()), r = res(T, v('V', 5), v('N', 25, false), v('O', 10, true, 'Q'));
  assert.equal(nextOf(m, r, T).code, 'N');
  assert.equal(nextOf(m, r, T + 30 * MIN), null);
  assert.equal(nextOf(m, null, T), null);
});

test('boardedBus: ours, unless another one of the line is at the stop at that moment', () => {
  const m = track(leg({ departAt: T + 9 * MIN }));
  assert.equal(boardedBus(m, res(T, v('V', 9), v('E', 0)), T).code, 'E');
  assert.equal(boardedBus(track(leg({ departAt: T })), res(T, v('E', 10)), T).code, 'V');
  assert.equal(boardedBus(track(leg({ departAt: null, vehicleCode: null })), null, T), null);
});

test('the change: ok, tight, lost; with a scheduled bus it takes a bigger gap to say «lost», and never as sure', () => {
  const kind = (gapMin, live = true) => { const b = track(leg({ departAt: T + (10 + gapMin) * MIN, departSource: live ? 'live' : 'scheduled' })); return changeNow({ arrive: { at: T + 10 * MIN, live }, b, walkSec: 60, now: T }); };
  assert.equal(kind(5).kind, 'ok');
  assert.equal(kind(1.5).kind, 'tight');
  assert.deepEqual([kind(-1).kind, kind(-1).sure], ['lost', true]);
  assert.equal(kind(-1, false).kind, 'tight');
  assert.deepEqual([kind(-4, false).kind, kind(-4, false).sure], ['lost', false]);
  assert.equal(changeNow({ arrive: { at: T, live: true }, b: track(leg({ departAt: null })), walkSec: 0, now: T }), null);
});

test('judge: «lost» needs two answers in a row, and goes away only after two', () => {
  const memo = {}, lost = { kind: 'lost' }, ok = { kind: 'ok' };
  assert.equal(judge(memo, lost, 1).kind, 'tight');
  assert.equal(judge(memo, lost, 1).kind, 'tight', 'the same answer');
  assert.equal(judge(memo, lost, 2).kind, 'lost');
  assert.equal(judge(memo, ok, 3).kind, 'lost');
  assert.equal(judge(memo, ok, 4).kind, 'ok');
});

// ---- offers ----
const it = (arriveMin, legs) => ({ arriveAt: T + arriveMin * MIN, legs });
const w = (min) => ({ kind: 'walk', seconds: min * 60 });
const b = (departMin, arriveMin, code = null) => ({ kind: 'bus', departAt: T + departMin * MIN, arriveAt: T + arriveMin * MIN, vehicleCode: code });
const next = { code: 'N', at: T + 20 * MIN, live: false, arriveAt: T + 40 * MIN };

test('offers: another route stands next to the next bus only when it wins five minutes; the soonest first', () => {
  assert.deepEqual(offers({ next, its: [it(37, [w(1), b(5, 36)])], now: T }).map((r) => r.kind), ['next']);
  assert.deepEqual(offers({ next, its: [it(30, [w(1), b(5, 29)])], now: T }).map((r) => r.kind), ['route', 'next']);
  assert.deepEqual(offers({ next, its: [it(30, [w(1), b(20, 29, 'N')])], now: T }).map((r) => r.kind), ['next'], 'the same bus twice');
  assert.deepEqual(offers({ next: null, its: [], now: T }), []);
});

test('offers: no route whose bus cannot be caught any more, on foot or because ours fell further behind', () => {
  assert.deepEqual(offers({ next: null, its: [it(30, [w(10), b(5, 29)])], now: T }), []);
  const r = it(30, [b(0, 10), w(2), b(14, 29)]);
  assert.equal(offers({ next: null, its: [r], riding: true, now: T }).length, 1);
  assert.equal(offers({ next: null, its: [r], riding: true, shiftMs: 3 * MIN, now: T }).length, 0);
});

test('offers: a walk ends later for every minute that passes', () => {
  assert.equal(offers({ next: null, its: [it(12, [w(12)])], now: T + 5 * MIN })[0].arriveAt, T + 17 * MIN);
  assert.equal(offers({ next: null, its: [it(12, [b(0, 5), w(7)])], riding: true, shiftMs: 4 * MIN, now: T })[0].arriveAt, T + 16 * MIN);
});

// ---- planOnBoard: route R goes north, S leaves from its 4th stop to the east ----
const pt = (n, e) => ({ lat: 38.24 + n / 111195, lng: 21.74 + e / 87330 });
const raw = (s) => ({ code: s.code, name: s.name, latitude: s.lat, longitude: s.lng });
const sR = Array.from({ length: 6 }, (_, i) => ({ code: `r${i}`, name: `R${i}`, ...pt(i * 500, 0) })), sS = Array.from({ length: 4 }, (_, i) => ({ code: `s${i}`, name: `S${i}`, ...pt(1500, 40 + i * 900) }));
const world = (conf = 1) => buildIndex([...sR, ...sS].map(raw), [{ code: '1', name: 'A' }, { code: '2', name: 'B' }], { routes: [
    { code: 'R', lineCode: '1', name: 'R', stops: sR.map((s) => s.code), legSec: [90, 90, 90, 90, 90], confidence: conf },
    { code: 'S', lineCode: '2', name: 'S', stops: sS.map((s) => s.code), legSec: [120, 120, 120], confidence: conf }] });
const onBus = { routeCode: 'R', alightIndex: 5, alightCode: 'r5', at: T + 8 * MIN, live: true, vehicleCode: 'V', passed: 0 };
const depsOf = (asked) => ({ walkEstimate, fetchLive: async (c) => { asked.push(c); return { fetchedAt: T, vehicles: c === 's0' ? [{ routeCode: 'S', lineCode: '2', vehicleCode: 'Z', etaSec: 9 * 60, live: true }] : [] }; } });

test('planOnBoard without a timetable: stay on the bus, change at the stop on the way, a few stops asked once', async () => {
  const asked = [], its = await planOnBoard(world(), onBus, { ...pt(1500, 2740), name: 'D' }, { deps: depsOf(asked), now: T });
  assert.ok(its.length);
  const [first, second] = its[0].legs.filter((l) => l.kind === 'bus');
  assert.equal(first.vehicleCode, 'V');
  assert.equal(second.lineCode, '2');
  assert.equal(second.departAt, T + 9 * MIN);
  assert.ok(first.alightIndex > 1 && first.arriveAt < second.departAt);
  assert.ok(asked.length <= 5 && new Set(asked).size === asked.length);
});

test('planOnBoard: when the order of the stops is not sure, it never names another stop to get off at', async () => {
  const its = await planOnBoard(world(0.2), onBus, { ...pt(2300, 100), name: 'D' }, { deps: depsOf([]), now: T });
  for (const x of its) assert.equal(x.legs.find((l) => l.kind === 'bus').alight.code, 'r5');
  assert.deepEqual(await planOnBoard(world(), { ...onBus, at: T + 5000 }, pt(0, 0), { deps: depsOf([]), now: T }), [], 'you are getting off now');
});
