import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute } from '../worker/src/routes.js';
import { statsName, recordStats, readStats } from '../worker/src/stats.js';
import worker, { liveBody } from '../worker/src/index.js';
import { CITIES, apiBase } from '../web/js/cities.js';

// --- parseRoute ---
test('parseRoute: city-prefixed routes', () => {
  assert.deepEqual(parseRoute('/api/corfu/live/801'), { city: 'corfu', kind: 'live', args: ['801'] });
  assert.deepEqual(parseRoute('/api/patra/live/1011'), { city: 'patra', kind: 'live', args: ['1011'] });
  assert.deepEqual(parseRoute('/api/corfu/stops'), { city: 'corfu', kind: 'stops', args: [] });
  assert.deepEqual(parseRoute('/api/patra/lines'), { city: 'patra', kind: 'lines', args: [] });
  assert.deepEqual(parseRoute('/api/corfu/stats/2015/801'), { city: 'corfu', kind: 'stats', args: ['2015', '801'] });
});

test('parseRoute: un-prefixed aliases are Patras', () => {
  assert.deepEqual(parseRoute('/api/live/1011'), { city: 'patra', kind: 'live', args: ['1011'] });
  assert.deepEqual(parseRoute('/api/stops'), { city: 'patra', kind: 'stops', args: [] });
  assert.deepEqual(parseRoute('/api/lines'), { city: 'patra', kind: 'lines', args: [] });
  assert.deepEqual(parseRoute('/api/stats/2015/1011'), { city: 'patra', kind: 'stats', args: ['2015', '1011'] });
});

test('parseRoute: unknown city or shape is null (404)', () => {
  for (const p of [
    '/api/nope/lines',
    '/api/nope/live/1',
    '/api/CORFU/lines',
    '/api/constructor/lines',
    '/api/__proto__/stops',
    '/api/toString/stops',
    '/api/corfu',
    '/api/corfu/',
    '/api/corfu/nope',
    '/api/corfu/corfu/lines',
    '/api/corfu/live',
    '/api/corfu/live/',
    '/api/corfu/live/abc',
    '/api/corfu/live/1234567',
    '/api/corfu/live/1/2',
    '/api/corfu/stops/extra',
    '/api/corfu/stats/1',
    '/api/corfu/stats//1',
    '/api/live',
    '/api/stats/1',
    '/api',
    '/api/',
    '/health',
    '/corfu/lines',
    '',
  ]) {
    assert.equal(parseRoute(p), null, p);
  }
});

test('parseRoute: stats args are passed through for the caller to validate (400, not 404)', () => {
  assert.deepEqual(parseRoute('/api/stats/abc/1'), { city: 'patra', kind: 'stats', args: ['abc', '1'] });
});

// --- stats keys ---
test('statsName: Patras keeps the old name, other cities are prefixed', () => {
  assert.equal(statsName('patra', '2015', '1011'), '2015/1011');
  assert.equal(statsName('corfu', '2015', '1011'), 'corfu/2015/1011');
});

function fakeStats() {
  const names = [];
  const posts = [];
  return {
    names,
    posts,
    STATS: {
      idFromName: (n) => { names.push(n); return n; },
      get: (id) => ({
        fetch: async (url, init = {}) => {
          if (init.method === 'POST') { posts.push([id, JSON.parse(init.body)]); return new Response('{}'); }
          return new Response(JSON.stringify({ samples: 0, id }));
        },
      }),
    },
  };
}

test('recordStats / readStats pick the DO name per city', async () => {
  const result = { fetchedAt: 1, vehicles: [{ routeCode: '2015', vehicleCode: 'v1', live: false, etaSec: 300 }] };
  const patra = fakeStats();
  await recordStats(patra, 'patra', '1011', result);
  assert.deepEqual(patra.names, ['2015/1011']);
  assert.equal(patra.posts.length, 1);
  const corfu = fakeStats();
  await recordStats(corfu, 'corfu', '801', result);
  assert.deepEqual(corfu.names, ['corfu/2015/801']);
  assert.equal(JSON.parse(await readStats(corfu, 'corfu', '2015', '801')).id, 'corfu/2015/801');
  assert.equal(JSON.parse(await readStats(patra, 'patra', '2015', '1011')).id, '2015/1011');
});

// --- the worker end to end (fake KV, Cache API and upstream) ---
const b64u = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (exp) => `h.${b64u({ exp })}.s`;
const EXP = Math.floor(Date.now() / 1000) + 48 * 3600;

async function withWorld(fn, { upstream } = {}) {
  const kv = new Map();
  const cacheStore = new Map();
  const fetched = [];
  const realFetch = globalThis.fetch;
  const realCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      match: async (req) => cacheStore.get(req.url)?.clone(),
      put: async (req, res) => { cacheStore.set(req.url, res); },
    },
  };
  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    fetched.push({ url, auth: init.headers?.Authorization });
    const page = Object.values(CITIES).find((c) => c.page === url);
    if (page) return new Response(`<script>const token = '${jwt(EXP + page.agency)}';</script>`);
    if (upstream) return upstream(url);
    return new Response(JSON.stringify({ vehicles: [] }));
  };
  const env = {
    KV: {
      get: async (k, type) => (kv.has(k) ? (type === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
      put: async (k, v) => { kv.set(k, v); },
    },
    STATS: fakeStats().STATS,
    ALLOWED_ORIGIN: '*',
  };
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const get = async (path) => {
    const res = await worker.fetch(new Request(`https://w.test${path}`), env, ctx);
    await Promise.allSettled(pending);
    return res;
  };
  try {
    return await fn({ get, env, ctx, kv, fetched, cacheStore });
  } finally {
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
}

test('worker: unknown city and unknown paths are 404 not_found', () => withWorld(async ({ get, fetched }) => {
  for (const p of ['/api/nope/lines', '/api/nope/live/1', '/api/corfu/nope', '/api/live/abc', '/nothing']) {
    const res = await get(p);
    assert.equal(res.status, 404, p);
    assert.deepEqual(await res.json(), { error: 'not_found' });
  }
  assert.equal(fetched.length, 0, 'no upstream call for a rejected request');
}));

test('worker: live per city uses that city\'s page, token, agency and cache key', () => withWorld(async ({ get, kv, fetched, cacheStore }) => {
  const c = await get('/api/corfu/live/801');
  assert.equal(c.status, 200);
  assert.equal((await c.json()).vehicles.length, 0);
  assert.equal(c.headers.get('X-Cache'), 'MISS');
  assert.ok(fetched.some((f) => f.url === CITIES.corfu.page));
  const upstreamCall = fetched.find((f) => f.url === `${apiBase(CITIES.corfu)}/stops/live/801`);
  assert.ok(upstreamCall, 'corfu agency path');
  assert.equal(upstreamCall.auth, `Bearer ${jwt(EXP + CITIES.corfu.agency)}`);
  assert.ok(kv.has('token/corfu') && !kv.has('token/patra'));
  assert.ok(cacheStore.has('https://patra-bus.cache/prod/live/corfu/801'));

  // same stop code in Patras is a different cache entry and a different upstream
  const p = await get('/api/patra/live/801');
  assert.equal(p.headers.get('X-Cache'), 'MISS');
  assert.ok(fetched.some((f) => f.url === `${apiBase(CITIES.patra)}/stops/live/801`));
  assert.ok(kv.has('token/patra'));
  assert.ok(cacheStore.has('https://patra-bus.cache/prod/live/patra/801'));

  // alias hits the Patras entry; second corfu call is a cache hit (15 s floor)
  assert.equal((await get('/api/live/801')).headers.get('X-Cache'), 'HIT');
  assert.equal((await get('/api/corfu/live/801')).headers.get('X-Cache'), 'HIT');
  assert.equal(fetched.filter((f) => f.url.endsWith('/stops/live/801')).length, 2);
}));

test('worker: live 404 upstream is noService', () => withWorld(
  async ({ get }) => {
    const res = await get('/api/corfu/live/801');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.noService, true);
    assert.deepEqual(body.vehicles, []);
  },
  { upstream: () => new Response('', { status: 404 }) },
));

test('worker: stops and lines per city, with Patras aliases', () => withWorld(
  async ({ get, fetched, cacheStore }) => {
    assert.deepEqual(await (await get('/api/corfu/stops')).json(), [{ ok: 1 }]);
    await get('/api/corfu/lines');
    await get('/api/patra/lines');
    await get('/api/lines');
    await get('/api/stops');
    const urls = fetched.map((f) => f.url).filter((u) => u.includes('/api/v1/'));
    assert.deepEqual(urls, [
      `${apiBase(CITIES.corfu)}/stops`,
      `${apiBase(CITIES.corfu)}/lines`,
      `${apiBase(CITIES.patra)}/lines`, // alias /api/lines is a cache hit on patra/lines
      `${apiBase(CITIES.patra)}/stops`,
    ]);
    for (const k of ['corfu/stops', 'corfu/lines', 'patra/lines', 'patra/stops']) {
      assert.ok(cacheStore.has(`https://patra-bus.cache/prod/${k}`), k);
    }
  },
  { upstream: () => new Response(JSON.stringify([{ ok: 1 }])) },
));

test('worker: stats route validates codes and uses a per-city cache key', () => withWorld(async ({ get, cacheStore }) => {
  assert.equal((await get('/api/corfu/stats/abc/1')).status, 400);
  assert.equal((await get('/api/stats/1/x')).status, 400);
  const res = await get('/api/corfu/stats/2015/801');
  assert.equal(res.status, 200);
  assert.equal((await res.json()).id, 'corfu/2015/801');
  assert.ok(cacheStore.has('https://patra-bus.cache/prod/stats/corfu/2015/801'));
  const alias = await get('/api/stats/2015/1011');
  assert.equal((await alias.json()).id, '2015/1011');
  assert.ok(cacheStore.has('https://patra-bus.cache/prod/stats/patra/2015/1011'));
}));

test('worker: a failed stats Durable Object is a 503, never cached as a 200 (TEL-404)', () => withWorld(async ({ env, ctx, cacheStore }) => {
  let ok = false;
  const senv = { ...env, STATS: { idFromName: (n) => n, get: (id) => ({ fetch: async () => (ok ? new Response(JSON.stringify({ samples: 0, id })) : new Response('boom', { status: 500 })) }) } };
  const call = () => worker.fetch(new Request('https://w.test/api/corfu/stats/2015/801'), senv, ctx);
  const bad = await call();
  assert.equal(bad.status, 503);
  assert.deepEqual(await bad.json(), { error: 'stats_unavailable', status: 503 });
  assert.equal(bad.headers.get('Cache-Control'), 'no-store');
  assert.ok(!cacheStore.has('https://patra-bus.cache/prod/stats/corfu/2015/801'));
  const thrown = await worker.fetch(new Request('https://w.test/api/corfu/stats/2015/801'),
    { ...senv, STATS: { idFromName: (n) => n, get: () => ({ fetch: async () => { throw new Error('DO reset'); } }) } }, ctx);
  assert.equal(thrown.status, 503);
  ok = true;
  const good = await call();
  assert.equal(good.status, 200);
  assert.equal((await good.json()).id, 'corfu/2015/801');
}));

test('worker: our own bug is a 500 internal, citybus trouble stays 502 upstream (TEL-404)', () => withWorld(async ({ env, ctx }) => {
  const benv = { ...env, KV: { get: async () => { throw new TypeError('kv broke'); }, put: async () => {} } };
  const r = await worker.fetch(new Request('https://w.test/health'), benv, ctx);
  assert.equal(r.status, 500);
  assert.deepEqual(await r.json(), { error: 'internal', status: 500 });
  assert.equal(r.headers.get('Cache-Control'), 'no-store');
}, { upstream: () => new Response('', { status: 503 }) }).then(() => withWorld(async ({ get }) => {
  const r = await get('/api/corfu/live/801');
  assert.equal(r.status, 502);
  assert.equal((await r.json()).error, 'upstream');
}, { upstream: () => new Response('', { status: 503 }) })));

test('worker: no ALLOWED_ORIGIN or Origin: null -> no Access-Control-Allow-Origin, also on OPTIONS (TEL-404)', () => withWorld(async ({ env, ctx }) => {
  const call = (e, method, origin) => worker.fetch(new Request('https://w.test/api/corfu/live/801', { method, headers: origin ? { Origin: origin } : {} }), e, ctx);
  const none = { ...env };
  delete none.ALLOWED_ORIGIN;
  const prod = { ...env, ALLOWED_ORIGIN: 'https://costgal.github.io,http://localhost:8080' };
  for (const method of ['GET', 'OPTIONS']) {
    for (const origin of ['null', 'https://costgal.github.io', 'https://evil.test', undefined]) {
      assert.equal((await call(none, method, origin)).headers.get('Access-Control-Allow-Origin'), null, `${method} ${origin} without ALLOWED_ORIGIN`);
    }
    assert.equal((await call(prod, method, 'null')).headers.get('Access-Control-Allow-Origin'), null, `${method} Origin: null`);
    assert.equal((await call(prod, method, 'https://evil.test')).headers.get('Access-Control-Allow-Origin'), null, `${method} other site`);
    assert.equal((await call(prod, method, 'https://costgal.github.io')).headers.get('Access-Control-Allow-Origin'), 'https://costgal.github.io', `${method} app`);
    assert.equal((await call(prod, method, 'https://costgal.github.io')).headers.get('Vary'), 'Origin');
  }
}));

test('worker: /health lists every city, tokenExp stays the Patras one', () => withWorld(async ({ get }) => {
  let h = await (await get('/health')).json();
  assert.equal(h.ok, true);
  assert.equal(typeof h.now, 'number');
  assert.equal(h.tokenExp, null);
  assert.deepEqual(Object.keys(h.cities).sort(), Object.keys(CITIES).sort());
  assert.deepEqual(h.cities.corfu, { tokenExp: null });

  await get('/api/corfu/live/801');
  await get('/api/patra/live/1011');
  h = await (await get('/health')).json();
  assert.equal(h.cities.corfu.tokenExp, EXP + CITIES.corfu.agency);
  assert.equal(h.cities.patra.tokenExp, EXP + CITIES.patra.agency);
  assert.equal(h.tokenExp, h.cities.patra.tokenExp);
}));

test('liveBody: takes the city id and rejects ids outside the table', () => withWorld(async ({ env, ctx, fetched }) => {
  const r = await liveBody(env, ctx, 'corfu', '801');
  assert.equal(JSON.parse(r.body).vehicles.length, 0);
  await assert.rejects(() => liveBody(env, ctx, 'nope', '801'), { status: 404 });
  await assert.rejects(() => liveBody(env, ctx, 'constructor', '801'), { status: 404 });
  assert.ok(!fetched.some((f) => f.url.includes('nope')));
}));

test('worker: push is gone; every /api/push/* is 404 with CORS and the preflight still allows DELETE', () => withWorld(async ({ env, ctx }) => {
  // Old installs read any answer under 500 as "done" and drop the id; without CORS they would retry forever (TEL-298 §3.2).
  const call = (method, path, body) => worker.fetch(new Request(`https://w.test${path}`, {
    method, body: body && JSON.stringify(body), headers: { Origin: 'http://localhost:8080', 'CF-Connecting-IP': '10.9.1.1' },
  }), env, ctx);
  const id = 'a'.repeat(32);
  for (const [method, path, body] of [
    ['GET', '/api/push/key'],
    ['POST', '/api/push/reminders', {}],
    ['POST', '/api/push/routines', {}],
    ['DELETE', `/api/push/reminders/${id}`],
    ['DELETE', `/api/push/routines/${id}`],
  ]) {
    const r = await call(method, path, body);
    assert.equal(r.status, 404, `${method} ${path}`);
    assert.deepEqual(await r.json(), { error: 'not_found' });
    assert.ok(r.headers.get('Access-Control-Allow-Origin'), `${method} ${path} has CORS`);
  }
  const pre = await call('OPTIONS', `/api/push/routines/${id}`);
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('Access-Control-Allow-Methods'), /DELETE/);
}));
