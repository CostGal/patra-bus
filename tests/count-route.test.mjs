import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { rateLimited, rateBlocked, rateMemoryKeys, readBodyCapped } from '../worker/src/index.js';

const ALLOWED_ORIGIN = 'https://costgal.github.io,http://localhost:8080,https://patra-bus-dev.patra-bus.workers.dev,https://*-patra-bus-dev.patra-bus.workers.dev';
const PROD = 'https://costgal.github.io';

// Each test gets its own IP so the in-memory rate limiter (shared by the module) never carries over between tests.
let ipSeq = 0;

// A fake COUNTERS binding that remembers what reached the Durable Object.
function setup() {
  const sent = [];
  const env = {
    ALLOWED_ORIGIN,
    COUNTERS: {
      idFromName: (n) => n,
      get: () => ({ fetch: async (url, init) => { sent.push(JSON.parse(init.body)); return new Response('{"ok":true}'); } }),
    },
  };
  return { env, sent, ip: `10.0.0.${++ipSeq}` };
}

const post = (body, { origin = PROD, type = 'application/json', ip = '10.9.9.9' } = {}) =>
  new Request('https://w.example/api/count', {
    method: 'POST',
    headers: { 'Content-Type': type, 'CF-Connecting-IP': ip, ...(origin ? { Origin: origin } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const ctx = { waitUntil() {} };

test('count: every app metric adds 1 with the city, answer 204', async () => {
  const { env, sent, ip } = setup();
  const metrics = ['open', 'install', 'new_device', 'active_week', 'active_month', 'returned_week'];
  for (const metric of metrics) {
    const res = await worker.fetch(post({ metric, city: 'corfu' }, { ip }), env, ctx);
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), PROD);
  }
  assert.deepEqual(sent.map(({ metric, city }) => [metric, city]), metrics.map((m) => [m, 'corfu']));
});

test('count: only city and metric are kept, extra fields are ignored', async () => {
  const { env, sent, ip } = setup();
  await worker.fetch(post({ metric: 'open', city: 'patra', device: 'abc', lat: 38.2 }, { ip }), env, ctx);
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0]).sort(), ['city', 'day', 'metric']);
});

test('count: the app cannot report feedback, push, the worker\'s data-quality metrics or unknown ones (400)', async () => {
  const { env, sent, ip } = setup();
  for (const body of [
    { metric: 'feedback', city: 'patra' },
    { metric: 'push', city: 'patra' },
    { metric: 'upstream', city: 'patra' },
    { metric: 'upstream_fail', city: 'patra' },
    { metric: 'live_arr', city: 'patra' },
    { metric: 'sched_arr', city: 'patra' },
    { metric: 'visits', city: 'patra' },
    { metric: 'open', city: 'athens' },
    { metric: 'open' },
    {},
  ]) {
    assert.equal((await worker.fetch(post(body, { ip }), env, ctx)).status, 400, JSON.stringify(body));
  }
  assert.equal((await worker.fetch(post('not json', { ip }), env, ctx)).status, 400);
  assert.equal(sent.length, 0);
});

test('count: an app request cannot smuggle amounts (TEL-396): only +1 on its own metric reaches the counter', async () => {
  const { env, sent, ip } = setup();
  const res = await worker.fetch(post({ metric: 'open', city: 'patra', adds: { upstream: 500, open: 900 } }, { ip }), env, ctx);
  assert.equal(res.status, 204);
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0]).sort(), ['city', 'day', 'metric']);
  assert.equal(sent[0].metric, 'open');
});

test('count: foreign origin 403, wrong content type 415, GET 404, too large 413', async () => {
  const { env, sent, ip } = setup();
  assert.equal((await worker.fetch(post({ metric: 'open', city: 'patra' }, { origin: 'https://evil.example', ip }), env, ctx)).status, 403);
  assert.equal((await worker.fetch(post({ metric: 'open', city: 'patra' }, { type: 'text/plain', ip }), env, ctx)).status, 415);
  assert.equal((await worker.fetch(new Request('https://w.example/api/count'), env, ctx)).status, 404);
  const big = JSON.stringify({ metric: 'open', city: 'patra', pad: 'x'.repeat(300) });
  assert.equal((await worker.fetch(post(big, { ip }), env, ctx)).status, 413);
  assert.equal(sent.length, 0);
});

test('count: a too large Content-Length is 413 before the rate limit, nothing counted (TEL-402)', async () => {
  const { env, sent, ip } = setup();
  const declared = (big) => {
    const r = post({ metric: 'open', city: 'patra' }, { ip });
    const h = new Headers(r.headers);
    h.set('Content-Length', String(big));
    return new Request(r.url, { method: 'POST', headers: h, body: JSON.stringify({ metric: 'open', city: 'patra' }) });
  };
  const probe = declared(1_000_000);
  assert.equal(probe.headers.get('Content-Length'), '1000000'); // the runtime keeps the header, so the test means something
  for (let i = 0; i < 25; i++) assert.equal((await worker.fetch(declared(1_000_000), env, ctx)).status, 413);
  assert.equal(sent.length, 0);
  // the 413s used no rate-limit slots: a normal call from the same IP still counts
  assert.equal((await worker.fetch(post({ metric: 'open', city: 'patra' }, { ip }), env, ctx)).status, 204);
  assert.equal(sent.length, 1);
});

// TEL-415: a body sent in chunks, with no Content-Length, that never ends unless someone stops reading it.
const endless = () => {
  let pulled = 0, cancelled = false;
  const stream = new ReadableStream({
    pull(c) { pulled++; c.enqueue(new TextEncoder().encode('x'.repeat(100))); },
    cancel() { cancelled = true; },
  });
  return { stream, state: () => ({ pulled, cancelled }) };
};

test('readBodyCapped: stops reading past the limit and cancels the stream (TEL-415)', async () => {
  const { stream, state } = endless();
  const req = new Request('https://w.example/x', { method: 'POST', body: stream, duplex: 'half' });
  assert.equal(req.headers.get('Content-Length'), null);
  assert.equal(await readBodyCapped(req, 200), null);
  assert.ok(state().pulled <= 4, `read ${state().pulled} chunks`);
  assert.equal(state().cancelled, true);
  assert.equal(await readBodyCapped(new Request('https://w.example/x', { method: 'POST', body: 'αβγ' }), 200), 'αβγ');
  assert.equal(await readBodyCapped(new Request('https://w.example/x', { method: 'POST', body: 'x'.repeat(200) }), 200), 'x'.repeat(200));
  assert.equal(await readBodyCapped(new Request('https://w.example/x', { method: 'POST', body: 'x'.repeat(201) }), 200), null);
});

test('count: a chunked body with no Content-Length is cut at the limit, 413, nothing counted (TEL-415)', async () => {
  const { env, sent, ip } = setup();
  const { stream, state } = endless();
  const req = new Request('https://w.example/api/count', {
    method: 'POST', body: stream, duplex: 'half',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip, Origin: PROD },
  });
  assert.equal((await worker.fetch(req, env, ctx)).status, 413);
  assert.equal(state().cancelled, true);
  assert.equal(sent.length, 0);
});

// A fake Workers Rate Limiting binding (TEL-402): remembers the keys it saw, answers `success` or throws.
const fakeLimit = (answer) => {
  const keys = [];
  return { keys, limit: async ({ key }) => { keys.push(key); if (answer === 'throw') throw new Error('down'); return { success: answer }; } };
};

test('count: the edge rate limit (COUNT_LIMIT) is keyed by route + IP; over it is 429 and not counted', async () => {
  const { env, sent, ip } = setup();
  env.COUNT_LIMIT = fakeLimit(false);
  const res = await worker.fetch(post({ metric: 'open', city: 'patra' }, { ip }), env, ctx);
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('Retry-After'), '60');
  assert.deepEqual(env.COUNT_LIMIT.keys, [`count:${ip}`]);
  assert.equal(sent.length, 0);
});

test('count: under the edge limit, or with the binding failing, the call is counted', async () => {
  for (const answer of [true, 'throw']) {
    const { env, sent, ip } = setup();
    env.COUNT_LIMIT = fakeLimit(answer);
    assert.equal((await worker.fetch(post({ metric: 'open', city: 'patra' }, { ip }), env, ctx)).status, 204, String(answer));
    assert.equal(sent.length, 1);
  }
});

test('count: previews and localhost answer 204 but are not counted', async () => {
  const { env, sent, ip } = setup();
  for (const origin of ['https://claude-tel-1-x-patra-bus-dev.patra-bus.workers.dev', 'http://localhost:8080']) {
    assert.equal((await worker.fetch(post({ metric: 'open', city: 'patra' }, { origin, ip }), env, ctx)).status, 204, origin);
  }
  assert.equal(sent.length, 0);
});

test('count: no Origin (not a browser) is counted, like the other POST routes', async () => {
  const { env, sent, ip } = setup();
  assert.equal((await worker.fetch(post({ metric: 'open', city: 'patra' }, { origin: null, ip }), env, ctx)).status, 204);
  assert.equal(sent.length, 1);
});

test('count: more than 20 calls in 10 minutes from one IP get 429 and are not counted', async () => {
  const { env, sent, ip } = setup();
  for (let i = 0; i < 20; i++) await worker.fetch(post({ metric: 'open', city: 'patra' }, { ip }), env, ctx);
  assert.equal((await worker.fetch(post({ metric: 'open', city: 'patra' }, { ip }), env, ctx)).status, 429);
  assert.equal(sent.length, 20);
});

test('in-memory limiter: an IP with no request in the last 10 minutes is dropped at the next check (TEL-402, rule 4)', () => {
  const T = 1_900_000_000_000; // far after the other tests' Date.now(), so their entries are swept too
  const MIN = 60_000;
  rateLimited('count:198.51.100.1', T);
  rateLimited('count:198.51.100.2', T + 5 * MIN);
  assert.ok(rateMemoryKeys().includes('count:198.51.100.1'));
  rateLimited('count:198.51.100.3', T + 10 * MIN); // .1 is now 10 min old: gone; .2 is 5 min old: kept
  assert.deepEqual(rateMemoryKeys().sort(), ['count:198.51.100.2', 'count:198.51.100.3']);
  rateLimited('admin:198.51.100.4', T + 30 * MIN); // the sweep covers every bucket
  assert.deepEqual(rateMemoryKeys(), ['admin:198.51.100.4']);
  // limiting still works: 3 in the window, the 4th is refused, and an over-limit IP is kept while it is in the window
  for (let i = 0; i < 3; i++) assert.equal(rateLimited('report:198.51.100.5', T + 31 * MIN, 3), false);
  assert.equal(rateLimited('report:198.51.100.5', T + 32 * MIN, 3), true);
  assert.ok(rateMemoryKeys().includes('report:198.51.100.5'));
});

test('rateBlocked: checks without recording; an IP not in memory is not added (TEL-403, rule 4)', () => {
  const T = 1_950_000_000_000;
  for (let i = 0; i < 10; i++) assert.equal(rateBlocked('admin:198.51.100.9', T, 3), false);
  assert.ok(!rateMemoryKeys().includes('admin:198.51.100.9'));
  for (let i = 0; i < 3; i++) rateLimited('admin:198.51.100.9', T, 3);
  assert.equal(rateBlocked('admin:198.51.100.9', T + 1, 3), true);
  assert.equal(rateBlocked('admin:198.51.100.9', T + 10 * 60_000, 3), false, '10 minutes after the last wrong try');
});

test('stats: the right token never runs into the limit; 3 wrong tokens block even the right one (TEL-403)', async () => {
  const STATS_TOKEN = 'stats-test-token-0123456789';
  const env = {
    ALLOWED_ORIGIN,
    STATS_TOKEN,
    COUNTERS: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response('{"rows":[]}') }) },
  };
  const ip = '10.8.8.8';
  const req = (token) =>
    new Request('https://w.example/api/admin/counts', { headers: { Authorization: `Bearer ${token}`, 'CF-Connecting-IP': ip } });
  for (let i = 0; i < 6; i++) assert.equal((await worker.fetch(req(STATS_TOKEN), env, ctx)).status, 200);
  assert.ok(!rateMemoryKeys().includes(`admin:${ip}`), 'a right token leaves no IP in memory');
  for (let i = 0; i < 3; i++) assert.equal((await worker.fetch(req('wrong'), env, ctx)).status, 401);
  assert.equal((await worker.fetch(req(STATS_TOKEN), env, ctx)).status, 429);
  assert.equal((await worker.fetch(req('wrong'), env, ctx)).status, 429);
});
