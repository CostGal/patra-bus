// TEL-149: the worker's timer renews each city's citybus token before it expires; TEL-148: it never swaps a stored
// token for one that expires sooner. No network: fetch and KV are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { renewTokens } from '../worker/src/index.js';
import { CITIES } from '../web/js/cities.js';

const b64u = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwtWith = (exp) => `h.${b64u({ exp })}.s`;
const nowS = () => Math.floor(Date.now() / 1000);

function fakeKv(init = {}) {
  const kv = new Map(Object.entries(init).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    kv,
    KV: {
      get: async (k, type) => (kv.has(k) ? (type === 'json' ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
      put: async (k, v) => { kv.set(k, v); },
    },
  };
}

async function withPage(exp, fn) {
  const realFetch = globalThis.fetch;
  const pages = [];
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (Object.values(CITIES).some((c) => c.page === u)) {
      pages.push(u);
      return new Response(`<script>const token = '${jwtWith(exp)}';</script>`);
    }
    throw new Error(`unexpected fetch ${u}`); // the timer never calls the API itself
  };
  try {
    return await fn(pages);
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('renewTokens: a city with no token gets one; a fresh one is kept without a scrape', async () => {
  const cityIds = Object.keys(CITIES);
  const [first, ...rest] = cityIds;
  const fresh = nowS() + 40 * 3600;
  const { kv, KV } = fakeKv({ [`token/${first}`]: { token: jwtWith(fresh), exp: fresh } });
  const newExp = nowS() + 48 * 3600;
  await withPage(newExp, async (pages) => {
    const out = await renewTokens({ KV });
    assert.equal(out[first], 'kept');
    for (const id of rest) {
      assert.equal(out[id], 'renewed');
      assert.equal(JSON.parse(kv.get(`token/${id}`)).exp, newExp);
    }
    assert.equal(pages.length, rest.length, 'one page fetch per city that needed it');
  });
});

test('renewTokens: a token with under 6 hours left is renewed before it expires', async () => {
  const id = Object.keys(CITIES)[0];
  const soon = nowS() + 2 * 3600;
  const { kv, KV } = fakeKv(Object.fromEntries(Object.keys(CITIES).map((c) => [`token/${c}`, { token: jwtWith(soon), exp: soon }])));
  const newExp = nowS() + 48 * 3600;
  await withPage(newExp, async () => {
    const out = await renewTokens({ KV });
    assert.equal(out[id], 'renewed');
    assert.equal(JSON.parse(kv.get(`token/${id}`)).exp, newExp);
  });
});

test('TEL-148: a scraped token that expires sooner than the stored one does not replace it', async () => {
  const id = Object.keys(CITIES)[0];
  const stored = nowS() + 3 * 3600;
  const { kv, KV } = fakeKv(Object.fromEntries(Object.keys(CITIES).map((c) => [`token/${c}`, { token: jwtWith(stored), exp: stored }])));
  await withPage(nowS() + 3600, async () => {
    await renewTokens({ KV });
    assert.equal(JSON.parse(kv.get(`token/${id}`)).exp, stored, 'the longer token stays');
  });
});

test('renewTokens: a broken page marks that city failed and does not throw', async () => {
  const { KV } = fakeKv();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('no token here');
  try {
    const out = await renewTokens({ KV });
    for (const id of Object.keys(CITIES)) assert.equal(out[id], 'failed');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('scheduled handler hands the renewal to waitUntil', async () => {
  const { KV } = fakeKv();
  const pending = [];
  await withPage(nowS() + 48 * 3600, async () => {
    await worker.scheduled({}, { KV }, { waitUntil: (p) => pending.push(p) });
    assert.equal(pending.length, 2, 'the tokens and the old reports (report-clean.test.mjs)');
    await Promise.all(pending);
  });
});

test('wrangler.toml: one cron trigger at the top level, inherited by staging', () => {
  const toml = readFileSync(new URL('../worker/wrangler.toml', import.meta.url), 'utf8');
  const [top, staging] = toml.split('[env.staging]');
  assert.match(top, /^\[triggers\]\ncrons = \["\*\/10 \* \* \* \*"\]$/m);
  assert.doesNotMatch(staging, /triggers/, 'a staging [triggers] would replace the top-level one');
});
