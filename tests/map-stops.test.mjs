import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildIndex } from '../web/js/data.js';
import { stopBearings, stopIconPx } from '../web/js/map-stops.js';

const read = (f) => JSON.parse(readFileSync(new URL(`../web/data/${f}`, import.meta.url), 'utf8'));
const data = buildIndex(read('stops.json'), read('lines.json'), read('routes.json'));
const bearings = stopBearings(data, read('shapes.json'));
const apart = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

test('stop arrows: the opposite stops 1011 and 330 point opposite ways', () => {
  assert.ok(bearings.has('1011') && bearings.has('330'));
  assert.ok(apart(bearings.get('1011'), bearings.get('330')) >= 150);
});

test('stop arrows: most Patras stops get one, every value is a real angle', () => {
  assert.ok(bearings.size / data.stops.length > 0.7, `${bearings.size} of ${data.stops.length}`);
  for (const b of bearings.values()) assert.ok(Number.isInteger(b) && b >= 0 && b < 360);
});

test('stop arrows: no shapes means no arrows, not a crash', () => {
  assert.equal(stopBearings(data, {}).size, 0);
  assert.equal(stopBearings(data, null).size, 0);
});

// TEL-441: a reading that is not reliable is left out. Made-up roads in metres (x east, y north) near Patras; a route
// [S, A, B, C] where only B is checked (S and C are its ends). Buses drive on the right: going east, right is south.
const O = { lat: 38.25, lng: 21.73 };
const ll = ([x, y]) => [O.lng + x / (111320 * Math.cos(O.lat * Math.PI / 180)), O.lat + y / 110540];
function arrowsOn(road, stops) {
  const stopByCode = new Map(Object.entries(stops).map(([code, p]) => { const [lng, lat] = ll(p); return [code, { code, lat, lng }]; }));
  const data = { routes: [{ code: 'r', stops: Object.keys(stops), confidence: 1 }], stopByCode };
  return stopBearings(data, { r: road.map(ll) });
}
const EAST = [[-100, 0], [500, 0]];
// East along y = 0, round a bend at x = 400, back west along y = 10, then away north.
const THERE_AND_BACK = [[-100, 0], [400, 0], [420, 5], [400, 10], [-100, 10], [-100, 300]];

test('stop arrows (TEL-441): a clean road keeps the arrow', () => {
  const b = arrowsOn(EAST, { S: [-90, -5], A: [100, -5], B: [200, -5], C: [490, -5] });
  assert.ok(b.has('B') && apart(b.get('B'), 90) <= 2, `B ${b.get('B')}`);
});

test('stop arrows (TEL-441): no arrow at the first and last stop (terminus)', () => {
  const b = arrowsOn(EAST, { S: [-90, -5], A: [100, -5], B: [200, -5], C: [490, -5] });
  assert.ok(!b.has('S') && !b.has('C'));
});

test('stop arrows (TEL-441): no arrow where the road turns back on the stop (U-turn)', () => {
  const road = [[-100, 0], [200, 0], [185, -12], [150, -150], [150, -400]]; // a hairpin wide enough to give a chord
  const b = arrowsOn(road, { S: [-90, -5], A: [100, -5], B: [200, -3], C: [150, -390] });
  assert.ok(b.has('A'), 'the stop before the U-turn keeps its arrow');
  assert.ok(!b.has('B'), `B ${b.get('B')}`);
});

test('stop arrows (TEL-441): road passes twice, stop on the right of the pass read: kept', () => {
  const b = arrowsOn(THERE_AND_BACK, { S: [-90, -5], A: [100, -5], B: [200, -5], C: [-100, 290] });
  assert.ok(b.has('B') && apart(b.get('B'), 90) <= 2, `B ${b.get('B')}`);
});

test('stop arrows (TEL-441): road passes twice, stop on the right of the other pass: no arrow', () => {
  const b = arrowsOn(THERE_AND_BACK, { S: [-90, -5], A: [100, -5], B: [200, 15], C: [-100, 290] });
  assert.ok(!b.has('B'), `B ${b.get('B')}`);
});

test('stop arrows (TEL-441): road passes twice, stop on the line, on the left or under 4 m right: no arrow', () => {
  for (const y of [0, 3, -2]) {
    const b = arrowsOn(THERE_AND_BACK, { S: [-90, -5], A: [100, -5], B: [200, y], C: [-100, 290] });
    assert.ok(!b.has('B'), `B at y ${y}: ${b.get('B')}`);
  }
});

// TEL-463: a stop still without an arrow takes the opposite of the stop across the road with the same or a similar
// name, when a route's road passes it going that way. Only arrows from the routes are used (no chain).
// Routes of [x, y] stops in metres with names: { code: { at: [x, y], name } }; every route has confidence 1.
function arrowsOnRoutes(routes, stops) {
  const stopByCode = new Map(Object.entries(stops).map(([code, s]) => { const [lng, lat] = ll(s.at); return [code, { code, name: s.name, lat, lng }]; }));
  const data = { routes: routes.map((r, i) => ({ code: `r${i}`, stops: r.stops, confidence: 1 })), stopByCode };
  return stopBearings(data, Object.fromEntries(routes.map((r, i) => [`r${i}`, r.road.map(ll)])));
}
// A two-way road along y = 0: r0 goes east with its stops on the south side (B checked), r1 goes west and starts at X
// (a terminus: no arrow of its own), r2 goes east and starts at Z (a terminus too).
const EASTBOUND = { road: EAST, stops: ['S', 'A', 'B', 'C'] };
const WESTBOUND = { road: [[300, 0], [-100, 0]], stops: ['X', 'Y'] };
const ROW = {
  S: { at: [-90, -5], name: 'ΑΡΧΗ' }, A: { at: [100, -5], name: 'ΜΕΣΗ' }, B: { at: [200, -5], name: 'ΠΑΝΕΠΙΣΤΗΜΙΟΥ' },
  C: { at: [490, -5], name: 'ΤΕΛΟΣ' }, Y: { at: [-90, 5], name: 'ΑΡΧΗ ΠΡΟΣ ΠΟΛΗ' },
};

test('stop arrows (TEL-463): the stop across the road with a similar name gives the opposite arrow', () => {
  const b = arrowsOnRoutes([EASTBOUND, WESTBOUND], { ...ROW, X: { at: [200, 5], name: 'Πανεπιστημίου προς Πόλη' } });
  assert.ok(apart(b.get('B'), 90) <= 2, `B ${b.get('B')}`);
  assert.ok(b.has('X') && apart(b.get('X'), 270) <= 2, `X ${b.get('X')}`);
});

test('stop arrows (TEL-463): no arrow from a stop on the same side of the road, or with another name', () => {
  const same = arrowsOnRoutes([EASTBOUND, WESTBOUND], { ...ROW, X: { at: [200, -12], name: 'ΠΑΝΕΠΙΣΤΗΜΙΟΥ' } });
  assert.ok(!same.has('X'), `same side: X ${same.get('X')}`);
  const other = arrowsOnRoutes([EASTBOUND, WESTBOUND], { ...ROW, X: { at: [200, 5], name: 'ΚΑΡΟΛΟΥ' } });
  assert.ok(!other.has('X'), `another name: X ${other.get('X')}`);
});

test('stop arrows (TEL-463): no arrow when no route passes our stop the other way', () => {
  const b = arrowsOnRoutes([EASTBOUND, { road: EAST, stops: ['X', 'C'] }], { ...ROW, X: { at: [200, 5], name: 'ΠΑΝΕΠΙΣΤΗΜΙΟΥ' } });
  assert.ok(!b.has('X'), `X ${b.get('X')}`);
});

test('stop arrows (TEL-463): an arrow taken from across the road is not passed on (no chain)', () => {
  // Z is on the right of B (so B gives it nothing) and across from X, whose arrow came from B, not from the routes.
  const eastFromZ = { road: [[150, 0], [500, 0]], stops: ['Z', 'C'] };
  const b = arrowsOnRoutes([EASTBOUND, WESTBOUND, eastFromZ], {
    ...ROW, X: { at: [200, 5], name: 'ΠΑΝΕΠΙΣΤΗΜΙΟΥ' }, Z: { at: [200, -15], name: 'ΠΑΝΕΠΙΣΤΗΜΙΟΥ 2' },
  });
  assert.ok(b.has('X'), 'X takes the opposite of B');
  assert.ok(!b.has('Z'), `Z ${b.get('Z')}`);
});

test('stop arrows (TEL-463): Corfu 209 points the other way from 247 across the road (43°)', () => {
  const dir = '../web/data/corfu/';
  const readC = (f) => JSON.parse(readFileSync(new URL(dir + f, import.meta.url), 'utf8'));
  const b = stopBearings(buildIndex(readC('stops.json'), readC('lines.json'), readC('routes.json')), readC('shapes.json'));
  assert.equal(b.get('209'), 43);
  assert.ok(apart(b.get('209'), b.get('247')) >= 150, `209 ${b.get('209')}, 247 ${b.get('247')}`);
});

test('stop icon size grows with zoom', () => {
  for (let z = 11; z < 19; z += 0.5) assert.ok(stopIconPx(z + 0.5) >= stopIconPx(z));
});
