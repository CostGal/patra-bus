// TEL-435: staging-api and api.projectcodehq.com are on the same zone, so they share caches.default.
// Each worker writes under its own namespace (var CACHE_NS), so staging never serves or fills production's cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { cacheKey } from '../worker/src/index.js';
import { CITIES } from '../web/js/cities.js';

const b64u = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = `h.${b64u({ exp: Math.floor(Date.now() / 1000) + 48 * 3600 })}.s`;

test('cacheKey: the same request gives a different key on staging and on production', () => {
  const prod = cacheKey({ CACHE_NS: 'prod' }, 'live/patra/1011').url;
  const staging = cacheKey({ CACHE_NS: 'staging' }, 'live/patra/1011').url;
  assert.notEqual(prod, staging);
  assert.equal(prod, 'https://patra-bus.cache/prod/live/patra/1011');
  assert.equal(staging, 'https://patra-bus.cache/staging/live/patra/1011');
});

test('cacheKey: without CACHE_NS the namespace is "prod"', () => {
  assert.equal(cacheKey({}, 'live/patra/1011').url, cacheKey({ CACHE_NS: 'prod' }, 'live/patra/1011').url);
  assert.equal(cacheKey(undefined, 'x').url, 'https://patra-bus.cache/prod/x');
});

test('wrangler.toml: production is "prod", staging is "staging"', () => {
  const toml = readFileSync(new URL('../worker/wrangler.toml', import.meta.url), 'utf8');
  const [top, staging] = toml.split('[env.staging]');
  assert.match(top, /^CACHE_NS = "prod"$/m);
  assert.match(staging, /^CACHE_NS = "staging"$/m);
});

test('live: a staging request misses an entry production wrote to the shared cache', async () => {
  const store = new Map();
  let upstream = 0;
  const realFetch = globalThis.fetch;
  const realCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      match: async (req) => store.get(req.url)?.clone(),
      put: async (req, res) => { store.set(req.url, res); },
    },
  };
  globalThis.fetch = async (url) => {
    if (Object.values(CITIES).some((c) => c.page === String(url))) return new Response(`<script>const token = '${jwt}';</script>`);
    upstream++;
    return new Response(JSON.stringify({ vehicles: [] }));
  };
  const kv = new Map();
  const envFor = (ns) => ({
    CACHE_NS: ns,
    ALLOWED_ORIGIN: '*',
    KV: {
      get: async (k, type) => (kv.has(k) ? (type === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
      put: async (k, v) => { kv.set(k, v); },
    },
    STATS: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response('{}') }) },
  });
  const get = async (ns) => {
    const pending = [];
    const res = await worker.fetch(new Request('https://w.test/api/patra/live/1011'), envFor(ns), { waitUntil: (p) => pending.push(p) });
    await Promise.allSettled(pending);
    return res;
  };
  try {
    assert.equal((await get('prod')).headers.get('X-Cache'), 'MISS');
    assert.equal((await get('prod')).headers.get('X-Cache'), 'HIT');
    const calls = upstream;
    assert.equal((await get('staging')).headers.get('X-Cache'), 'MISS', 'staging does not read production\'s entry');
    assert.equal(upstream, calls + 1);
    assert.ok([...store.keys()].some((k) => k.startsWith('https://patra-bus.cache/prod/')));
    assert.ok([...store.keys()].some((k) => k.startsWith('https://patra-bus.cache/staging/')));
  } finally {
    globalThis.fetch = realFetch;
    globalThis.caches = realCaches;
  }
});
