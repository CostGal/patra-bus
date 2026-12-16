// TEL-488 PR C: the get-off alert («κατέβα»): stop order, registration, «left a stop», and the Reminder object.
// Route 1014 (Patras) starts 572 → 574 → 575 → 576 in web/data/routes.json: destination 576 has N-2 = 574, N-1 = 575.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { RFC, ENDPOINT, decrypt } from './webpush-helpers.mjs';
import { b64uEncode } from '../worker/src/webpush.js';
import {
  stopsBefore, validGetoff, startGetoff, decideGetoff, VEHICLE_RE, NEAR_2, LIVE_2, NEAR_1, LIVE_1,
} from '../worker/src/getoff.js';
import { ReminderBase, newAlertId, STEP_MS, FAR_STEP_MS, NO_BUS_STEP_MS, MIN_GAP_MS } from '../worker/src/reminder.js';
import worker from '../worker/src/index.js';

const STEPS = { step: STEP_MS, far: FAR_STEP_MS, noBus: NO_BUS_STEP_MS };
const T0 = Date.UTC(2026, 11, 16, 10, 0, 0);
const CODE = '20261216_1014_0010000_09_40';
const SUB = { endpoint: ENDPOINT, keys: { p256dh: RFC.uaPublic, auth: RFC.auth } };
const POS = { before2: '574', before1: '575' };

const bus = (etaSec, over = {}) => ({ routeCode: '1014', lineCode: '101', etaSec, live: true, vehicleCode: CODE, ...over });
const other = (etaSec) => bus(etaSec, { vehicleCode: '20261216_1014_0010000_09_55' });
const ans = (vehicles, fetchedAt = T0) => ({ fetchedAt, vehicles });
const EMPTY = ans([]);
const NO_SERVICE = { fetchedAt: T0, vehicles: [], noService: true };

// --- stop order ---
test('stopsBefore: N-2 and N-1 from the route\'s stop order', () => {
  assert.deepEqual(stopsBefore('patra', '1014', '576'), { before2: '574', before1: '575' });
  assert.deepEqual(stopsBefore('patra', '1014', '574'), { before2: null, before1: '572' }, '2nd stop: only N-1');
  assert.deepEqual(stopsBefore('patra', '1014', '572'), { error: 'stop' }, 'first stop: nothing before it');
  assert.deepEqual(stopsBefore('patra', '1014', '9999'), { error: 'stop' });
  assert.deepEqual(stopsBefore('patra', '9999', '576'), { error: 'route' });
  for (const r of ['__proto__', 'constructor', 'toString']) assert.deepEqual(stopsBefore('patra', r, '576'), { error: 'route' }, r);
  assert.deepEqual(stopsBefore('athens', '1014', '576'), { error: 'route' });
  const corfu = stopsBefore('corfu', '093', '0015');
  assert.ok(corfu.error || corfu.before1, 'Corfu routes are read too');
});

test('VEHICLE_RE: the two forms of TEL-485, nothing else', () => {
  for (const ok of [CODE, '1620331632811368635']) assert.match(ok, VEHICLE_RE);
  for (const bad of ['', '2026121_1014_0010000_09_40', '20261216_1014_001000_09_40', '20261216_1014_0010000_9_40', '1620331632', 'abc', '20261216-1014-0010000-09-40']) {
    assert.doesNotMatch(bad, VEHICLE_RE, bad);
  }
});

test('validGetoff: checks the code forms and the route data; vehicleCode stays a string', () => {
  const good = { subscription: SUB, city: 'patra', stop: '576', route: '1014', vehicleCode: CODE };
  const v = validGetoff(good);
  assert.ok(v.ok);
  assert.deepEqual(Object.keys(v.value).sort(), ['city', 'kind', 'route', 'stop', 'sub', 'vehicle']);
  for (const [over, field] of [
    [{ subscription: null }, 'subscription'],
    [{ city: 'athens' }, 'city'],
    [{ stop: 576 }, 'stop'],
    [{ route: 1014 }, 'route'],
    [{ vehicleCode: 1620331632811368635 }, 'vehicleCode'],
    [{ vehicleCode: 'x' }, 'vehicleCode'],
    [{ route: '9999' }, 'route'],
    [{ stop: '572' }, 'stop'],
    [{ stop: '9999' }, 'stop'],
  ]) assert.deepEqual(validGetoff({ ...good, ...over }), { ok: false, field }, JSON.stringify(over));
});

// --- case 1: getting on close to the destination (registration) ---
test('start: the bus is in N-2\'s list -> both notifications to come', () => {
  assert.deepEqual(startGetoff(POS, CODE, { a: ans([bus(600)]), b: ans([bus(700)]) }, T0), { sent: 0, seen: LIVE_2 | LIVE_1 });
  assert.deepEqual(startGetoff(POS, CODE, { a: ans([bus(60)]), b: ans([bus(150)]) }, T0), { sent: 0, seen: NEAR_2 | LIVE_2 | NEAR_1 | LIVE_1 });
});

test('start: got on at N-2 (gone from N-2\'s full list, close to N-1) -> only «next stop» to come', () => {
  const s = startGetoff(POS, CODE, { a: ans([other(300)]), b: ans([bus(90)]) }, T0);
  assert.deepEqual(s, { sent: 1, seen: NEAR_1 | LIVE_1 });
});

test('start: N-2 empty, failed or no service is no proof it passed -> from the beginning', () => {
  for (const a of [EMPTY, null, NO_SERVICE]) {
    assert.equal(startGetoff(POS, CODE, { a, b: ans([bus(90)]) }, T0).sent, 0, JSON.stringify(a));
  }
  // Far from N-1 and not in N-2's list: maybe N-2's list is just short; start from the beginning.
  assert.equal(startGetoff(POS, CODE, { a: ans([other(30)]), b: ans([bus(900)]) }, T0).sent, 0);
});

test('start: got on at N-1 (gone from N-1\'s full list, close to the destination) -> 409 too_close', () => {
  assert.deepEqual(startGetoff(POS, CODE, { a: ans([other(30)]), b: ans([other(200)]), d: ans([bus(150)]) }, T0), { error: 'too_close' });
  // 2.5 minutes from the destination proves nothing when N-1's answer proves nothing.
  for (const b of [EMPTY, null, NO_SERVICE]) {
    assert.ok(!startGetoff(POS, CODE, { a: ans([other(30)]), b, d: ans([bus(150)]) }, T0).error, JSON.stringify(b));
  }
});

test('start, bus alone: lists empty after it passed; within a minute of the next stop is the proof', () => {
  // Got on at N-2: N-2's list is empty, the bus is 40 s from N-1.
  assert.deepEqual(startGetoff(POS, CODE, { a: EMPTY, b: ans([bus(40)]) }, T0), { sent: 1, seen: NEAR_1 | LIVE_1 });
  // 90 s from N-1 with N-2 empty: not enough, from the beginning.
  assert.equal(startGetoff(POS, CODE, { a: EMPTY, b: ans([bus(90)]) }, T0).sent, 0);
  // Got on at N-1: both lists empty (or failed), 30 s from the destination -> too close.
  assert.deepEqual(startGetoff(POS, CODE, { a: EMPTY, b: EMPTY, d: ans([bus(30)]) }, T0), { error: 'too_close' });
  assert.deepEqual(startGetoff(POS, CODE, { a: null, b: null, d: ans([bus(30)]) }, T0), { error: 'too_close' });
});

test('start: the destination is the route\'s 2nd stop -> only «next stop» from the start', () => {
  assert.deepEqual(startGetoff({ before2: null, before1: '572' }, CODE, { a: null, b: ans([bus(400)]) }, T0), { sent: 1, seen: LIVE_1 });
});

test('start: the bus is nowhere yet -> from the beginning, nothing seen', () => {
  assert.deepEqual(startGetoff(POS, CODE, { a: ans([other(30)]), b: EMPTY, d: null }, T0), { sent: 0, seen: 0 });
});

// --- case 2: «left a stop» only after a close sighting and a full answer without it ---
const row = (over = {}) => ({ id: 'patra.x', city: 'patra', stop: '576', route: '1014', vehicle: CODE, sent: 0, seen: 0, ...over });

test('left N-2: close sighting, then missing from a successful, non-empty answer -> «2 stops», with live', () => {
  let d = decideGetoff(row(), POS, { a: ans([bus(100)]), b: ans([bus(200)]) }, T0, STEPS);
  assert.equal(d.send, undefined);
  assert.equal(d.seen & NEAR_2, NEAR_2);
  d = decideGetoff(row({ seen: d.seen }), POS, { a: ans([other(500)]), b: ans([bus(90)]) }, T0, STEPS);
  assert.deepEqual(d.send, { kind: 'getoff', id: 'patra.x', city: 'patra', stop: '576', route: '1014', left: 2, live: true });
  assert.equal(d.sent, 1);
  assert.equal(d.done, false);
});

test('left: a failed call, a timeout, an empty list or «no service» never counts', () => {
  const seen = NEAR_2 | LIVE_2;
  for (const a of [null, EMPTY, NO_SERVICE]) {
    const d = decideGetoff(row({ seen }), POS, { a, b: ans([bus(90)]) }, T0, STEPS);
    assert.equal(d.send, undefined, JSON.stringify(a));
    assert.equal(d.sent, 0);
    assert.equal(d.next, T0 + STEP_MS, 'checked again soon');
  }
  const seenB = NEAR_1 | LIVE_1;
  for (const b of [null, EMPTY, NO_SERVICE]) {
    assert.equal(decideGetoff(row({ sent: 1, seen: seenB }), POS, { a: null, b }, T0, STEPS).send, undefined, JSON.stringify(b));
  }
});

test('left: never seen there, or seen only far away (a short list may drop it), is not «left»', () => {
  assert.equal(decideGetoff(row(), POS, { a: ans([other(60)]), b: ans([bus(90)]) }, T0, STEPS).send, undefined);
  let d = decideGetoff(row(), POS, { a: ans([bus(600)]), b: ans([bus(700)]) }, T0, STEPS);
  assert.equal(d.seen & NEAR_2, 0);
  d = decideGetoff(row({ seen: d.seen }), POS, { a: ans([other(60)]), b: ans([bus(650)]) }, T0, STEPS);
  assert.equal(d.send, undefined);
});

test('left, bus alone: an empty list after the close sighting, then within a minute of the next stop', () => {
  const seenA = NEAR_2 | LIVE_2;
  // N-2 empty, 90 s from N-1: not yet.
  assert.equal(decideGetoff(row({ seen: seenA }), POS, { a: EMPTY, b: ans([bus(90)]) }, T0, STEPS).send, undefined);
  // N-2 empty (or failed), 50 s from N-1: left N-2.
  for (const a of [EMPTY, null, NO_SERVICE]) {
    const d = decideGetoff(row({ seen: seenA }), POS, { a, b: ans([bus(50)]) }, T0, STEPS);
    assert.equal(d.send?.left, 2, JSON.stringify(a));
  }
  // N-1 empty, 50 s from the destination: left N-1.
  const d = decideGetoff(row({ sent: 1, seen: NEAR_1 | LIVE_1 }), POS, { a: null, b: EMPTY, d: ans([bus(50)]) }, T0, STEPS);
  assert.equal(d.send?.left, 1);
  assert.equal(d.done, true);
  // 90 s from the destination: not yet.
  assert.equal(decideGetoff(row({ sent: 1, seen: NEAR_1 }), POS, { a: null, b: EMPTY, d: ans([bus(90)]) }, T0, STEPS).send, undefined);
});

test('left: still in that stop\'s own list is never «left», even within a minute of the next stop', () => {
  // Two stops a few seconds apart: 5 s from N-2 and 40 s from N-1 at once.
  assert.equal(decideGetoff(row({ seen: NEAR_2 }), POS, { a: ans([bus(5)]), b: ans([bus(40)]) }, T0, STEPS).send, undefined);
  assert.equal(decideGetoff(row({ sent: 1, seen: NEAR_1 }), POS, { a: null, b: ans([bus(5)]), d: ans([bus(40)]) }, T0, STEPS).send, undefined);
});

test('needsDestination: only once the bus may be past N-1', async () => {
  const { needsDestination } = await import('../worker/src/getoff.js');
  assert.equal(needsDestination(row(), ans([bus(900)])), false, 'in N-1\'s list');
  assert.equal(needsDestination(row(), EMPTY), false, 'far away, never close to N-1, «2 stops» still to come');
  assert.equal(needsDestination(row({ seen: NEAR_1 }), EMPTY), true);
  assert.equal(needsDestination(row({ sent: 1 }), null), true);
});

test('left N-1: «next stop is yours», then the alert is done; a scheduled bus says live: false', () => {
  const d = decideGetoff(row({ sent: 1, seen: NEAR_1 }), POS, { a: null, b: ans([other(400)]) }, T0, STEPS);
  assert.deepEqual(d.send, { kind: 'getoff', id: 'patra.x', city: 'patra', stop: '576', route: '1014', left: 1, live: false });
  assert.equal(d.done, true);
});

test('left N-1 before «2 stops» went out: only «next stop», never a late «2 stops»', () => {
  const d = decideGetoff(row({ sent: 0, seen: NEAR_2 | NEAR_1 | LIVE_1 }), POS, { a: ans([other(500)]), b: ans([other(400)]) }, T0, STEPS);
  assert.equal(d.send.left, 1);
  assert.equal(d.done, true);
});

test('next check: often when close, rarely when far, a minute when not in the list', () => {
  assert.equal(decideGetoff(row(), POS, { a: ans([bus(200)]), b: ans([bus(300)]) }, T0, STEPS).next, T0 + STEP_MS);
  assert.equal(decideGetoff(row(), POS, { a: ans([bus(240 + 120)]), b: ans([bus(500)]) }, T0, STEPS).next, T0 + 60_000);
  assert.equal(decideGetoff(row(), POS, { a: ans([bus(3600)]), b: ans([bus(3700)]) }, T0, STEPS).next, T0 + FAR_STEP_MS);
  assert.equal(decideGetoff(row(), POS, { a: ans([other(60)]), b: EMPTY }, T0, STEPS).next, T0 + NO_BUS_STEP_MS);
  // After «2 stops», N-1 is the one watched.
  assert.equal(decideGetoff(row({ sent: 1 }), POS, { a: null, b: ans([bus(100)]) }, T0, STEPS).next, T0 + STEP_MS);
});

// --- the Reminder object, end to end ---
function doState() {
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec(query, ...binds) {
      const stmt = db.prepare(query);
      const rows = /^\s*SELECT/i.test(query) ? stmt.all(...binds).map((r) => ({ ...r })) : (stmt.run(...binds), []);
      return { toArray: () => rows };
    },
  };
  return { storage: { sql, alarm: null, async setAlarm(t) { this.alarm = t; }, async deleteAlarm() { this.alarm = null; } } };
}

async function vapidEnv() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { VAPID_PUBLIC_KEY: b64uEncode(pub), VAPID_PRIVATE_KEY: d, VAPID_SUBJECT: 'https://costgal.github.io/patra-bus/' };
}

// A city object whose citybus.gr is a script: `script(stop)` gives the answer for that stop now. The trip tests make
// every alert due at each step (next = 0) and clear the 15 s memo: they test what a sighting means, not the cadence.
async function world(script, { push = 201 } = {}) {
  const counts = [];
  const asked = [];
  const pushes = [];
  const env = {
    ...(await vapidEnv()),
    COUNTERS: { idFromName: (n) => n, get: () => ({ fetch: async (_u, init) => { counts.push(JSON.parse(init.body)); return new Response('{}'); } }) },
  };
  const state = doState();
  const obj = new (class extends ReminderBase {
    async live(city, stop) {
      asked.push(stop);
      const a = script(stop);
      if (a instanceof Error) throw a;
      return a;
    }
  })(state, env);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { pushes.push({ url: String(url), init }); return new Response(null, { status: typeof push === 'function' ? push() : push }); };
  const rows = () => state.storage.sql.exec('SELECT * FROM alerts').toArray();
  const payloads = async () => Promise.all(pushes.map(async (p) => JSON.parse(await decrypt(p.init.body, RFC.uaPrivate, RFC.uaPublic, RFC.auth))));
  return { obj, env, counts, asked, pushes, rows, payloads, restore: () => { globalThis.fetch = realFetch; } };
}

const getoff = (over = {}) => ({ kind: 'getoff', sub: SUB, city: 'patra', stop: '576', route: '1014', vehicle: CODE, id: newAlertId('patra'), ...over });

test('object: a whole trip -> exactly two notifications (N-2, N-1), push +2, then the row is gone', async () => {
  // The bus approaches 574, passes it, approaches 575, passes it. Other buses keep every list non-empty.
  const timeline = [
    { 574: [bus(400)], 575: [bus(480)] },
    { 574: [bus(150)], 575: [bus(230)] },
    { 574: [bus(20)], 575: [bus(100)] },
    { 574: [other(600)], 575: [bus(60)] }, // left 574
    { 574: [other(580)], 575: [bus(10)] },
    { 574: [other(560)], 575: [other(680)] }, // left 575
  ];
  let step = 0;
  const w = await world((stop) => ans(timeline[step][stop] ?? [other(900)], T0 + step * MIN_GAP_MS));
  try {
    const { id } = await w.obj.add(getoff(), T0);
    for (step = 0; step < timeline.length; step++) {
      w.obj.memo?.clear(); w.obj.sql.exec('UPDATE alerts SET next = 0');
      await w.obj.run(T0 + step * MIN_GAP_MS);
    }
    const p = await w.payloads();
    assert.deepEqual(p, [
      { kind: 'getoff', id, city: 'patra', stop: '576', route: '1014', left: 2, live: true },
      { kind: 'getoff', id, city: 'patra', stop: '576', route: '1014', left: 1, live: true },
    ]);
    assert.deepEqual(w.counts.map((c) => c.metric), ['push', 'push']);
    assert.deepEqual(w.counts.map((c) => c.city), ['patra', 'patra']);
    assert.equal(w.rows().length, 0);
  } finally { w.restore(); }
});

test('object: a bus alone on the line (empty lists once passed) -> still exactly two notifications', async () => {
  // Nothing else runs: each stop's list holds only this bus until it passes, then it is empty.
  const timeline = [
    { 574: [bus(200)], 575: [bus(280)], 576: [bus(350)] },
    { 574: [bus(30)], 575: [bus(110)], 576: [bus(180)] },
    { 574: [], 575: [bus(70)], 576: [bus(140)] }, // N-2 empty: 70 s from N-1 is not yet proof
    { 574: [], 575: [bus(40)], 576: [bus(110)] }, // 40 s from N-1: left N-2
    { 574: [], 575: [bus(5)], 576: [bus(75)] },
    { 574: [], 575: [], 576: [bus(45)] }, // N-1 empty, 45 s from the destination: left N-1
    { 574: [], 575: [], 576: [] },
  ];
  let step = 0;
  const w = await world((stop) => ans(timeline[step][stop] ?? [], T0 + step * MIN_GAP_MS));
  try {
    await w.obj.add(getoff(), T0);
    const sentAt = [];
    for (step = 0; step < timeline.length; step++) {
      w.obj.memo?.clear(); w.obj.sql.exec('UPDATE alerts SET next = 0');
      const before = w.pushes.length;
      await w.obj.run(T0 + step * MIN_GAP_MS);
      if (w.pushes.length > before) sentAt.push(step);
    }
    assert.deepEqual((await w.payloads()).map((p) => [p.left, p.live]), [[2, true], [1, true]]);
    assert.deepEqual(sentAt, [3, 5]);
    assert.equal(w.rows().length, 0);
    assert.deepEqual(w.counts.map((c) => c.metric), ['push', 'push']);
  } finally { w.restore(); }
});

test('object: got on at N-2 -> registration skips «2 stops»; only «next stop» is sent', async () => {
  let step = 0;
  const lists = [
    { 574: [other(500)], 575: [bus(90)] },
    { 574: [other(480)], 575: [bus(20)] },
    { 574: [other(460)], 575: [other(700)] },
  ];
  const w = await world((stop) => ans(lists[step][stop] ?? [other(900)], T0 + step * MIN_GAP_MS));
  try {
    await w.obj.add(getoff(), T0);
    assert.equal(w.rows()[0].sent, 1);
    for (step = 0; step < lists.length; step++) {
      w.obj.memo?.clear(); w.obj.sql.exec('UPDATE alerts SET next = 0');
      await w.obj.run(T0 + step * MIN_GAP_MS);
    }
    assert.deepEqual((await w.payloads()).map((p) => p.left), [1]);
    assert.ok(!w.asked.slice(2).includes('574'), 'N-2 is not asked once its notification is out of the picture');
  } finally { w.restore(); }
});

test('object: registration asks each stop once; the first run in the same 15 s asks nothing again', async () => {
  const w = await world((stop) => ans(stop === '574' ? [bus(400)] : [bus(480)]));
  try {
    await w.obj.add(getoff(), T0);
    assert.deepEqual(w.asked, ['574', '575']);
    w.obj.sql.exec("INSERT INTO meta (k, v) VALUES ('lastRun', 0) ON CONFLICT (k) DO UPDATE SET v = 0");
    await w.obj.run(T0 + 1000);
    assert.deepEqual(w.asked, ['574', '575'], 'served from the 15 s memo');
  } finally { w.restore(); }
});

test('object: a failed «2 stops» is not retried later; 404/410 ends the alert', async () => {
  let step = 0;
  const seq = [{ 574: [bus(30)], 575: [bus(110)] }, { 574: [other(500)], 575: [bus(70)] }];
  let w = await world((stop) => ans(seq[step][stop]), { push: 500 });
  try {
    await w.obj.add(getoff(), T0);
    for (step = 0; step < seq.length; step++) { w.obj.memo?.clear(); w.obj.sql.exec('UPDATE alerts SET next = 0'); await w.obj.run(T0 + step * MIN_GAP_MS); }
    assert.equal(w.pushes.length, 1);
    assert.equal(w.rows()[0].sent, 1, 'moved on to «next stop»');
    assert.deepEqual(w.counts, []);
  } finally { w.restore(); }

  w = await world((stop) => ans(seq[step][stop]), { push: 410 });
  try {
    await w.obj.add(getoff(), T0);
    for (step = 0; step < seq.length; step++) { w.obj.memo?.clear(); w.obj.sql.exec('UPDATE alerts SET next = 0'); await w.obj.run(T0 + step * MIN_GAP_MS); }
    assert.equal(w.rows().length, 0);
  } finally { w.restore(); }
});

// --- the route ---
async function routes(script) {
  const objs = {};
  const env = { ALLOWED_ORIGIN: 'http://localhost:8080', KV: { get: async () => null, put: async () => {} }, ...(await vapidEnv()) };
  env.REMINDER = {
    idFromName: (n) => n,
    get: (name) => {
      objs[name] ??= new (class extends ReminderBase { async live(_c, stop) { return script(stop); } })(doState(), env);
      return { fetch: (url, init) => objs[name].fetch(new Request(url, init)) };
    },
  };
  let ip = 0;
  const post = (body) => worker.fetch(new Request('https://w.test/api/push/getoff', {
    method: 'POST', body: JSON.stringify(body),
    headers: { Origin: 'http://localhost:8080', 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.49.0.${++ip}` },
  }), env, { waitUntil: () => {} });
  return { objs, post };
}

const body = { subscription: SUB, city: 'patra', stop: '576', route: '1014', vehicleCode: CODE };

test('route: POST /api/push/getoff -> 201 with a Patras id; the row keeps vehicleCode as given', async () => {
  const r = await routes((stop) => ans(stop === '574' ? [bus(400)] : [bus(480)]));
  const res = await r.post(body);
  assert.equal(res.status, 201);
  const { id } = await res.json();
  assert.match(id, /^patra\.[0-9a-f]{32}$/);
  const rows = r.objs.patra.sql.exec('SELECT kind, stop, route, vehicle, minutes FROM alerts').toArray();
  assert.deepEqual(rows, [{ kind: 'getoff', stop: '576', route: '1014', vehicle: CODE, minutes: null }]);
});

test('route: 409 too_close when the bus is already past N-1; nothing is kept', async () => {
  const r = await routes((stop) => ans(stop === '576' ? [bus(60)] : [other(300)]));
  const res = await r.post(body);
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: 'too_close' });
  assert.equal(r.objs.patra.sql.exec('SELECT * FROM alerts').toArray().length, 0);
});

test('route: 400 with the field for a route, stop or vehicleCode that does not fit', async () => {
  const r = await routes(() => EMPTY);
  for (const [over, field] of [[{ route: '9999' }, 'route'], [{ stop: '572' }, 'stop'], [{ vehicleCode: 'abc' }, 'vehicleCode']]) {
    const res = await r.post({ ...body, ...over });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'bad_request', field });
  }
});
