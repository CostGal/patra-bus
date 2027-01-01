import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adminRoute, summarizeCounts, tokenMatches, STATS_HTML } from '../worker/src/admin.js';
import { makeDemo, LABELS } from '../worker/src/stats-page.js';

const TOKEN = 'test-token-0123456789abcdef';
const NOW = Date.UTC(2026, 9, 25, 12, 0); // 2026-10-25 in Athens

const ROWS = [
  { day: '2026-10-25', metric: 'feedback', city: 'patra', n: 2 },
  { day: '2026-10-22', metric: 'feedback', city: 'patra', n: 1 },
  { day: '2026-10-01', metric: 'feedback', city: 'patra', n: 5 },
  { day: '2026-09-01', metric: 'feedback', city: 'patra', n: 7 },
  { day: '2026-10-25', metric: 'feedback', city: '', n: 1 },
];

// A fake COUNTERS binding whose Durable Object answers GET with ROWS.
const env = (extra = {}) => ({
  STATS_TOKEN: TOKEN,
  COUNTERS: { idFromName: (n) => n, get: () => ({ fetch: async () => new Response(JSON.stringify({ rows: ROWS })) }) },
  ...extra,
});
const get = (path, token) =>
  new Request(`https://w.example${path}`, token === undefined ? {} : { headers: { Authorization: `Bearer ${token}` } });

test('tokenMatches: exact token only', async () => {
  assert.equal(await tokenMatches(TOKEN, TOKEN), true);
  assert.equal(await tokenMatches(`${TOKEN}x`, TOKEN), false);
  assert.equal(await tokenMatches('', TOKEN), false);
  assert.equal(await tokenMatches(TOKEN, ''), false, 'an empty secret never matches');
  assert.equal(await tokenMatches(undefined, TOKEN), false);
});

test('adminRoute: other paths are not handled', async () => {
  assert.equal(await adminRoute(get('/health'), env()), null);
  assert.equal(await adminRoute(get('/api/report'), env()), null);
});

test('adminRoute: /stats is a page with no data and no secret, never cached', async () => {
  const res = await adminRoute(get('/stats'), env());
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /text\/html/);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  const html = await res.text();
  assert.ok(!html.includes(TOKEN));
  assert.ok(!/\?token=|location\.search|URLSearchParams/.test(STATS_HTML), 'the token never travels in a URL');
});

test('adminRoute: counts need the right token (401)', async () => {
  assert.equal((await adminRoute(get('/api/admin/counts'), env())).status, 401);
  assert.equal((await adminRoute(get('/api/admin/counts', 'wrong'), env())).status, 401);
});

test('adminRoute: a blocked caller gets 429 before the token is compared, even with the right token (TEL-403)', async () => {
  let failed = 0;
  const res = await adminRoute(get('/api/admin/counts', TOKEN), env(), { blocked: () => true, failed: () => { failed++; }, now: NOW });
  assert.equal(res.status, 429, 'the right token would give 200 if it had been compared');
  assert.equal(res.headers.get('Retry-After'), '600');
  assert.equal(failed, 0, 'a 429 records nothing');
});

test('adminRoute: only a wrong token is recorded (TEL-403)', async () => {
  let failed = 0;
  const opts = { blocked: () => false, failed: () => { failed++; }, now: NOW };
  for (let i = 0; i < 5; i++) assert.equal((await adminRoute(get('/api/admin/counts', TOKEN), env(), opts)).status, 200);
  assert.equal(failed, 0);
  assert.equal((await adminRoute(get('/api/admin/counts', 'wrong'), env(), opts)).status, 401);
  assert.equal(failed, 1);
});

test('adminRoute: 503 without the secret or the binding', async () => {
  assert.equal((await adminRoute(get('/api/admin/counts', TOKEN), env({ STATS_TOKEN: undefined }))).status, 503);
  assert.equal((await adminRoute(get('/api/admin/counts', TOKEN), env({ COUNTERS: undefined }))).status, 503);
});

test('adminRoute: right token gives the summary, not cacheable, no CORS', async () => {
  const res = await adminRoute(get('/api/admin/counts', TOKEN), env(), { now: NOW });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), null);
  const d = await res.json();
  assert.equal(d.today, '2026-10-25');
  assert.equal(d.totals.length, 2);
});

test('adminRoute: only GET', async () => {
  const res = await adminRoute(new Request('https://w.example/api/admin/counts', { method: 'POST' }), env());
  assert.equal(res.status, 404);
});

test('summarizeCounts: today, 7 days, 30 days and all time per metric and city', () => {
  const s = summarizeCounts(ROWS, NOW);
  assert.deepEqual(s.totals.map(({ metric, city, today, d7, d30, all }) => ({ metric, city, today, d7, d30, all })), [
    { metric: 'feedback', city: '', today: 1, d7: 1, d30: 1, all: 1 },
    // 10-22 is inside 7 days (from 10-19); 10-01 inside 30 days (from 09-26); 09-01 only in "all".
    { metric: 'feedback', city: 'patra', today: 2, d7: 3, d30: 8, all: 15 },
  ]);
});

test('summarizeCounts: day list keeps only the last 30 days, newest first', () => {
  const s = summarizeCounts(ROWS, NOW);
  assert.deepEqual(s.days.map((r) => r.day), ['2026-10-25', '2026-10-25', '2026-10-22', '2026-10-01']);
});

test('summarizeCounts: days60 is the last 60 Athens days, oldest first, ending today', () => {
  const s = summarizeCounts(ROWS, NOW);
  assert.equal(s.days60.length, 60);
  assert.equal(s.days60[0], '2026-08-27');
  assert.equal(s.days60[30], '2026-09-26');
  assert.equal(s.days60[59], '2026-10-25');
});

test('summarizeCounts: prev7 / prev30 are the periods before the last 7 / 30 days; series has a 0 for every missing day', () => {
  const rows = [
    { day: '2026-10-25', metric: 'open', city: 'patra', n: 4 }, // today: d7
    { day: '2026-10-19', metric: 'open', city: 'patra', n: 3 }, // first day of d7
    { day: '2026-10-18', metric: 'open', city: 'patra', n: 2 }, // last day of prev7
    { day: '2026-10-12', metric: 'open', city: 'patra', n: 1 }, // first day of prev7
    { day: '2026-10-11', metric: 'open', city: 'patra', n: 9 }, // before prev7, still in 30 days
    { day: '2026-09-25', metric: 'open', city: 'patra', n: 20 }, // last day of prev30
    { day: '2026-08-27', metric: 'open', city: 'patra', n: 30 }, // first day of prev30
    { day: '2026-08-26', metric: 'open', city: 'patra', n: 99 }, // older than 60 days: only in "all"
    { day: '2026-10-20', metric: 'open', city: 'corfu', n: 5 },
  ];
  const s = summarizeCounts(rows, NOW);
  const patra = s.totals.find((t) => t.metric === 'open' && t.city === 'patra');
  assert.equal(patra.d7, 7);
  assert.equal(patra.prev7, 3);
  assert.equal(patra.d30, 19);
  assert.equal(patra.prev30, 50);
  assert.equal(patra.all, 168);
  assert.equal(patra.series.length, 60);
  assert.equal(patra.series[59], 4);
  assert.equal(patra.series[0], 30);
  assert.equal(patra.series[s.days60.indexOf('2026-10-11')], 9);
  assert.equal(patra.series.reduce((a, n) => a + n, 0), 69, 'every other day is 0');
  const corfu = s.totals.find((t) => t.metric === 'open' && t.city === 'corfu');
  assert.deepEqual([corfu.d7, corfu.prev7, corfu.prev30], [5, 0, 0]);
});

test('summarizeCounts: a city-less row (feedback) gets its own prev7 and series', () => {
  const s = summarizeCounts(ROWS, NOW);
  const none = s.totals.find((t) => t.city === '');
  assert.equal(none.prev7, 0);
  assert.equal(none.series[59], 1);
  const patra = s.totals.find((t) => t.city === 'patra');
  assert.equal(patra.prev7, 0, '10-22 is in d7, 10-01 is before prev7 (from 10-12)');
  assert.equal(patra.series[s.days60.indexOf('2026-10-01')], 5);
  assert.equal(patra.series[s.days60.indexOf('2026-09-01')], 7);
  assert.equal(patra.prev30, 7);
});

test('summarizeCounts: the day after the clock goes forward neither skips nor repeats a day', () => {
  // Athens moves to summer time on Sunday 2026-03-29, a 23-hour day. 2026-03-30 00:30 in Athens is 03-29 21:30 UTC.
  const s = summarizeCounts([{ day: '2026-03-24', metric: 'open', city: 'patra', n: 1 }], Date.UTC(2026, 2, 29, 21, 30));
  assert.equal(s.today, '2026-03-30');
  assert.equal(new Set(s.days60).size, 60);
  assert.equal(s.days60[58], '2026-03-29');
  assert.equal(s.days60[53], '2026-03-24');
  assert.equal(s.totals[0].d7, 1, '03-24 is the first day of the last 7');
});

const SCRIPT = STATS_HTML.match(/<script>([\s\S]*)<\/script>/)[1];

test('STATS_HTML: the inline script parses, has one tab list to extend, shows push (TEL-488 PR C)', () => {
  assert.doesNotThrow(() => new Function(SCRIPT));
  assert.match(SCRIPT, /const TABS = \[/);
  assert.match(SCRIPT, /"hidden":\[\]/);
  assert.match(SCRIPT, /"order":\[[^\]]*"push"/);
  assert.equal(SCRIPT.indexOf('</script'), -1);
});

test('STATS_HTML: English only (Kostas, 2026-11-27), no Greek letters', () => {
  assert.doesNotMatch(STATS_HTML, /[Ͱ-Ͽἀ-῿]/);
  assert.match(STATS_HTML, /<html lang="en">/);
});

test('STATS_HTML: a Show / Hide button for the token, the field hidden by default', () => {
  assert.match(STATS_HTML, /<input id="t" type="password"/);
  assert.match(STATS_HTML, /<button type="button" id="show"[^>]*aria-controls="t"[^>]*aria-pressed="false">Show<\/button>/);
  assert.match(SCRIPT, /return;\s*\}\s*tokenShown\(false\);\s*delete d\.demo;/, 'hidden again after a good login (TEL-430: after the error checks)');
});

test('STATS_HTML: a favicon as an inline data: SVG, nothing loaded from elsewhere', () => {
  assert.match(STATS_HTML, /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,[^"]+">/);
  assert.doesNotMatch(STATS_HTML, /(src|href)="(https?:)?\/\//);
});

test('STATS_HTML: the API is called only from the token form; the demo is made in the page', () => {
  assert.equal(SCRIPT.split('fetch(').length - 1, 1);
  assert.match(SCRIPT, /\$\('f'\)\.addEventListener\('submit'[\s\S]*fetch\('\/api\/admin\/counts'/);
  assert.match(SCRIPT, /location\.hash === '#demo'\) setData\(makeDemo\(/);
  assert.match(SCRIPT, /formatToParts/, "today's date does not depend on how a browser writes en-CA dates");
  assert.doesNotMatch(SCRIPT, /'en-CA'/);
  assert.match(SCRIPT, /The demo could not open: /, 'a failing demo says so instead of staying blank');
  assert.match(SCRIPT, /delete d\.demo;/, 'a real answer can never be taken for the demo');
});

test('makeDemo: the same shape as the real summary, marked demo, push only from day 50 (TEL-488)', () => {
  const demo = makeDemo('2026-10-25', LABELS);
  const real = summarizeCounts(ROWS, NOW);
  assert.equal(demo.demo, true);
  assert.deepEqual(Object.keys(demo).filter((k) => k !== 'demo').sort(), Object.keys(real).sort());
  assert.deepEqual(demo.days60, real.days60);
  for (const t of demo.totals) {
    assert.deepEqual(Object.keys(t).sort(), Object.keys(real.totals[0]).sort());
    assert.equal(t.series.length, 60);
    assert.equal(t.d7, t.series.slice(53).reduce((a, b) => a + b, 0));
  }
  const push = demo.totals.filter((t) => t.metric === 'push');
  assert.equal(push.length, 2);
  for (const t of push) assert.ok(t.series.slice(0, 50).every((n) => n === 0));
  assert.deepEqual(makeDemo('2026-10-25', LABELS), demo, 'same numbers every time');
});

test('CSP: only the /stats page gets img-src data:; the API answers keep their headers', async () => {
  const csp = (await adminRoute(get('/stats'), env())).headers.get('Content-Security-Policy');
  assert.equal(csp, "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
  const expected = {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-robots-tag': 'noindex',
  };
  const answers = [
    [await adminRoute(get('/api/admin/counts', TOKEN), env(), { now: NOW }), {}],
    [await adminRoute(get('/api/admin/counts', 'wrong'), env()), { 'www-authenticate': 'Bearer' }],
    [await adminRoute(get('/api/admin/counts', 'wrong'), env(), { blocked: () => true }), { 'retry-after': '600' }],
    [await adminRoute(get('/api/admin/counts', TOKEN), env({ STATS_TOKEN: undefined })), {}],
    [await adminRoute(new Request('https://w.example/stats', { method: 'POST' }), env()), {}],
  ];
  for (const [res, extra] of answers) assert.deepEqual(Object.fromEntries(res.headers), { ...expected, ...extra });
});

test('CSP: no other worker file sets img-src', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const dir = new URL('../worker/src/', import.meta.url);
  for (const f of await readdir(dir)) {
    if (f === 'admin.js') continue;
    assert.doesNotMatch(await readFile(new URL(f, dir), 'utf8'), /img-src/, f);
  }
});

// Runs the page's script in Node with a tiny stand-in for the DOM and returns what it drew. With `answer`, it logs in
// (the token form's submit) and gets `answer` from /api/admin/counts; without, it opens /stats#demo.
async function runPage(html, answer) {
  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) {
      const on = {};
      els.set(id, { id, on, hidden: false, textContent: '', innerHTML: '', type: 'password', value: '', clientWidth: 900, dataset: {},
        classList: { toggle() {} }, addEventListener(type, fn) { on[type] = fn; }, setAttribute() {}, focus() {} });
    }
    return els.get(id);
  };
  const sandbox = {
    document: { getElementById: el, body: el('body'), querySelector: () => null, activeElement: null },
    location: { hash: answer ? '' : '#demo', pathname: '/stats' },
    history: { replaceState() {} },
    addEventListener() {},
    fetch: async () => new Response(JSON.stringify(answer)),
    setTimeout, clearTimeout, Intl, Date, Math, Number, String, Object, Array, Set, Map, JSON,
  };
  new Function(...Object.keys(sandbox), script)(...Object.values(sandbox));
  if (answer) await el('f').on.submit({ preventDefault() {} });
  return { out: el('out').innerHTML, err: el('err').textContent, chart: el('chartbox').innerHTML };
}

test('STATS_HTML: «No city» shows only when it has a number on screen (card, chart legend, day details)', async () => {
  const today = '2026-10-25';
  const rows = [
    { day: today, metric: 'open', city: 'patra', n: 5 },
    { day: today, metric: 'feedback', city: 'patra', n: 1 },
    { day: '2026-09-10', metric: 'feedback', city: '', n: 3 }, // long ago: outside 7 and 30 days, still in «All»
  ];
  const old = await runPage(STATS_HTML, summarizeCounts(rows, NOW));
  assert.equal(old.err, '');
  assert.match(old.out, /class="kpi"/);
  const [top, raw] = old.out.split('<details');
  assert.doesNotMatch(top, /No city/, 'no card line, no legend entry, no day column for a 0');
  assert.match(raw, /No city/, 'the raw tables still list every row');

  const now = await runPage(STATS_HTML, summarizeCounts([...rows, { day: today, metric: 'feedback', city: '', n: 2 }], NOW));
  assert.match(now.out, /No city <b>2<\/b>/, 'the Feedback card has a «No city» line');
  assert.match(now.out, /<th class="n">No city<\/th>/, "today's details have a «No city» column");
});

test('STATS_HTML: /stats#demo draws the demo (source as written)', async () => {
  const r = await runPage(STATS_HTML);
  assert.equal(r.err, '');
  assert.match(r.out, /DEMO · made-up numbers/);
  assert.match(r.out, /class="kpi"/);
  assert.match(r.chart, /<svg class="chart"/);
});

test('STATS_HTML: /stats#demo still draws after the worker is bundled the way wrangler deploys it (keepNames)', async () => {
  const { build } = await import('esbuild');
  const res = await build({
    entryPoints: [new URL('../worker/src/admin.js', import.meta.url).pathname],
    bundle: true, format: 'esm', platform: 'neutral', keepNames: true, write: false, logLevel: 'silent',
  });
  const code = res.outputFiles[0].text;
  const mod = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  const r = await runPage(mod.STATS_HTML);
  assert.equal(r.err, '');
  assert.match(r.out, /DEMO · made-up numbers/);
  assert.match(r.chart, /<svg class="chart"/);
});
