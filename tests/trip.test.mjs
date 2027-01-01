// node --test tests/trip.test.mjs — trip core (TEL-290). No network: fetchLive / walkRoute / walkEstimate are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LIMITS, candidateTrips, shortlist, chooseDeparture, rideFor, departuresAt, retime, leaveState, rankItineraries, reasonsOf,
  planTrips, walkItinerary, transferCandidates, shortlistTransfers, buildTransfer, hideWeakTransfers,
  knownBuses, rowsAt, chooseStops, differentTrips,
} from '../web/js/trip.js';
import { haversine } from '../web/js/geo.js';

// ---- synthetic city: 10 stops 600 m apart on a west→east road, y = metres north
const KM = 111320;
const LNG = KM * Math.cos((38.24 * Math.PI) / 180);
const pt = (x, y = 0) => ({ lat: 38.24 + y / KM, lng: 21.70 + x / LNG });
const NOW = Date.UTC(2026, 9, 10, 19, 0, 0);

function mkRoute(code, lineCode, codes, legSec = 60, confidence = 1) {
  return { code, lineCode, name: code, displayName: code, direction: 1, stops: codes, legSec: codes.slice(1).map(() => legSec), confidence };
}
function mkData(extraRoutes = [], extraStops = [], { base = true } = {}) {
  const stops = [
    ...Array.from({ length: 10 }, (_, i) => ({ code: `s${i}`, name: `S${i}`, displayName: `Στάση ${i}`, ...pt(i * 600), key: `s${i}` })),
    ...extraStops,
  ];
  const s = (n) => Array.from({ length: n }, (_, i) => `s${i}`);
  const routes = [
    ...(base ? [
      mkRoute('A1', '201', s(10)),           // west → east, all stops
      mkRoute('B1', '202', s(10).reverse()), // east → west
      mkRoute('C1', '203', s(5)),            // short: s0..s4 only
    ] : []),
    ...extraRoutes,
  ];
  const routesByStop = new Map();
  for (const r of routes) for (const c of r.stops) (routesByStop.get(c) || routesByStop.set(c, []).get(c)).push(r);
  return { stops, routes, routesByStop, stopByCode: new Map(stops.map((x) => [x.code, x])), routeByCode: new Map(routes.map((r) => [r.code, r])) };
}
const veh = (routeCode, etaSec, o = {}) => ({
  lineCode: o.lineCode || '201', routeCode, routeName: 'ΠΡΟΣ ΝΤΕΣΤΙΝΑΣΙΟΝ', live: o.live ?? true, etaSec,
  vehicleCode: o.vehicleCode ?? null, ...(o.pos ? o.pos : o.live === false ? {} : { lat: 38.24, lng: 21.7 }),
});
const res = (vehicles, fetchedAt = NOW) => ({ fetchedAt, vehicles });
function mkDeps({ live = {}, walk = (a, b) => haversine(a, b), fail = [] } = {}) {
  const calls = { live: [], walk: 0 };
  return {
    calls,
    fetchLive: async (code) => { calls.live.push(code); if (fail.includes(code)) throw new Error('boom'); return live[code] ?? res([]); },
    walkRoute: async (a, b) => { calls.walk++; const seconds = walk(a, b); return { seconds, meters: seconds * 1.3, geometry: null, source: 'osrm' }; },
    walkEstimate: (a, b) => ({ seconds: haversine(a, b), meters: haversine(a, b) * 1.3, geometry: null, source: 'estimate' }),
  };
}
const bus = (it) => it.legs.find((l) => l.kind === 'bus');
const direct = (out) => out.itineraries.find((i) => i.kind === 'direct');

// "owner scenario": 10 min walk to s1, 2 min walk from s8, bus in 30 min, spare 2 min.
const FROM = pt(600, 300);   // 300 m north of s1
const TO = pt(4800, 0);      // at s8
const ownerWalk = (a, b) => (b.code === 's1' ? 600 : a.code === 's8' ? 120 : haversine(a, b));

// ---------------------------------------------------------------- candidates
test('candidateTrips keeps only routes where board comes before alight (direction)', () => {
  const data = mkData();
  const c = candidateTrips(data, FROM, TO);
  const codes = c.map((x) => x.route.code);
  assert.ok(codes.includes('A1'));
  assert.ok(!codes.includes('B1'), 'westbound route never reaches s8 after s1');
  assert.ok(!codes.includes('C1'), 'short route does not serve the destination');
  for (const x of c) assert.ok(x.bi < x.ai);
  assert.deepEqual(candidateTrips(data, TO, FROM).map((x) => x.route.code), ['B1']);
});

test('candidateTrips picks one (board, alight) pair per route, minimising walk + ride + walk', () => {
  const a1 = candidateTrips(mkData(), FROM, TO).filter((x) => x.route.code === 'A1');
  assert.equal(a1.length, 1);
  assert.equal(a1[0].board.code, 's1');
  assert.equal(a1[0].alight.code, 's8');
  assert.equal(a1[0].nStops, 7);
  assert.equal(a1[0].rideEst, 7 * 60);
  assert.equal(a1[0].confidence, 1);
});

test('candidateTrips drops buses when walking straight is no worse', () => {
  assert.deepEqual(candidateTrips(mkData(), pt(300, 100), pt(900, 100)), []);
});

test('candidateTrips ignores stops beyond 800 m', () => {
  const data = mkData();
  assert.deepEqual(candidateTrips(data, pt(600, 2000), TO), []);
  assert.ok(candidateTrips(data, pt(600, 2000), TO, { boardRadius: 2500 }).length > 0);
});

// ---------------------------------------------------------------- departure choice
const dep = (eta, o = {}) => ({ key: o.key || `k${eta}`, vehicleCode: o.vehicleCode ?? null, live: o.live ?? true, source: o.source || ((o.live ?? true) ? 'live' : 'scheduled'), etaSec: eta, fetchedAt: NOW, departAt: NOW + eta * 1000 });

test('chooseDeparture: owner scenario — walk 10′, bus in 30′, spare 2′ → leave in 18′', () => {
  const d = chooseDeparture([dep(1800)], { walkSec: 600, bufferSec: 120, now: NOW });
  assert.equal(d.chosen.leaveInSec, 18 * 60);
  assert.equal(d.missed, null);
  assert.equal('hurry' in d, false);
});

test('chooseDeparture: skips a bus that cannot be caught and reports it as missed', () => {
  const d = chooseDeparture([dep(300), dep(1500), dep(2700)], { walkSec: 600, bufferSec: 120, now: NOW });
  assert.equal(d.missed.remainingSec, 300);
  assert.equal(d.chosen.remainingSec, 1500);
  assert.equal(d.next.remainingSec, 2700);
});

test('chooseDeparture: boundary remaining == walk + spare is catchable with leaveIn 0', () => {
  assert.equal(chooseDeparture([dep(720)], { walkSec: 600, bufferSec: 120, now: NOW }).chosen.leaveInSec, 0);
});

test('chooseDeparture: if only a tight bus remains it is chosen (run)', () => {
  const d = chooseDeparture([dep(660)], { walkSec: 600, bufferSec: 120, now: NOW });
  assert.equal(d.chosen.remainingSec, 660);
  assert.ok(d.chosen.leaveInSec < 0);
});

test('chooseDeparture: nothing reachable → chosen null, soonest reported missed', () => {
  const d = chooseDeparture([dep(200)], { walkSec: 600, now: NOW });
  assert.equal(d.chosen, null);
  assert.equal(d.missed.remainingSec, 200);
  assert.equal(chooseDeparture([], { walkSec: 600, now: NOW }).chosen, null);
});

test('chooseDeparture: prefer keeps the bus you are about to miss instead of jumping to the next', () => {
  const list = [dep(630, { key: 'a' }), dep(2400, { key: 'b' })];
  assert.equal(chooseDeparture(list, { walkSec: 600, bufferSec: 120, now: NOW }).chosen.dep.key, 'b');
  assert.equal(chooseDeparture(list, { walkSec: 600, bufferSec: 120, now: NOW, prefer: 'a' }).chosen.dep.key, 'a');
  const gone = chooseDeparture(list, { walkSec: 600, bufferSec: 120, now: NOW + 60000, prefer: 'a' });
  assert.equal(gone.chosen.dep.key, 'b');
  assert.equal(gone.missed.dep.key, 'a');
});

// ---------------------------------------------------------------- ride time, departures
test('rideFor: same vehicle at both stops gives the exact ride; a silly match falls back to the estimate', () => {
  const board = dep(1800, { vehicleCode: 'V1' });
  assert.deepEqual(rideFor(board, [dep(2100, { vehicleCode: 'V1' }), dep(2900, { vehicleCode: 'V2' })], 420), { rideSec: 300, rideSource: 'live-match' });
  assert.equal(rideFor(board, [dep(2900, { vehicleCode: 'V9' })], 420).rideSource, 'estimate');
  assert.equal(rideFor(board, null, 420).rideSource, 'estimate');
  assert.equal(rideFor(board, [dep(1810, { vehicleCode: 'V1' })], 420).rideSource, 'estimate');        // 10 s: too short
  assert.equal(rideFor(board, [dep(1800 + 9000, { vehicleCode: 'V1' })], 420).rideSource, 'estimate'); // another lap
  assert.equal(rideFor(dep(1800), [dep(2100, { vehicleCode: 'V1' })], 420).rideSource, 'estimate');   // no vehicle code
});

test('departuresAt filters by route, removes duplicates (live wins), sorts by time, adds the source', () => {
  const route = mkData().routeByCode.get('A1');
  const d = departuresAt(route, res([
    veh('A1', 900, { live: false, vehicleCode: 'V2' }), veh('A1', 300, { vehicleCode: 'V1' }), veh('B1', 100, { vehicleCode: 'V3' }),
    veh('A1', 905, { vehicleCode: 'V2' }),
    veh('A1', 1500, { live: false }),
  ]));
  assert.deepEqual(d.map((x) => x.vehicleCode), ['V1', 'V2', null]);
  assert.equal(d[1].live, true);
  assert.deepEqual(d.map((x) => x.source), ['live', 'live', 'scheduled']);
  assert.equal(d[0].departAt, NOW + 300000);
  assert.equal(d[2].lat, undefined);
  assert.equal(departuresAt(route, null), null);
  assert.deepEqual(departuresAt(route, { fetchedAt: NOW, vehicles: [], noService: true }), []);
});

// ---------------------------------------------------------------- full plans
test('planTrips: owner scenario end to end — leave in 18′', async () => {
  const deps = mkDeps({ walk: ownerWalk, live: { s1: res([veh('A1', 1800, { vehicleCode: 'V1' })]) } });
  const out = await planTrips(mkData(), FROM, TO, { now: NOW, deps });
  const it = out.itineraries[0];
  assert.equal(it.kind, 'direct');
  assert.equal(it.transfers, 0);
  assert.equal(it.id, 'A1:s1:s8');
  assert.deepEqual(it.legs.map((l) => l.kind), ['walk', 'bus', 'walk']);
  const b = bus(it);
  assert.equal(b.routeCode, 'A1');
  assert.equal(b.lineCode, '201');
  assert.equal(b.board.code, 's1');
  assert.equal(b.alight.code, 's8');
  assert.equal(b.departSource, 'live');
  assert.equal(b.rideSource, 'estimate');
  assert.equal(b.vehicleCode, 'V1');
  assert.deepEqual(b.vehicle, { lat: 38.24, lng: 21.7 });
  assert.equal(it.legs[0].seconds, 600);
  assert.equal(it.leaveInSec, 1080);
  assert.equal(it.leaveAt, NOW + 1080 * 1000);
  assert.equal(it.leaveSource, 'live');
  assert.equal(it.arriveAt, NOW + (1800 + 7 * 60 + 120) * 1000);
  assert.equal(it.arriveSource, 'estimated');
  assert.equal(it.status, 'ok');
  assert.equal(it.estimated, false);
  assert.equal(it.legs[0].startAt, it.leaveAt);
  assert.equal(it.legs[2].endAt, it.arriveAt);
  assert.equal(leaveState(it, NOW).kind, 'later');
  assert.equal(Math.floor(leaveState(it, NOW).leaveInSec / 60), 18);
});

test('planTrips: a bus you cannot catch is skipped and reported as missed', async () => {
  const deps = mkDeps({ walk: ownerWalk, live: { s1: res([veh('A1', 300, { vehicleCode: 'V1' }), veh('A1', 2400, { live: false, vehicleCode: 'V2' })]) } });
  const it = direct(await planTrips(mkData(), FROM, TO, { now: NOW, deps }));
  assert.deepEqual(it.missed, { departAt: NOW + 300000, source: 'live', needSec: 600 });
  assert.equal(bus(it).departSource, 'scheduled');
  assert.equal(it.leaveSource, 'scheduled');
  assert.equal(it.leaveInSec, 2400 - 600 - 120);
});

test('planTrips: live-match ride gives a live arrival', async () => {
  const deps = mkDeps({ walk: ownerWalk, live: { s1: res([veh('A1', 1800, { vehicleCode: 'V1' })]), s8: res([veh('A1', 2100, { vehicleCode: 'V1' })]) } });
  const it = direct(await planTrips(mkData(), FROM, TO, { now: NOW, deps }));
  assert.equal(bus(it).rideSource, 'live-match');
  assert.equal(bus(it).rideSec, 300);
  assert.equal(it.arriveSource, 'live');
  assert.equal(it.arriveAt, NOW + (1800 + 300 + 120) * 1000);
});

test('planTrips: a route with no bus listed takes no place next to one that has a time; alone it is shown without one', async () => {
  const data = mkData([mkRoute('A2', '204', ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'], 90)]);
  const plan = async (live) => (await planTrips(data, FROM, TO, { now: NOW, deps: mkDeps({ walk: ownerWalk, live }) })).itineraries;
  assert.deepEqual((await plan({ s1: res([veh('A2', 3000, { lineCode: '204' })]) })).map((i) => bus(i)?.routeCode), ['A2']);
  const a1 = (await plan({})).find((i) => bus(i)?.routeCode === 'A1');
  assert.equal(a1.status, 'none');
  assert.equal(a1.leaveInSec, null);
  assert.equal(a1.leaveSource, null);
  assert.equal(a1.arriveAt, null);
  assert.equal(bus(a1).departAt, null);
  assert.equal(leaveState(a1, NOW).kind, 'none');
});

test('planTrips: a failed live request sets liveError, the plan still returns', async () => {
  const out = await planTrips(mkData(), FROM, TO, { now: NOW, deps: mkDeps({ walk: ownerWalk, fail: ['s1'] }) });
  assert.ok(out.liveFailed >= 1);
  assert.equal(direct(out).liveError, true);
  assert.equal(direct(out).status, 'none');
});

test('planTrips: up to 1 km the walk is first; buses that do not beat it are dropped (TEL-173)', async () => {
  const data = mkData();
  const A = pt(0), B = pt(700); // 910 m on foot;
  let out = (await planTrips(data, A, B, { now: NOW, deps: mkDeps({ live: { s0: res([veh('A1', 1500)]) } }) })).itineraries;
  assert.deepEqual(out.map((i) => i.kind), ['walk']);
  assert.equal(out[0].leaveInSec, 0);
  assert.equal(out[0].leaveSource, null);
  assert.equal(out[0].arriveSource, 'estimated');
  assert.equal(out[0].arriveAt, NOW + out[0].legs[0].seconds * 1000);
  out = (await planTrips(data, A, B, { now: NOW, deps: mkDeps({ live: { s0: res([veh('A1', 300)]) } }) })).itineraries;
  assert.deepEqual(out.map((i) => i.kind), ['walk', 'direct'], 'the bus is sooner, the walk stays on top');
});

test('planTrips: past 1 km the walk is shown last, and only when it beats every bus with a time (TEL-173)', async () => {
  const A = pt(0), B = pt(1100); // 1,430 m on foot
  const plan = async (live) => (await planTrips(mkData(), A, B, { now: NOW, deps: mkDeps({ live }) })).itineraries;
  assert.ok((await plan({ s0: res([veh('A1', 300)]) })).every((i) => i.kind !== 'walk'));
  const late = await plan({ s0: res([veh('A1', 2400)]) }); // the bus comes in 40′, the walk takes about 18′
  assert.equal(late.length > 1, true);
  assert.equal(late.at(-1).kind, 'walk');
  assert.ok(late.at(-1).arriveAt < late[0].arriveAt);
  assert.equal((await plan({}))[0].kind, 'walk', 'no bus now: the walk is the answer');
});

test('planTrips: with no bus a walk up to ~45′ is offered first; a long walk is not offered when the bus is faster', async () => {
  let out = (await planTrips(mkData(), FROM, pt(3000, 0), { now: NOW, deps: mkDeps() })).itineraries;
  assert.equal(out[0].kind, 'walk');
  out = (await planTrips(mkData(), FROM, TO, { now: NOW, deps: mkDeps({ walk: ownerWalk, live: { s1: res([veh('A1', 900)]) } }) })).itineraries;
  assert.ok(out.every((i) => i.kind === 'direct'));
});

test('planTrips: empty-state reasons', async () => {
  const deps = mkDeps();
  const data = mkData();
  const far = { lat: 40.6, lng: 22.9 };
  assert.equal((await planTrips(data, far, TO, { now: NOW, deps })).reason, 'outside-from');
  assert.equal((await planTrips(data, FROM, far, { now: NOW, deps })).reason, 'outside-to');
  assert.equal((await planTrips({ ...data, routes: [] }, FROM, TO, { now: NOW, deps })).reason, 'no-data');
  assert.equal((await planTrips(data, pt(300, 5000), TO, { now: NOW, deps })).reason, 'no-board-stops');
  assert.equal((await planTrips(data, FROM, pt(2400, 5000), { now: NOW, deps })).reason, 'no-alight-stops');
  const onlyB = mkData([mkRoute('B1', '202', Array.from({ length: 10 }, (_, i) => `s${9 - i}`))], [], { base: false });
  assert.equal((await planTrips(onlyB, FROM, TO, { now: NOW, deps })).reason, 'no-route');
});

test('planTrips: AbortError when the signal is aborted', async () => {
  const ctl = new AbortController();
  const p = planTrips(mkData(), FROM, TO, { now: NOW, deps: mkDeps({ walk: ownerWalk }), signal: ctl.signal });
  ctl.abort();
  await assert.rejects(p, { name: 'AbortError' });
});

test('planTrips: missing deps is a clear error', async () => {
  await assert.rejects(planTrips(mkData(), FROM, TO, { now: NOW }), /trip: deps missing/);
});

test('planTrips: the walk cache means a second plan does not ask OSRM again', async () => {
  const deps = mkDeps({ walk: ownerWalk });
  const walkCache = new Map();
  await planTrips(mkData(), FROM, TO, { now: NOW, deps, walkCache });
  const first = deps.calls.walk;
  assert.ok(first > 0);
  await planTrips(mkData(), FROM, TO, { now: NOW + 20000, deps, walkCache });
  assert.equal(deps.calls.walk, first);
});

test('retime + leaveState over time: later, now, run, then the next bus', async () => {
  const deps = mkDeps({ walk: ownerWalk, live: { s1: res([veh('A1', 1800, { vehicleCode: 'V1' }), veh('A1', 3600, { live: false })]) } });
  const it = direct(await planTrips(mkData(), FROM, TO, { now: NOW, deps }));
  assert.equal(leaveState(it, NOW + 1018 * 1000).kind, 'later');
  assert.equal(leaveState(it, NOW + 1030 * 1000).kind, 'now');
  assert.equal(leaveState(it, NOW + 1090 * 1000).kind, 'run');
  assert.equal(leaveState(it, NOW + 1250 * 1000).kind, 'missed');
  retime(it, NOW + 1090 * 1000);
  assert.equal(bus(it).vehicleCode, 'V1', 'sticky: keeps the bus you are running for');
  assert.equal(it.status, 'run');
  retime(it, NOW + 1250 * 1000);
  assert.equal(bus(it).departSource, 'scheduled');
  assert.equal(it.missed.departAt, NOW + 1800 * 1000);
  assert.equal(it.status, 'ok');
  assert.equal(it.leaveInSec, 3600 - 1250 - 600 - 120);
});

test('planTrips: onUpdate fires first with estimates, the final result has pending 0', async () => {
  const deps = mkDeps({ walk: ownerWalk, live: { s1: res([veh('A1', 1800)]) } });
  const updates = [];
  const out = await planTrips(mkData(), FROM, TO, { now: NOW, deps, onUpdate: (r) => updates.push(r) });
  assert.ok(updates.length >= 1);
  assert.ok(updates[0].pending > 0);
  assert.equal(updates[0].itineraries[0].legs[0].source, 'estimate');
  assert.equal(out.pending, 0);
  assert.equal(out.itineraries[0].legs[0].source, 'osrm');
});

test('rankItineraries: live first, then earlier arrival, then less walking; no bus last', () => {
  const mk = (arriveMin, o = {}) => ({
    id: o.id, kind: 'direct', arriveAt: arriveMin == null ? null : NOW + arriveMin * 60000 + (o.sec || 0) * 1000,
    legs: [{ kind: 'walk', seconds: (o.walk ?? 5) * 60 }, { kind: 'bus', rideSec: o.ride ?? 0, departSource: o.src ?? 'live' }, { kind: 'walk', seconds: 0 }],
  });
  const order = (xs) => rankItineraries(xs).map((x) => x.id);
  assert.deepEqual(order([mk(30, { id: 'late' }), mk(20, { id: 'early' })]), ['early', 'late']);
  assert.deepEqual(order([mk(20, { id: 'walky', walk: 12 }), mk(20, { id: 'short', walk: 4 })]), ['short', 'walky']);
  assert.deepEqual(order([mk(20, { id: 'sched', src: 'scheduled' }), mk(20, { id: 'live' })]), ['live', 'sched']);
  assert.deepEqual(order([mk(null, { id: 'none-b', ride: 900 }), mk(null, { id: 'none-a', ride: 600 }), mk(99, { id: 'ok' })]), ['ok', 'none-a', 'none-b']);
  // TEL-451 topic 1: a live bus beats a scheduled one that arrives sooner
  assert.deepEqual(order([mk(15, { id: 'sched', src: 'scheduled' }), mk(22, { id: 'live' })]), ['live', 'sched']);
  // more than 1 km of walking drops below, even when sooner (walk legs without meters: 1.3 m/s)
  assert.deepEqual(order([mk(15, { id: 'far', walk: 14 }), mk(25, { id: 'near', walk: 5 })]), ['near', 'far']);
});

test('«Λιγότερο περπάτημα»: less walking first, then live, then the arrival; a walk-only trip last (TEL-174)', async () => {
  const mk = (id, arriveMin, walk, src = 'live') => ({
    id, kind: 'direct', arriveAt: NOW + arriveMin * 60000,
    legs: [{ kind: 'walk', seconds: walk * 60 }, { kind: 'bus', rideSec: 0, departSource: src }, { kind: 'walk', seconds: 0 }],
  });
  const near = { id: 'w', kind: 'walk', arriveAt: NOW + 12 * 60000, legs: [{ kind: 'walk', seconds: 720, meters: 900 }] };
  const order = (xs, lessWalk) => rankItineraries(xs, { lessWalk }).map((x) => x.id);
  const xs = [mk('soon', 15, 9), near, mk('short', 22, 2), mk('sched', 14, 1, 'scheduled')];
  assert.deepEqual(order(xs, true), ['sched', 'short', 'soon', 'w']);
  assert.deepEqual(order(xs, false), ['w', 'soon', 'short', 'sched']);
  assert.deepEqual(order([{ ...mk('none', 0, 2), arriveAt: null }, near], true), ['w', 'none'], 'no bus now: the walk is still the answer');
  // planTrips: a bus that does not beat a short walk stays when you asked to walk less
  const plan = async (lessWalk) => (await planTrips(mkData(), pt(0), pt(700), { now: NOW, lessWalk, deps: mkDeps({ live: { s0: res([veh('A1', 1500)]) } }) })).itineraries.map((i) => i.kind);
  assert.deepEqual(await plan(false), ['walk']);
  const on = await plan(true);
  assert.deepEqual([on[0], on.at(-1)], ['direct', 'walk']);
});

test('reasonsOf: why the first result is recommended', () => {
  const mk = (arriveMin, o = {}) => ({
    id: o.id, kind: 'direct', arriveAt: NOW + arriveMin * 60000,
    legs: [{ kind: 'walk', seconds: (o.walk ?? 5) * 60 }, { kind: 'bus', rideSec: 0, departSource: o.src ?? 'live' }, { kind: 'walk', seconds: 0 }],
  });
  const why = (xs) => reasonsOf(rankItineraries(xs));
  assert.deepEqual(why([mk(20, { id: 'a' })]), [], 'nothing to compare with');
  assert.deepEqual(why([mk(20, { id: 'a', walk: 3 }), mk(25, { id: 'b', src: 'scheduled', walk: 6 })]), ['live', 'fastest', 'least-walk']);
  assert.deepEqual(why([mk(25, { id: 'a' }), mk(18, { id: 'b', src: 'scheduled' })]), ['live']);
  assert.deepEqual(why([mk(20, { id: 'a', walk: 5 }), mk(20, { id: 'b', walk: 5, sec: 30 })]), ['fastest']);
  const near = { id: 'w', kind: 'walk', arriveAt: NOW + 12 * 60000, legs: [{ kind: 'walk', seconds: 720, meters: 900 }] };
  assert.deepEqual(why([mk(9, { id: 'a', walk: 2 }), near]), ['near']);
  assert.deepEqual(why([mk(20, { id: 'a', walk: 2 }), near]), ['near', 'fastest']);
});

test('walkItinerary shape', () => {
  const w = walkItinerary({ seconds: 600, meters: 700, geometry: null, source: 'osrm' }, FROM, TO, NOW);
  assert.equal(w.kind, 'walk');
  assert.equal(w.legs.length, 1);
  assert.equal(w.arriveAt, NOW + 600000);
  assert.equal(w.arriveSource, 'estimated');
  assert.equal(leaveState(w, NOW).kind, 'walk');
});

// ---------------------------------------------------------------- guards (one per rule of the card)
test('guard: trip.js imports only ./geo.js and has no network, storage or timers', () => {
  const src = readFileSync(new URL('../web/js/trip.js', import.meta.url), 'utf8');
  const imports = [...src.matchAll(/^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['./geo.js']);
  for (const bad of [/\bimport\s*\(/, /\bfetch\s*\(/, /localStorage/, /setInterval/, /setTimeout/]) assert.doesNotMatch(src, bad);
});

// 6 routes from 6 distinct board stops north of s1 to s8: more than the budget allows.
function wideData() {
  const nStops = [0, 1, 2, 3, 4, 5].map((k) => ({ code: `n${k}`, name: `N${k}`, displayName: `N${k}`, ...pt(1200 + k * 40, 100), key: `n${k}` }));
  const extra = nStops.flatMap((n, i) => ['s7', 's8', 's9'].map((a, j) => mkRoute(`X${i}${j}`, `9${i}${j}`, [n.code, a])));
  return mkData(extra, nStops);
}

test('guard: at most 3 itineraries per plan', async () => {
  const data = wideData();
  const live = Object.fromEntries(['n0', 'n1', 'n2', 'n3', 'n4', 'n5'].map((c, i) => [c, res(['0', '1', '2'].map((j) => veh(`X${i}${j}`, 600 + i * 60, { lineCode: `9${i}${j}` })))]));
  const out = await planTrips(data, pt(1200, 100), pt(4800, 0), { now: NOW, deps: mkDeps({ live }) });
  assert.ok(candidateTrips(data, pt(1200, 100), pt(4800, 0)).length >= 6);
  assert.ok(out.itineraries.length > 0 && out.itineraries.length <= LIMITS.maxResults);
});

test('guard: at most 5 distinct live stops, each once per plan', async () => {
  const deps = mkDeps({ walk: ownerWalk });
  await planTrips(wideData(), pt(1200, 100), pt(4800, 0), { now: NOW, deps });
  assert.ok(deps.calls.live.length > 0 && deps.calls.live.length <= LIMITS.maxLiveStops, deps.calls.live.join());
  assert.equal(new Set(deps.calls.live).size, deps.calls.live.length);
});

test('guard: OSRM is asked at most 6 times per plan', async () => {
  const deps = mkDeps({ walk: ownerWalk });
  await planTrips(wideData(), pt(1200, 100), pt(4800, 0), { now: NOW, deps });
  assert.ok(deps.calls.walk <= LIMITS.maxOsrmLegs);
});

test('guard: every time carries an allowed source', async () => {
  const deps = mkDeps({ walk: ownerWalk, live: { s1: res([veh('A1', 1800, { vehicleCode: 'V1' }), veh('A1', 2400, { live: false })]) } });
  const out = await planTrips(mkData(), FROM, TO, { now: NOW, deps });
  for (const it of out.itineraries) {
    assert.ok([null, 'live', 'scheduled'].includes(it.leaveSource));
    assert.ok(['live', 'estimated'].includes(it.arriveSource));
    for (const l of it.legs) {
      if (l.kind === 'walk') assert.ok(['osrm', 'estimate'].includes(l.source));
      else {
        assert.ok([null, 'live', 'scheduled', 'estimated'].includes(l.departSource));
        assert.ok(['live', 'estimated'].includes(l.arriveSource));
        assert.ok(['live-match', 'estimate'].includes(l.rideSource));
      }
    }
  }
});

test('guard: leave-in only from a live or scheduled row', () => {
  const b = { kind: 'bus', rideEstSec: 420, departures: [dep(1800, { source: 'estimated', live: false })] };
  const it = { id: 'x', kind: 'direct', legs: [{ kind: 'walk', seconds: 600 }, b, { kind: 'walk', seconds: 120 }], bufferSec: 120, confidence: 1 };
  retime(it, NOW);
  assert.equal(b.departSource, 'estimated');
  assert.equal(it.leaveInSec, null);
  assert.equal(it.leaveSource, null);
  assert.equal(it.estimated, true);
  assert.equal(leaveState(it, NOW).kind, 'none');
});

test('guard: a low-confidence route is kept and marked estimated', async () => {
  const all = Array.from({ length: 10 }, (_, i) => `s${i}`);
  for (const [conf, want] of [[0.5, true], [0.9, false], [null, true]]) { // null: missing confidence counts as 0
    const d2 = mkData([mkRoute('A1', '201', all, 60, conf)], [], { base: false });
    const deps = mkDeps({ walk: ownerWalk, live: { s1: res([veh('A1', 1800)]) } });
    const it = direct(await planTrips(d2, FROM, TO, { now: NOW, deps }));
    assert.ok(it, `kept at confidence ${conf}`);
    assert.equal(it.estimated, want, `confidence ${conf}`);
    assert.equal(bus(it).orderEstimated, want);
  }
});

test('guard: codes stay strings with their leading zeros', async () => {
  const z = { code: '093', name: 'Z', displayName: 'Z', ...pt(600), key: '093' };
  const data = mkData([mkRoute('0931', '093', ['s0', '093', 's2', 's3', 's4', 's5', 's6', 's7', 's8'])], [z], { base: false });
  data.stops = data.stops.filter((s) => s.code !== 's1');
  const deps = mkDeps({ walk: (a, b) => haversine(a, b), live: { '093': res([veh('0931', 1800, { lineCode: '093', vehicleCode: '0412' })]) } });
  const it = direct(await planTrips(data, FROM, TO, { now: NOW, deps }));
  assert.equal(bus(it).board.code, '093');
  assert.equal(bus(it).routeCode, '0931');
  assert.equal(bus(it).lineCode, '093');
  assert.equal(bus(it).vehicleCode, '0412');
  assert.ok(deps.calls.live.includes('093'));
  for (const c of deps.calls.live) assert.equal(typeof c, 'string');
});

test('guard: a row at 0/0 never becomes a vehicle position', async () => {
  const deps = mkDeps({ walk: ownerWalk, live: { s1: res([veh('A1', 1800, { live: false, pos: { lat: 0, lng: 0 } }), veh('A1', 2400, { pos: { lat: 0, lng: 0 } })]) } });
  const it = direct(await planTrips(mkData(), FROM, TO, { now: NOW, deps }));
  assert.equal(bus(it).departSource, 'scheduled');
  assert.equal(bus(it).vehicle, null);
  retime(it, NOW + 1500 * 1000);
  assert.equal(bus(it).departSource, 'live');
  assert.equal(bus(it).vehicle, null);
});

test('guard: no itinerary id contains a coordinate of the start', async () => {
  const deps = mkDeps({ walk: ownerWalk, live: { s1: res([veh('A1', 1800)]) } });
  for (const [a, b] of [[FROM, TO], [pt(0), pt(1100)]]) {
    const out = await planTrips(mkData(), a, b, { now: NOW, deps });
    for (const it of out.itineraries) {
      for (const n of [a.lat, a.lng]) for (const d of [2, 3, 4, 5]) assert.ok(!it.id.includes(n.toFixed(d)), `${it.id} has ${n.toFixed(d)}`);
    }
  }
});

// ================================================================ transfers (TEL-292)
// Line 601 runs p0→p3, line 201 runs p3→q3 (stops 600 m apart on one road): only a change links the two ends.
const S = (code, x, y = 0) => ({ code, name: code, displayName: code, ...pt(x, y), key: code });
function mkNet(stops, routes) {
  const routesByStop = new Map();
  for (const r of routes) for (const c of r.stops) (routesByStop.get(c) || routesByStop.set(c, []).get(c)).push(r);
  return { stops, routes, routesByStop, stopByCode: new Map(stops.map((x) => [x.code, x])), routeByCode: new Map(routes.map((r) => [r.code, r])) };
}
const netStops = () => [S('p0', 0), S('p1', 600), S('p2', 1200), S('p3', 1800), S('q1', 2400), S('q2', 3000), S('q3', 3600)];
const net = (o = {}) => mkNet([...netStops(), ...(o.stops || [])], [
  mkRoute('T1', '601', ['p0', 'p1', 'p2', 'p3']),
  mkRoute('T2', '201', o.t2 || ['p3', 'q1', 'q2', 'q3']),
  ...(o.routes || []),
]);
const XFROM = pt(0, 100), XTO = pt(3600, 100);   // ≈100 m from p0 and from q3, 3.6 km apart
const a1 = (eta, o = {}) => veh('T1', eta, { lineCode: '601', vehicleCode: 'V1', ...o });
const b1 = (eta, o = {}) => veh('T2', eta, { lineCode: '201', ...o });
const xplan = (data, live, o = {}) => planTrips(data, XFROM, XTO, { now: NOW, ...o, deps: mkDeps({ live, ...(o.deps || {}) }) });
const xferOf = (out) => out.itineraries.find((i) => i.kind === 'transfer');
const busA = (it) => it.legs.filter((l) => l.kind === 'bus')[0];
const busB = (it) => it.legs.filter((l) => l.kind === 'bus')[1];
const near = (a, b, tol = 1.5) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);

// ---- kept from the old planner tests
test('transferCandidates: finds the change when no single bus links the ends', () => {
  const data = net();
  assert.deepEqual(candidateTrips(data, XFROM, XTO), []);
  const c = transferCandidates(data, XFROM, XTO);
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].a.route.code, c[0].a.board.code, c[0].x1.code, c[0].x2.code, c[0].b.route.code, c[0].b.alight.code], ['T1', 'p0', 'p3', 'p3', 'T2', 'q3']);
  assert.equal(c[0].xferMeters, 0);
  assert.equal(c[0].a.nStops + c[0].b.nStops, 6);
});

test('transferCandidates: skips trips a single bus already makes, and "changes" between routes of one line', () => {
  assert.deepEqual(transferCandidates(mkData(), FROM, TO), [], 'A1 serves both ends');
  const sameLine = net();
  sameLine.routeByCode.get('T2').lineCode = '601';
  assert.deepEqual(transferCandidates(sameLine, XFROM, XTO), []);
});

test('transferCandidates: walk between stops only within ~300 m; low-confidence routes cost more', () => {
  const c = transferCandidates(net({ stops: [S('h2', 1800, 150)], t2: ['h2', 'q1', 'q2', 'q3'] }), XFROM, XTO);
  assert.equal(c.length, 1);
  assert.equal(c[0].x2.code, 'h2');
  near(c[0].xferMeters, 150, 3);
  assert.deepEqual(transferCandidates(net({ stops: [S('h2', 1800, 450)], t2: ['h2', 'q1', 'q2', 'q3'] }), XFROM, XTO), []);
  const two = net({ routes: [mkRoute('T3', '202', ['p3', 'q1', 'q2', 'q3'])] });
  two.routeByCode.get('T2').confidence = 0.3; // shaky route
  assert.deepEqual(transferCandidates(two, XFROM, XTO).map((x) => x.b.route.code), ['T3', 'T2']);
});

test('shortlistTransfers: stays inside the shared live budget of 5 stops', () => {
  const c = transferCandidates(net(), XFROM, XTO);
  assert.equal(shortlistTransfers(c).length, 1);
  assert.equal(shortlistTransfers(c, new Set(['a', 'b', 'c', 'd', 'e'])).length, 0, 'no room for two more stops');
  assert.equal(shortlistTransfers(c, new Set(['a', 'b', 'c', 'p0'])).length, 1, 'p0 is already asked, only p3 is new');
});

test('planTrips: transfer-only network → a two-bus itinerary with exact timing when bus B is listed', async () => {
  const out = await xplan(net(), { p0: res([a1(600)]), p3: res([b1(1500)]) });
  assert.equal(out.itineraries.length, 1);
  const it = out.itineraries[0];
  assert.equal(it.kind, 'transfer');
  assert.equal(it.transfers, 1);
  assert.equal(it.id, 'T1:p0:p3~T2:p3:q3');
  assert.deepEqual(it.legs.map((l) => l.kind), ['walk', 'bus', 'bus', 'walk'], 'same stop: no walk between the buses');
  assert.deepEqual([busA(it).routeCode, busA(it).lineCode, busA(it).board.code, busA(it).alight.code], ['T1', '601', 'p0', 'p3']);
  assert.deepEqual([busB(it).routeCode, busB(it).lineCode, busB(it).board.code, busB(it).alight.code], ['T2', '201', 'p3', 'q3']);
  assert.equal(it.transfer.stop.code, 'p3');
  assert.equal(it.transfer.toStop, it.transfer.stop);
  assert.equal(it.transfer.sameStop, true);
  assert.equal(it.transfer.walkSec, 0);
  near(it.leaveInSec, 600 - it.legs[0].seconds - 120);           // first bus: same rule as a direct trip
  assert.equal(it.leaveSource, 'live');
  assert.equal(leaveState(it, NOW).kind, 'later');
  assert.equal(busA(it).rideSec, 180);                            // 3 legs × 60 s (estimate)
  assert.equal(busA(it).rideSource, 'estimate');
  assert.equal(it.transfer.arriveAt, NOW + 780 * 1000);           // at the change stop
  assert.equal(it.transfer.arriveSource, 'estimated');
  assert.equal(it.transfer.waitSec, 720);                         // B at +1500 s
  assert.equal(it.transfer.waitMaxSec, null);
  assert.equal(it.transfer.waitSource, 'live');
  assert.equal(busB(it).departAt, NOW + 1500 * 1000);
  assert.equal(busB(it).departSource, 'live');
  near(it.arriveAt, NOW + (1500 + 180 + it.legs[3].seconds) * 1000, 5);
  assert.equal(it.estimated, false);
  assert.equal(it.rankPenaltySec, 300);
});

test('transfer: a missed connection moves on to the next bus B, transfer.missed is filled', async () => {
  const it = xferOf(await xplan(net(), { p0: res([a1(600)]), p3: res([b1(800, { vehicleCode: 'W1' }), b1(1500, { live: false })]) }));
  assert.equal(busB(it).departAt, NOW + 1500 * 1000, 'B due at +800 leaves before we are ready (+780 +78 margin)');
  assert.equal(busB(it).departSource, 'scheduled');
  assert.equal(it.transfer.waitSource, 'scheduled');
  assert.deepEqual(it.transfer.missed, { departAt: NOW + 800 * 1000, source: 'live' });
  // margin boundary: ready at 780 + 60 + 18 (10 % of an estimated 180 s ride) = 858 s
  assert.equal(busB(xferOf(await xplan(net(), { p0: res([a1(600)]), p3: res([b1(858), b1(2000)]) }))).departAt, NOW + 858 * 1000);
  assert.equal(busB(xferOf(await xplan(net(), { p0: res([a1(600)]), p3: res([b1(857), b1(2000)]) }))).departAt, NOW + 2000 * 1000);
});

test('transfer: same stop → bus A is listed there too, so the ride time is exact (live-match)', async () => {
  const it = xferOf(await xplan(net(), { p0: res([a1(600)]), p3: res([a1(900), b1(1700)]) }));
  assert.equal(busA(it).rideSource, 'live-match');
  assert.equal(busA(it).rideSec, 300);
  assert.equal(it.transfer.arriveAt, NOW + 900 * 1000);
  assert.equal(it.transfer.arriveSource, 'live');
  assert.equal(it.transfer.waitSec, 800);                         // 1700 − 900
  assert.equal(busB(it).departAt, NOW + 1700 * 1000);             // margin is only 60 s now
});

test('transfer: across the road the walk comes before the wait; live is asked at the stop bus B leaves from', async () => {
  const data = net({ stops: [S('h2', 1800, 150)], t2: ['h2', 'q1', 'q2', 'q3'] });
  const deps = mkDeps({ live: { p0: res([a1(600)]), h2: res([b1(1500)]) } });
  const it = xferOf(await planTrips(data, XFROM, XTO, { now: NOW, deps }));
  assert.deepEqual(it.legs.map((l) => l.kind), ['walk', 'bus', 'walk', 'bus', 'walk']);
  assert.deepEqual([it.transfer.stop.code, it.transfer.toStop.code, it.transfer.sameStop], ['p3', 'h2', false]);
  near(it.transfer.walkSec, 150, 3);
  assert.equal(it.legs[2].source, 'estimate', 'no OSRM call for the walk between the change stops');
  near(it.transfer.waitSec, 1500 - 780 - it.transfer.walkSec, 1);
  assert.ok(['h2', 'p0'].every((c) => deps.calls.live.includes(c)));
  const tight = xferOf(await xplan(data, { p0: res([a1(600)]), h2: res([b1(900), b1(2100)]) }));
  assert.equal(busB(tight).departAt, NOW + 2100 * 1000);
  assert.equal(tight.transfer.missed.departAt, NOW + 900 * 1000);
});

test('transfer: retime picks the next bus A and re-derives bus B', async () => {
  const live = { p0: res([a1(600), a1(1800, { vehicleCode: 'V2', live: false })]), p3: res([b1(1500), b1(2400)]) };
  const it = xferOf(await xplan(net(), live));
  assert.equal(busB(it).departAt, NOW + 1500 * 1000);
  const later = NOW + 520 * 1000; // first bus (+600) is out of reach: 80 s left < the 100 s walk
  assert.equal(leaveState(it, later).kind, 'missed');
  retime(it, later);
  assert.equal(busA(it).vehicleCode, 'V2');
  assert.equal(it.leaveSource, 'scheduled');
  assert.equal(it.transfer.arriveAt, NOW + (1800 + 180) * 1000);
  assert.equal(busB(it).departAt, NOW + 2400 * 1000);             // 1500 is gone; ready at 1980 + 78
  assert.equal(it.missed.departAt, NOW + 600 * 1000);
});

test('planTrips: direct and transfer side by side — the earlier arrival is first', async () => {
  const live = { p0: res([a1(600), veh('D1', 700, { lineCode: '301' })]), p3: res([b1(1500)]) };
  const slow = await xplan(net({ routes: [mkRoute('D1', '301', ['p0', 'p2', 'q2', 'q3'], 900)] }), live); // 30′ ride to q2
  assert.deepEqual(slow.itineraries.map((i) => i.kind), ['transfer', 'direct']);
  const fast = await xplan(net({ routes: [mkRoute('D1', '301', ['p0', 'p2', 'q2', 'q3'], 200)] }), live);
  assert.equal(fast.itineraries[0].kind, 'direct', 'direct arrives first');
});

test('rankItineraries: a transfer carries a 5′ handicap and a direct bus wins a tie; unknown arrival last', () => {
  const mk = (kind, arriveMin, id, pen = 0) => ({
    id, kind, rankPenaltySec: pen, arriveAt: arriveMin == null ? null : NOW + arriveMin * 60000,
    legs: [{ kind: 'walk', seconds: 0 }, { kind: 'bus', rideSec: 0, departSource: 'live' }, { kind: 'walk', seconds: 0 }],
  });
  const order = (xs) => rankItineraries(xs).map((x) => x.id);
  assert.deepEqual(order([mk('transfer', 20, 'x', 300), mk('direct', 24, 'd')]), ['d', 'x'], 'direct 24 < transfer 20 + 5');
  assert.deepEqual(order([mk('transfer', 18, 'x', 300), mk('direct', 24, 'd')]), ['x', 'd'], 'transfer 18 + 5 < 24');
  assert.deepEqual(order([mk('transfer', 20, 'x', 300), mk('direct', 25, 'd')]), ['d', 'x'], 'tie → direct');
  assert.deepEqual(order([mk('direct', 25, 'd'), mk('transfer', 20, 'x', 300)]), ['d', 'x'], 'tie → direct, input order irrelevant');
  assert.deepEqual(order([mk('transfer', 18, 'est', 600), mk('transfer', 20, 'sure', 300)]), ['sure', 'est'], 'estimated wait ranks lower');
  assert.deepEqual(order([mk('transfer', null, 'unknown', 600), mk('direct', 90, 'd')]), ['d', 'unknown']);
});

// ---- new: the three wait cases
test('transfer case 2: two listed buses 15′ apart, none after the ready time → wait range, estimated', async () => {
  // bus A at +1200 s reaches p3 at +1380; ready at +1458. B listed at +100 and +1000 only.
  const it = xferOf(await xplan(net(), { p0: res([a1(1200)]), p3: res([b1(100), b1(1000)]) }));
  assert.equal(it.transfer.waitSource, 'estimated');
  assert.equal(it.transfer.waitSec, 450);
  assert.equal(it.transfer.waitMaxSec, 900);
  assert.equal(busB(it).departSource, 'estimated');
  assert.equal(busB(it).departAt, NOW + (1380 + 450) * 1000);
  assert.equal(it.estimated, true);
  assert.equal(it.arriveSource, 'estimated');
  assert.equal(it.rankPenaltySec, 600);
  assert.equal(typeof it.leaveInSec, 'number');
  assert.equal(it.leaveSource, 'live', '"leave in" still comes from bus A');
});

test('transfer case 3: one or zero listed buses → wait unknown, no departure and no arrival', async () => {
  for (const p3 of [res([b1(300)]), res([])]) {
    const it = xferOf(await xplan(net(), { p0: res([a1(600)]), p3 }));
    assert.ok(it, 'shown when there is no direct trip');
    assert.equal(it.transfer.waitSec, null);
    assert.equal(it.transfer.waitMaxSec, null);
    assert.equal(it.transfer.waitSource, 'estimated');
    assert.equal(busB(it).departAt, null);
    assert.equal(busB(it).departSource, 'estimated');
    assert.equal(it.arriveAt, null);
    assert.equal(it.estimated, true);
    assert.equal(typeof it.leaveInSec, 'number');
    assert.equal(it.leaveSource, 'live');
    // no flat wait: nothing equals "arrival at the change + 600 s"
    const flat = it.transfer.arriveAt + 600 * 1000;
    for (const l of it.legs) for (const v of [l.departAt, l.arriveAt, l.startAt, l.endAt]) assert.notEqual(v, flat);
    assert.notEqual(it.arriveAt, flat);
  }
});

test('transfer: with no bus A listed there is no "leave in" and the plan drops it', async () => {
  const data = net();
  const cand = transferCandidates(data, XFROM, XTO)[0];
  const w = { seconds: 100, meters: 130, geometry: null, source: 'estimate' };
  const it = buildTransfer(cand, { boardRes: res([]), changeRes: res([b1(1500)]), walkTo: w, walkFrom: w, from: XFROM, to: XTO, now: NOW });
  assert.equal(it.status, 'none');
  assert.equal(it.leaveInSec, null);
  assert.equal(it.leaveSource, null);
  assert.equal(it.transfer.waitSec, null);
  assert.equal(it.transfer.waitSource, 'estimated');
  assert.equal(xferOf(await xplan(data, { p0: res([]), p3: res([b1(1500)]) })), undefined);
});

// ---- new: when a transfer is hidden
const mkD = (arriveMin, o = {}) => ({
  id: o.id || `d${arriveMin}`, kind: 'direct', arriveAt: arriveMin == null ? null : NOW + arriveMin * 60000,
  confidence: o.confidence ?? 1, estimated: (o.confidence ?? 1) < 0.7, rankPenaltySec: 0,
  legs: [{ kind: 'walk', seconds: 0 }, { kind: 'bus', rideSec: 0, departSource: 'live' }, { kind: 'walk', seconds: 0 }],
});
const mkT = (arriveMin, waitSource, o = {}) => ({
  ...mkD(arriveMin, { id: o.id || `t${arriveMin}` }), kind: 'transfer', confidence: o.confidence ?? 1,
  estimated: waitSource === 'estimated', rankPenaltySec: 300, transfer: { waitSource },
});
const shown = (directs, transfers) => hideWeakTransfers(directs, transfers).map((t) => t.id);

test('hideWeakTransfers case 1 (known wait): a direct 4′ later hides it, 6′ later does not', () => {
  assert.deepEqual(shown([mkD(24)], [mkT(20, 'live')]), []);
  assert.deepEqual(shown([mkD(26)], [mkT(20, 'scheduled')]), ['t20']);
});

test('hideWeakTransfers case 2 (wait range): a direct 9′ later hides it, 11′ later does not', () => {
  assert.deepEqual(shown([mkD(29)], [mkT(20, 'estimated')]), []);
  assert.deepEqual(shown([mkD(31)], [mkT(20, 'estimated')]), ['t20']);
});

test('hideWeakTransfers case 3 (wait unknown): any direct bus hides it; with no direct trip it is shown', () => {
  assert.deepEqual(shown([mkD(90)], [mkT(null, 'estimated')]), []);
  assert.deepEqual(shown([], [mkT(null, 'estimated', { id: 'u' })]), ['u']);
  assert.deepEqual(shown([mkD(null)], [mkT(null, 'estimated', { id: 'u' })]), ['u'], 'a direct trip with no bus is no rival');
});

test('hideWeakTransfers: a low-confidence direct trip does not hide a transfer on two good routes; at most 2 shown', () => {
  assert.deepEqual(shown([mkD(21, { confidence: 0.5 })], [mkT(20, 'live', { confidence: 0.9 })]), ['t20']);
  assert.deepEqual(shown([mkD(21, { confidence: 0.5 })], [mkT(20, 'live', { confidence: 0.5 })]), []);
  assert.deepEqual(shown([], [mkT(30, 'live'), mkT(20, 'live'), mkT(25, 'live')]), ['t20', 't25']);
});

// ---- new: guards with transfers
// Six boarding stops near the start, six lines to a hub, six lines out of it: many more options than the budgets allow.
function hubNet() {
  const stops = [], routes = [], live = {};
  for (let i = 0; i < 6; i++) {
    stops.push(S(`b${i}`, i * 60, 40), S(`x${i}`, 1800 + i * 40, 60), S(`a${i}`, 3600 - i * 60, 40));
    routes.push(mkRoute(`R${i}`, `5${i}`, [`b${i}`, `x${i}`]), mkRoute(`Q${i}`, `7${i}`, [`x${i}`, `a${i}`]));
    live[`b${i}`] = res([veh(`R${i}`, 600 + i * 30, { lineCode: `5${i}` })]);
    live[`x${i}`] = res([veh(`Q${i}`, 1500 + i * 30, { lineCode: `7${i}` })]);
  }
  return { data: mkNet(stops, routes), live };
}

test('guard: never two changes — every itinerary has at most 2 bus legs', async () => {
  const { data, live } = hubNet();
  const out = await planTrips(data, pt(0, 100), pt(3600, 100), { now: NOW, deps: mkDeps({ live }) });
  assert.ok(out.itineraries.some((i) => i.kind === 'transfer'));
  for (const it of out.itineraries) {
    assert.ok(it.legs.filter((l) => l.kind === 'bus').length <= 2);
    assert.ok([0, 1].includes(it.transfers));
  }
});

test('guard: with transfers, at most 3 results, 5 distinct live stops each once, 6 OSRM calls, 2 transfers', async () => {
  const { data, live } = hubNet();
  const deps = mkDeps({ live });
  const out = await planTrips(data, pt(0, 100), pt(3600, 100), { now: NOW, deps });
  assert.ok(out.itineraries.length > 0 && out.itineraries.length <= LIMITS.maxResults);
  assert.ok(deps.calls.live.length > 0 && deps.calls.live.length <= LIMITS.maxLiveStops, deps.calls.live.join());
  assert.equal(new Set(deps.calls.live).size, deps.calls.live.length);
  assert.ok(deps.calls.walk <= LIMITS.maxOsrmLegs);
  assert.ok(out.itineraries.filter((i) => i.kind === 'transfer').length <= LIMITS.maxTransfers);
});

test('guard: every bus leg and the transfer object carry sources from the allowed list', async () => {
  const cases = [
    { p0: res([a1(600)]), p3: res([a1(900), b1(1700)]) },                          // case 1, live-match
    { p0: res([a1(600, { live: false })]), p3: res([b1(1500, { live: false })]) }, // case 1, scheduled
    { p0: res([a1(1200)]), p3: res([b1(100), b1(1000)]) },                         // case 2
    { p0: res([a1(600)]), p3: res([]) },                                           // case 3
  ];
  for (const live of cases) {
    const it = xferOf(await xplan(net(), live));
    assert.ok([null, 'live', 'scheduled'].includes(it.leaveSource));
    assert.ok(['live', 'estimated'].includes(it.arriveSource));
    for (const l of it.legs) {
      if (l.kind === 'walk') assert.ok(['osrm', 'estimate'].includes(l.source));
      else {
        assert.ok([null, 'live', 'scheduled', 'estimated'].includes(l.departSource));
        assert.ok(['live', 'estimated'].includes(l.arriveSource));
        assert.ok(['live-match', 'estimate'].includes(l.rideSource));
      }
    }
    assert.ok(['live', 'scheduled', 'estimated'].includes(it.transfer.waitSource));
    assert.ok(['live', 'estimated'].includes(it.transfer.arriveSource));
    if (it.transfer.waitMaxSec != null || it.transfer.waitSec == null) assert.equal(it.transfer.waitSource, 'estimated', 'an estimated wait never gets a row source');
  }
});

test('guard: codes with leading zeros survive in the transfer id and legs', async () => {
  const stops = [S('001', 0), S('002', 600), S('003', 1200), S('004', 1800), S('010', 2400), S('011', 3000), S('012', 3600)];
  const data = mkNet(stops, [mkRoute('0601', '060', ['001', '002', '003', '004']), mkRoute('0201', '020', ['004', '010', '011', '012'])]);
  const deps = mkDeps({ live: { '001': res([veh('0601', 600, { lineCode: '060', vehicleCode: '0412' })]), '004': res([veh('0201', 1500, { lineCode: '020' })]) } });
  const it = xferOf(await planTrips(data, XFROM, XTO, { now: NOW, deps }));
  assert.equal(it.id, '0601:001:004~0201:004:012');
  assert.deepEqual([busA(it).routeCode, busA(it).lineCode, busA(it).board.code, busA(it).vehicleCode], ['0601', '060', '001', '0412']);
  assert.deepEqual([busB(it).routeCode, busB(it).lineCode, busB(it).alight.code], ['0201', '020', '012']);
  assert.equal(it.transfer.stop.code, '004');
  for (const c of deps.calls.live) assert.equal(typeof c, 'string');
  assert.ok(['001', '004'].every((c) => deps.calls.live.includes(c)));
});

test('planTrips: neither a direct nor a transfer option → reason no-route', async () => {
  const lonely = mkNet(netStops(), [mkRoute('T1', '601', ['p0', 'p1', 'p2']), mkRoute('T2', '201', ['q1', 'q2', 'q3'])]);
  const out = await xplan(lonely, {});
  assert.deepEqual(out.itineraries, []);
  assert.equal(out.reason, 'no-route');
});

// ================================================================ every stop in reach, and the stops worth asking (TEL-451)
test('candidateTrips: a line whose stop is the 20th nearest, inside 800 m, is found', () => {
  const crowd = Array.from({ length: 19 }, (_, i) => S(`c${i}`, 10 + i * 5, 20));
  const data = mkNet([...crowd, S('far', 500, 0), S('end', 4000, 0)], [mkRoute('L1', '1', crowd.map((c) => c.code)), mkRoute('L2', '2', ['far', 'end'])]);
  assert.deepEqual(candidateTrips(data, pt(0), pt(4000)).map((c) => c.route.code), ['L2']);
});

test('transferCandidates: a line that reaches the end only with a long walk can still be the second bus', () => {
  // T2 alone passes 700 m from the start; with T1 to its stop there is almost no walking
  const data = mkNet([S('a', 0), S('b', 700), S('c', 3000), S('d', 6000)], [mkRoute('T1', '1', ['a', 'b']), mkRoute('T2', '2', ['b', 'c', 'd'])]);
  const from = pt(-50), to = pt(6300);
  assert.deepEqual(candidateTrips(data, from, to).map((c) => c.route.code), ['T2']);
  assert.deepEqual(transferCandidates(data, from, to).map((c) => `${c.a.route.code}>${c.b.route.code}`), ['T1>T2']);
});

test('knownBuses: one answer gives the bus at every stop of its route; a second answer corrects it', () => {
  const data = net();
  let [b] = knownBuses(data, new Map([['p1', res([a1(600)])]])).get('T1');
  assert.deepEqual(b.times.map((x) => (x - NOW) / 1000), [540, 600, 660, 720]);
  [b] = knownBuses(data, new Map([['p1', res([a1(600)])], ['p3', res([a1(900)])]])).get('T1');
  assert.deepEqual([b.times[1], b.times[3]].map((x) => (x - NOW) / 1000), [600, 900], 'both listed times stay as listed');
  assert.deepEqual([b.drift[1], b.drift[3]], [0, 0]);
  // the same vehicle on its next lap (an impossible ride), and rows without a code far apart: two buses
  assert.equal(knownBuses(data, new Map([['p1', res([a1(600)])], ['p3', res([a1(4000)])]])).get('T1').length, 2);
  const anon = (eta) => res([veh('T1', eta, { live: false })]);
  assert.equal(knownBuses(data, new Map([['p1', anon(600)], ['p3', anon(750)]])).get('T1').length, 1);
  assert.equal(knownBuses(data, new Map([['p1', anon(600)], ['p3', anon(1500)]])).get('T1').length, 2);
});

test('rowsAt: a time taken from another stop is always "estimated"; a stop that answered is believed about the next minutes', () => {
  const data = net(), t2 = data.routeByCode.get('T2');
  const buses = knownBuses(data, new Map([['q2', res([b1(600, { vehicleCode: 'W1' }), b1(2400, { vehicleCode: 'W2' })])]]));
  const at = (r) => rowsAt(buses, t2, 0, r, NOW, 3)?.map((d) => [d.vehicleCode, d.source, d.live]);
  assert.deepEqual(at(null), [['W1', 'estimated', false], ['W2', 'estimated', false]]);
  assert.deepEqual(at(res([])), [['W2', 'estimated', false]], 'W1 has already left p3, or p3 would list it');
  assert.deepEqual(rowsAt(buses, t2, 0, res([]), NOW, 3, true), [], 'the first bus: listed rows only');
  assert.equal(rowsAt(new Map(), t2, 0, null, NOW, 3), null);
});

test('chooseStops: a stop that shows many lines before one that shows one; both buses of a change; never one twice', () => {
  const one = (c, weight = 1) => ({ weight, parts: [new Map([[c, 1]])] });
  const hub = new Map([['hub', 0.9], ['x', 1]]), other = new Map([['hub', 0.9], ['y', 1]]);
  assert.deepEqual(chooseStops([{ weight: 1, parts: [hub] }, { weight: 1, parts: [other] }], 1), ['hub']);
  assert.deepEqual(chooseStops([{ weight: 1, parts: [new Map([['a', 1]]), new Map([['b', 1]])] }, one('c', 0.5)], 2), ['c', 'a']);
  assert.deepEqual(chooseStops([one('a'), one('b', 0.5)], 5, ['a']), ['b'], 'nothing left to learn: fewer questions');
});

test('differentTrips: one trip per line or pair of lines', () => {
  const x = (a, b) => ({ route: { lineCode: a }, rb: b ? { lineCode: b } : undefined });
  assert.deepEqual(differentTrips([x('1'), x('1'), x('1', '2'), x('1', '2'), x('3'), x('4')], 3), [x('1'), x('1', '2'), x('3')]);
});

test('planTrips: the change is found from the buses that come, with bus B estimated when its stop was not asked', async () => {
  const deps = mkDeps({ live: { p0: res([a1(600)]), p1: res([a1(660)]), q1: res([b1(1560, { vehicleCode: 'W1' })]), q2: res([b1(1620, { vehicleCode: 'W1' })]) }, fail: ['p3'] });
  const it = xferOf(await planTrips(net(), XFROM, XTO, { now: NOW, deps }));
  assert.equal(it.leaveSource, 'live');
  assert.equal(busB(it).departSource, 'estimated');
  assert.equal(it.transfer.waitSource, 'estimated');
  assert.equal(busB(it).vehicle, null);
  near(busB(it).departAt, NOW + 1500 * 1000);
  assert.ok(it.arriveAt > busB(it).departAt);
});

test('planTrips: a direct trip with over 1 km on foot does not hide a change with little walking', async () => {
  const data = mkNet([S('a', 0), S('b', 700), S('c', 3000), S('d', 6000)], [mkRoute('T1', '1', ['a', 'b']), mkRoute('T2', '2', ['b', 'c', 'd'])]);
  const live = { a: res([veh('T1', 300, { vehicleCode: 'V1' })]), b: res([veh('T1', 360, { vehicleCode: 'V1' }), veh('T2', 1200, { vehicleCode: 'V2' })]) };
  const out = await planTrips(data, pt(-50), pt(6300), { now: NOW, deps: mkDeps({ live }) });
  assert.equal(out.itineraries[0].kind, 'transfer');
});
