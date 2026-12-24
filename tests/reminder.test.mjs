// TEL-488: the Reminder Durable Object (arrival reminder) and the /api/push/* routes, run for real on node:sqlite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { RFC, ENDPOINT, decrypt } from './webpush-helpers.mjs';
import { b64uEncode } from '../worker/src/webpush.js';
import {
  ReminderBase, alertCity, newAlertId, validReminder, decideReminder,
  LIFETIME_MS, MIN_GAP_MS, STEP_MS, FAR_STEP_MS, NO_BUS_STEP_MS, MAX_ALERTS_PER_ENDPOINT, MAX_TRIES,
} from '../worker/src/reminder.js';
import worker from '../worker/src/index.js';

// --- a SQLite Durable Object, as Cloudflare gives it (same shape as tests/do-classes.test.mjs) ---
function doState() {
  const db = new DatabaseSync(':memory:');
  const sql = {
    exec(query, ...binds) {
      const stmt = db.prepare(query);
      const rows = /^\s*SELECT/i.test(query) ? stmt.all(...binds).map((r) => ({ ...r })) : (stmt.run(...binds), []);
      return { toArray: () => rows };
    },
  };
  const storage = {
    sql,
    alarm: null,
    async setAlarm(t) { this.alarm = t; },
    async deleteAlarm() { this.alarm = null; },
    async getAlarm() { return this.alarm; },
  };
  return { storage };
}

const SUB = { endpoint: ENDPOINT, keys: { p256dh: RFC.uaPublic, auth: RFC.auth } };
const T0 = Date.UTC(2026, 11, 16, 10, 0, 0);

// A VAPID pair made here (never a real one: CLAUDE.md rule 7).
async function vapidEnv() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { VAPID_PUBLIC_KEY: b64uEncode(pub), VAPID_PRIVATE_KEY: d, VAPID_SUBJECT: 'https://costgal.github.io/patra-bus/' };
}

// A Reminder object with a fake live() and a fake push service (global fetch), recording what happened.
async function world({ answers = {}, push = 201, env: extraEnv = {} } = {}) {
  const counts = [];
  const liveCalls = [];
  const pushes = [];
  const env = {
    ...(await vapidEnv()),
    COUNTERS: { idFromName: (n) => n, get: () => ({ fetch: async (_u, init) => { counts.push(JSON.parse(init.body)); return new Response('{}'); } }) },
    ...extraEnv,
  };
  class R extends ReminderBase {
    async live(city, stop) {
      liveCalls.push(`${city}/${stop}`);
      const a = typeof answers === 'function' ? answers(city, stop) : answers[`${city}/${stop}`];
      if (a instanceof Error) throw a;
      return a ?? { fetchedAt: T0, vehicles: [] };
    }
  }
  const state = doState();
  const obj = new R(state, env);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    pushes.push({ url: String(url), init });
    return new Response(null, { status: typeof push === 'function' ? push() : push });
  };
  const restore = () => { globalThis.fetch = realFetch; };
  const rows = () => state.storage.sql.exec('SELECT * FROM alerts').toArray();
  return { obj, state, env, counts, liveCalls, pushes, restore, rows };
}

const reminder = (over = {}) => ({ kind: 'reminder', sub: SUB, city: 'patra', stop: '1011', route: '6011', minutes: 5, id: newAlertId('patra'), ...over });
const bus = (etaSec, over = {}) => ({ routeCode: '6011', lineCode: '601', etaSec, live: true, vehicleCode: '20261216_6011_0010000_10_05', ...over });
const answer = (vehicles, fetchedAt = T0) => ({ fetchedAt, vehicles });

// --- ids and validation ---
test('alert id: the city and 128 random bits; alertCity reads the city back', () => {
  const a = newAlertId('corfu');
  assert.match(a, /^corfu\.[0-9a-f]{32}$/);
  assert.notEqual(a, newAlertId('corfu'));
  assert.equal(alertCity(a), 'corfu');
  for (const bad of ['athens.' + 'a'.repeat(32), 'patra.' + 'a'.repeat(31), 'patra.' + 'A'.repeat(32), 'reminders/' + 'a'.repeat(32), 'constructor.' + 'a'.repeat(32), '', null, 7]) {
    assert.equal(alertCity(bad), null, String(bad));
  }
});

test('validReminder: subscription, city, stop and route as strings, minutes 1-30', () => {
  const good = { subscription: SUB, city: 'patra', stop: '1011', route: '093', minutes: 5 };
  const v = validReminder(good);
  assert.ok(v.ok);
  assert.equal(v.value.route, '093', 'leading zero kept');
  assert.deepEqual(Object.keys(v.value).sort(), ['city', 'kind', 'minutes', 'route', 'stop', 'sub']);
  for (const [over, field] of [
    [{ subscription: { ...SUB, endpoint: 'https://evil.example/x' } }, 'subscription'],
    [{ city: 'athens' }, 'city'],
    [{ stop: 1011 }, 'stop'],
    [{ stop: '1234567' }, 'stop'],
    [{ stop: '10a1' }, 'stop'],
    [{ route: 6011 }, 'route'],
    [{ route: '' }, 'route'],
    [{ minutes: 0 }, 'minutes'],
    [{ minutes: 31 }, 'minutes'],
    [{ minutes: 2.5 }, 'minutes'],
    [{ minutes: '5' }, 'minutes'],
  ]) assert.deepEqual(validReminder({ ...good, ...over }), { ok: false, field }, JSON.stringify(over));
  assert.deepEqual(validReminder([]), { ok: false, field: 'json' });
});

// --- deciding ---
test('decideReminder: sends at or under the minutes, aged by the answer\'s fetchedAt', () => {
  const row = { id: 'patra.x', city: 'patra', stop: '1011', route: '6011', minutes: 5 };
  assert.ok(decideReminder(row, answer([bus(300)]), T0).send);
  assert.equal(decideReminder(row, answer([bus(301)]), T0).send, undefined);
  // A cached answer 60 s old: 330 s then is 270 s now.
  const d = decideReminder(row, answer([bus(330, { live: false })], T0 - 60_000), T0);
  assert.deepEqual(d.send, { kind: 'reminder', id: 'patra.x', city: 'patra', stop: '1011', route: '6011', minutes: 5, eta: 5, live: false });
});

test('decideReminder: other routes do not count; far away means a later check, at most 5 minutes', () => {
  const row = { id: 'patra.x', city: 'patra', stop: '1011', route: '6011', minutes: 5 };
  assert.deepEqual(decideReminder(row, answer([bus(60, { routeCode: '6012' })]), T0), { next: T0 + NO_BUS_STEP_MS });
  assert.deepEqual(decideReminder(row, answer([bus(320)]), T0), { next: T0 + STEP_MS });
  assert.deepEqual(decideReminder(row, answer([bus(300 + 120)]), T0), { next: T0 + 60_000 });
  assert.deepEqual(decideReminder(row, answer([bus(3600)]), T0), { next: T0 + FAR_STEP_MS });
  assert.deepEqual(decideReminder(row, null, T0), { next: T0 + STEP_MS });
  // A bus that has already gone (more than 15 s past) is not the next one.
  assert.deepEqual(decideReminder(row, answer([bus(10)], T0 - 60_000), T0), { next: T0 + NO_BUS_STEP_MS });
});

// --- the object ---
test('Reminder: add keeps only the alert fields and sets the alarm; nothing about the device but the subscription', async () => {
  const w = await world();
  try {
    const out = await w.obj.add(reminder({ id: 'patra.' + 'b'.repeat(32) }), T0);
    assert.deepEqual(out, { id: 'patra.' + 'b'.repeat(32), expiresAt: T0 + LIFETIME_MS });
    const [row] = w.rows();
    assert.deepEqual(
      { ...row },
      { id: out.id, kind: 'reminder', city: 'patra', endpoint: ENDPOINT, p256dh: RFC.uaPublic, auth: RFC.auth, stop: '1011', route: '6011', minutes: 5, vehicle: null, sent: 0, seen: 0, tries: 0, created: T0, next: T0 },
    );
    assert.equal(w.state.storage.alarm, T0, 'the first check right away');
  } finally { w.restore(); }
});

test('Reminder: one notification when the bus is in time, then the row is gone and push +1 (city only)', async () => {
  const w = await world({ answers: { 'patra/1011': answer([bus(240, { live: true })]) } });
  try {
    const { id } = await w.obj.add(reminder(), T0);
    await w.obj.run(T0);
    assert.equal(w.pushes.length, 1);
    assert.equal(w.pushes[0].url, ENDPOINT);
    const payload = JSON.parse(await decrypt(w.pushes[0].init.body, RFC.uaPrivate, RFC.uaPublic, RFC.auth));
    assert.deepEqual(payload, { kind: 'reminder', id, city: 'patra', stop: '1011', route: '6011', minutes: 5, eta: 4, live: true });
    assert.equal(w.rows().length, 0);
    assert.deepEqual(w.counts, [{ day: '2026-12-16', metric: 'push', city: 'patra' }]);
    await w.obj.schedule(T0);
    assert.equal(w.state.storage.alarm, null, 'no alerts, no alarm');
    // Nothing more is ever sent for it.
    await w.obj.run(T0 + 60_000);
    assert.equal(w.pushes.length, 1);
  } finally { w.restore(); }
});

test('Reminder: far bus -> no send, checked again later; two alerts on one stop ask it once', async () => {
  const w = await world({ answers: { 'patra/1011': answer([bus(1200)]) } });
  try {
    await w.obj.add(reminder(), T0);
    await w.obj.add(reminder({ minutes: 10 }), T0);
    await w.obj.run(T0);
    assert.deepEqual(w.liveCalls, ['patra/1011']);
    assert.equal(w.pushes.length, 0);
    assert.deepEqual(w.rows().map((r) => r.next).sort(), [T0 + 5 * 60_000, T0 + FAR_STEP_MS].sort());
  } finally { w.restore(); }
});

test('Reminder: runs are at least 15 s apart, so a stop is never asked more often (citybus.gr floor)', async () => {
  const w = await world({ answers: { 'patra/1011': answer([bus(1200)]) } });
  try {
    await w.obj.add(reminder(), T0);
    await w.obj.run(T0);
    w.state.storage.sql.exec('UPDATE alerts SET next = ?', T0);
    await w.obj.run(T0 + 5_000);
    assert.deepEqual(w.liveCalls, ['patra/1011']);
    await w.obj.schedule(T0 + 5_000);
    assert.equal(w.state.storage.alarm, T0 + MIN_GAP_MS);
    await w.obj.run(T0 + MIN_GAP_MS);
    assert.equal(w.liveCalls.length, 2);
  } finally { w.restore(); }
});

test('Reminder: cancel removes it; a cancel while the run waits for citybus.gr sends nothing', async () => {
  let w;
  w = await world({ answers: () => { w.obj.cancel(w.rows()[0]?.id); return answer([bus(60)]); } });
  try {
    await w.obj.add(reminder(), T0);
    await w.obj.run(T0);
    assert.equal(w.pushes.length, 0);
    assert.equal(w.rows().length, 0);
  } finally { w.restore(); }
});

test('Reminder: 90 minutes after it was made it is deleted, sent or not', async () => {
  const w = await world({ answers: { 'patra/1011': answer([]) } });
  try {
    await w.obj.add(reminder(), T0);
    await w.obj.run(T0 + LIFETIME_MS - 1);
    assert.equal(w.rows().length, 1);
    await w.obj.run(T0 + LIFETIME_MS);
    assert.equal(w.rows().length, 0);
    assert.equal(w.pushes.length, 0);
  } finally { w.restore(); }
});

test('Reminder: the alarm is never later than the moment an alert turns 90 minutes old', async () => {
  const w = await world({ answers: { 'patra/1011': answer([bus(3600)]) } });
  try {
    await w.obj.add(reminder(), T0);
    const late = T0 + LIFETIME_MS - 60_000;
    await w.obj.run(late); // bus far away: next check would be 5 minutes later, past the 90'
    await w.obj.schedule(late);
    assert.equal(w.state.storage.alarm, T0 + LIFETIME_MS);
  } finally { w.restore(); }
});

test('Reminder: 404/410 from the push service deletes it without counting; other failures retry, then give up', async () => {
  let w = await world({ answers: { 'patra/1011': answer([bus(60)]) }, push: 410 });
  try {
    await w.obj.add(reminder(), T0);
    await w.obj.run(T0);
    assert.equal(w.rows().length, 0);
    assert.deepEqual(w.counts, []);
  } finally { w.restore(); }

  w = await world({ answers: { 'patra/1011': answer([bus(60)]) }, push: 500 });
  try {
    await w.obj.add(reminder(), T0);
    for (let i = 0; i < MAX_TRIES; i++) await w.obj.run(T0 + i * STEP_MS);
    assert.equal(w.pushes.length, MAX_TRIES);
    assert.equal(w.rows().length, 0);
    assert.deepEqual(w.counts, []);
  } finally { w.restore(); }
});

test('Reminder: a live error is a later check; without the VAPID secrets nothing is sent', async () => {
  let w = await world({ answers: { 'patra/1011': new Error('upstream') } });
  try {
    await w.obj.add(reminder(), T0);
    await w.obj.run(T0);
    assert.equal(w.rows()[0].next, T0 + STEP_MS);
  } finally { w.restore(); }

  w = await world({ answers: { 'patra/1011': answer([bus(60)]) }, env: { VAPID_PRIVATE_KEY: undefined } });
  try {
    await w.obj.add(reminder(), T0);
    await w.obj.run(T0);
    assert.equal(w.pushes.length, 0);
    assert.equal(w.rows()[0].tries, 1);
  } finally { w.restore(); }
});

test('Reminder: at most 5 alerts per subscription', async () => {
  const w = await world();
  try {
    // fetch() reads the real clock (Date.now()), so add the first 5 at that time too: added at T0, they would be
    // past 90′ and expired by the 6th call on any later day.
    for (let i = 0; i < MAX_ALERTS_PER_ENDPOINT; i++) await w.obj.add(reminder(), Date.now());
    const res = await w.obj.fetch(new Request('https://reminder/add', { method: 'POST', body: JSON.stringify(reminder()) }));
    assert.equal(res.status, 429);
    assert.deepEqual(await res.json(), { error: 'too_many' });
  } finally { w.restore(); }
});

test('Reminder: alarm() never throws (a thrown alarm is retried within seconds)', async () => {
  const w = await world();
  try {
    await w.obj.add(reminder(), T0);
    w.obj.run = async () => { throw new Error('boom'); };
    await w.obj.alarm();
  } finally { w.restore(); }
});

// --- the routes ---
async function routes({ secrets = true, binding = true } = {}) {
  const objs = {};
  const env = {
    ALLOWED_ORIGIN: 'http://localhost:8080',
    KV: { get: async () => null, put: async () => {} },
    ...(secrets ? await vapidEnv() : { VAPID_SUBJECT: 'https://costgal.github.io/patra-bus/' }),
  };
  if (binding) {
    env.REMINDER = {
      idFromName: (n) => n,
      get: (name) => {
        objs[name] ??= new (class extends ReminderBase { async live() { return answer([]); } })(doState(), env);
        return { fetch: (url, init) => objs[name].fetch(new Request(url, init)) };
      },
    };
  }
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  let ip = 0;
  const call = (method, path, body, headers = {}) => worker.fetch(new Request(`https://w.test${path}`, {
    method,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    headers: { Origin: 'http://localhost:8080', 'CF-Connecting-IP': `10.48.8.${++ip % 250}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
  }), env, ctx);
  return { env, objs, call };
}

const reminderBody = { subscription: SUB, city: 'corfu', stop: '0015', route: '093', minutes: 7 };

test('routes: GET /api/push/vapid gives the public key; 503 without the secrets', async () => {
  let r = await routes();
  let res = await r.call('GET', '/api/push/vapid');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { publicKey: r.env.VAPID_PUBLIC_KEY });
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8080');
  r = await routes({ secrets: false });
  res = await r.call('GET', '/api/push/vapid');
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'push_unavailable' });
  assert.equal((await r.call('POST', '/api/push/reminder', reminderBody)).status, 503);
});

test('routes: POST /api/push/reminder -> 201 with an id of that city, kept in that city\'s object', async () => {
  const r = await routes();
  const res = await r.call('POST', '/api/push/reminder', reminderBody);
  assert.equal(res.status, 201);
  const { id, expiresAt } = await res.json();
  assert.equal(alertCity(id), 'corfu');
  assert.ok(expiresAt > Date.now());
  const rows = r.objs.corfu.sql.exec('SELECT stop, route, minutes, city FROM alerts').toArray();
  assert.deepEqual(rows, [{ stop: '0015', route: '093', minutes: 7, city: 'corfu' }]);
  assert.equal(r.objs.patra, undefined);

  // Cancel: 204, gone from the object; again 204.
  assert.equal((await r.call('DELETE', `/api/push/${id}`)).status, 204);
  assert.equal(r.objs.corfu.sql.exec('SELECT * FROM alerts').toArray().length, 0);
  assert.equal((await r.call('DELETE', `/api/push/${id}`)).status, 204);
  assert.equal((await r.call('DELETE', `/api/push/patra.${'c'.repeat(32)}`)).status, 204);
});

test('routes: refusals, cheapest first', async () => {
  const r = await routes();
  const cases = [
    [['POST', '/api/push/reminder', reminderBody, { Origin: 'https://evil.example' }], 403, { error: 'forbidden' }],
    [['POST', '/api/push/reminder', 'x', { 'Content-Type': 'text/plain' }], 415, { error: 'bad_request', field: 'content-type' }],
    [['POST', '/api/push/reminder', reminderBody, { 'Content-Length': '5000' }], 413, { error: 'too_large' }],
    [['POST', '/api/push/reminder', '{"a":"' + 'x'.repeat(3000) + '"}'], 413, { error: 'too_large' }],
    [['POST', '/api/push/reminder', '{nope'], 400, { error: 'bad_request', field: 'json' }],
    [['POST', '/api/push/reminder', { ...reminderBody, minutes: 45 }], 400, { error: 'bad_request', field: 'minutes' }],
    [['POST', '/api/push/reminder', { ...reminderBody, subscription: { ...SUB, endpoint: 'https://169.254.169.254/' } }], 400, { error: 'bad_request', field: 'subscription' }],
  ];
  for (const [args, status, body] of cases) {
    const res = await r.call(...args);
    assert.equal(res.status, status, JSON.stringify(args).slice(0, 90));
    assert.deepEqual(await res.json(), body);
  }
});

test('routes: the old push paths and unknown ones stay 404 (old installs read it as done)', async () => {
  const r = await routes();
  for (const [m, p] of [['GET', '/api/push/key'], ['POST', '/api/push/reminders'], ['DELETE', `/api/push/reminders/${'a'.repeat(32)}`],
    ['DELETE', `/api/push/${'a'.repeat(32)}`], ['GET', '/api/push/reminder'], ['POST', '/api/push/vapid'], ['DELETE', '/api/push/athens.' + 'a'.repeat(32)]]) {
    const res = await r.call(m, p);
    assert.equal(res.status, 404, `${m} ${p}`);
  }
});

test('routes: rate limited by IP, in memory (the IP is only a key)', async () => {
  const r = await routes();
  const same = { 'CF-Connecting-IP': '10.48.9.9' };
  let last;
  for (let i = 0; i < 31; i++) last = await r.call('GET', '/api/push/vapid', undefined, same);
  assert.equal(last.status, 429);
  assert.equal(last.headers.get('Retry-After'), '600');
});

test('routes: the Cloudflare binding PUSH_LIMIT is asked with push:<IP>', async () => {
  const r = await routes();
  const keys = [];
  r.env.PUSH_LIMIT = { limit: async ({ key }) => { keys.push(key); return { success: false }; } };
  const res = await r.call('GET', '/api/push/vapid', undefined, { 'CF-Connecting-IP': '10.48.7.7' });
  assert.equal(res.status, 429);
  assert.deepEqual(keys, ['push:10.48.7.7']);
});

test('routes: cancel works without the secrets or the binding; a failing object is 503', async () => {
  let r = await routes({ secrets: false, binding: false });
  assert.equal((await r.call('DELETE', `/api/push/patra.${'d'.repeat(32)}`)).status, 204);
  r = await routes();
  r.env.REMINDER = { idFromName: (n) => n, get: () => ({ fetch: async () => { throw new Error('DO reset'); } }) };
  const res = await r.call('DELETE', `/api/push/patra.${'d'.repeat(32)}`);
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { error: 'push_unavailable' });
});

test('liveBody with kv:false (the Reminder object): a throwing Cache API never falls back to KV', async () => {
  const { liveBody } = await import('../worker/src/index.js');
  const realCaches = globalThis.caches;
  const realFetch = globalThis.fetch;
  const kvPuts = [];
  globalThis.caches = { default: { match: async () => { throw new Error('no cache here'); }, put: async () => { throw new Error('no cache here'); } } };
  globalThis.fetch = async () => new Response(JSON.stringify({ vehicles: [] }));
  const env = {
    KV: { get: async (k) => (k.startsWith('token/') ? { token: 'h.e30.s', exp: Math.floor(Date.now() / 1000) + 86400 } : null), put: async (k) => { kvPuts.push(k); } },
  };
  const pending = [];
  try {
    const r = await liveBody(env, { waitUntil: (p) => pending.push(p) }, 'patra', '1011', { kv: false });
    await Promise.allSettled(pending);
    assert.equal(r.hit, false);
    assert.deepEqual(JSON.parse(r.body).vehicles, []);
    assert.deepEqual(kvPuts, []);
  } finally {
    globalThis.caches = realCaches;
    globalThis.fetch = realFetch;
  }
});
