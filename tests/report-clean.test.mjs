// Reports past 12 months go to Notion's trash, once a day, from the worker's timer. No network: fetch and KV are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLEAN_KEY, CLEAN_MAX, cleanReports, isOldReport, notionPage, reportCutoff } from '../worker/src/report.js';
import worker from '../worker/src/index.js';

const NOW = Date.parse('2027-12-24T10:00:00Z');
const props = { Category: { select: null }, Received: { date: null } };
const page = (id, created_time, properties = props) => ({ id, created_time, properties });

function setup({ pages = [], queryStatus = 200, patchStatus = () => 200, kv = {}, secrets = { NOTION_TOKEN: 'secret_x', NOTION_DB_ID: 'DB1' } } = {}) {
  const store = new Map(Object.entries(kv));
  const calls = [];
  const env = {
    ...secrets,
    KV: {
      get: async (k, type) => { const v = store.get(k) ?? null; return v && type === 'json' ? JSON.parse(v) : v; },
      put: async (k, v) => { store.set(k, v); },
    },
  };
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: init.method, body });
    const status = init.method === 'POST' ? queryStatus : patchStatus(url);
    return new Response(JSON.stringify(init.method === 'POST' ? { results: pages } : {}), { status });
  };
  return { env, calls, store, fetchFn, trashed: () => calls.filter((c) => c.method === 'PATCH').map((c) => c.url.split('/').pop()) };
}

test('reportCutoff: 12 calendar months back', () => {
  assert.equal(new Date(reportCutoff(NOW)).toISOString(), '2026-12-24T10:00:00.000Z');
});

test('isOldReport: only a report, only past the cutoff', () => {
  const cutoff = reportCutoff(NOW);
  assert.equal(isOldReport(page('a', '2026-12-24T09:59:00.000Z'), cutoff), true);
  assert.equal(isOldReport(page('a', '2026-12-24T10:00:00.000Z'), cutoff), false, 'exactly 12 months: not yet');
  assert.equal(isOldReport(page('a', '2020-01-01T00:00:00.000Z', { Task: {} }), cutoff), false, 'a page of another database');
  for (const bad of [null, {}, page('a', undefined), page('a', 'x')]) assert.equal(isOldReport(bad, cutoff), false);
  const made = notionPage({ category: 'app', message: 'κάτι δεν δουλεύει', diag: {} }, { dbId: 'DB1', now: 0 });
  assert.equal(isOldReport({ ...made, created_time: '2020-01-01T00:00:00.000Z' }, cutoff), true, 'what the worker writes is a report');
});

test('cleanReports: asks Notion for the old ones and trashes only those', async () => {
  // Notion answers with too much on purpose: a young report and a page that is not a report must survive.
  const s = setup({ pages: [page('old1', '2026-10-11T20:45:00.000Z'), page('young', '2027-06-01T00:00:00.000Z'), page('task', '2026-01-01T00:00:00.000Z', { Task: {} }), page('old2', '2026-12-01T00:00:00.000Z')] });
  const out = await cleanReports(s.env, NOW, s.fetchFn);
  assert.deepEqual(out, { day: '2027-12-24', ok: true, deleted: 2, failed: 0 });
  assert.equal(s.calls[0].url, 'https://api.notion.com/v1/databases/DB1/query');
  assert.deepEqual(s.calls[0].body.filter, { timestamp: 'created_time', created_time: { before: '2026-12-24T10:00:00.000Z' } });
  assert.deepEqual(s.trashed(), ['old1', 'old2']);
  assert.deepEqual(s.calls[1].body, { in_trash: true });
});

test('cleanReports: once per day, and at most CLEAN_MAX pages', async () => {
  const s = setup({ pages: Array.from({ length: CLEAN_MAX + 5 }, (_, i) => page(`p${i}`, '2026-01-01T00:00:00.000Z')) });
  assert.equal((await cleanReports(s.env, NOW, s.fetchFn)).deleted, CLEAN_MAX);
  const before = s.calls.length;
  assert.equal(await cleanReports(s.env, NOW + 600_000, s.fetchFn), null);
  assert.equal(s.calls.length, before, 'no call to Notion for the rest of the day');
  assert.ok(await cleanReports(s.env, NOW + 86_400_000, s.fetchFn), 'the next day it runs again');
});

test('cleanReports: no secrets (staging) = nothing at all', async () => {
  const s = setup({ secrets: {} });
  assert.equal(await cleanReports(s.env, NOW, s.fetchFn), null);
  assert.equal(s.calls.length, 0);
});

test('cleanReports: a refusal is remembered, never thrown', async () => {
  const no = setup({ queryStatus: 403 });
  assert.deepEqual(await cleanReports(no.env, NOW, no.fetchFn), { day: '2027-12-24', ok: false, deleted: 0, failed: 0 });
  const half = setup({ pages: [page('a', '2026-01-01T00:00:00.000Z'), page('b', '2026-01-02T00:00:00.000Z')], patchStatus: (u) => (u.endsWith('/a') ? 403 : 200) });
  assert.deepEqual(await cleanReports(half.env, NOW, half.fetchFn), { day: '2027-12-24', ok: false, deleted: 1, failed: 1 });
});

test('/health shows the last run, numbers only', async () => {
  const last = { day: '2027-12-24', ok: true, deleted: 0, failed: 0 };
  for (const [kv, want] of [[{ [CLEAN_KEY]: JSON.stringify(last) }, last], [{}, null]]) {
    const { env } = setup({ kv });
    const res = await worker.fetch(new Request('https://w.example/health'), env, { waitUntil() {} });
    assert.deepEqual((await res.json()).reportClean, want);
  }
});
