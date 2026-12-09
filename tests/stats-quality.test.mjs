// TEL-396 (PR B): the «Data quality» tab of the private /stats page, and (TEL-467) the «Came back» share on «Usage». Its own file, so it never clashes with
// tests/admin.test.mjs. The page's script runs in Node with a tiny stand-in for the DOM, like in admin.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCounts, STATS_HTML } from '../worker/src/admin.js';
import { makeDemo, LABELS } from '../worker/src/stats-page.js';

const NOW = Date.UTC(2026, 9, 25, 12, 0); // 2026-10-25 in Athens
const TODAY = '2026-10-25';
const QUALITY = ['upstream', 'upstream_fail', 'live_arr', 'sched_arr'];
const dayBefore = (k) => {
  const d = new Date(`${TODAY}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - k);
  return d.toISOString().slice(0, 10);
};

// Runs the page. With `answer` it logs in and gets `answer` from /api/admin/counts; without, it opens /stats#demo.
// click({ tab: 'quality' }) / click({ metric: 'upstream_fail' }) act like a click on the element with that data-*.
async function runPage(answer, html = STATS_HTML) {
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
  const click = (dataset) => el('out').on.click({ target: { closest: () => ({ dataset, id: '' }) } });
  const view = () => ({ out: el('out').innerHTML, err: el('err').textContent, chart: el('chartbox').innerHTML });
  return { click, view };
}

const cards = (out) => [...out.matchAll(/class="kpi" data-metric="([^"]+)"/g)].map((m) => m[1]);
const bigOf = (out, metric) => out.match(new RegExp(`data-metric="${metric}"[\\s\\S]*?<span class="big">([^<]*)</span>`))[1];

// Live share 75% in Patras this week (30 live, 10 scheduled today), 70% the week before; 200 calls, 3 failed.
const ROWS = [
  { day: TODAY, metric: 'live_arr', city: 'patra', n: 30 },
  { day: TODAY, metric: 'sched_arr', city: 'patra', n: 10 },
  { day: TODAY, metric: 'upstream', city: 'patra', n: 200 },
  { day: TODAY, metric: 'upstream_fail', city: 'patra', n: 3 },
  { day: dayBefore(8), metric: 'live_arr', city: 'patra', n: 70 },
  { day: dayBefore(8), metric: 'sched_arr', city: 'patra', n: 30 },
  { day: dayBefore(8), metric: 'upstream', city: 'patra', n: 50 },
  { day: TODAY, metric: 'open', city: 'patra', n: 5 },
];

test('Usage never shows the data-quality metrics; Data quality shows its 5 cards in order', async () => {
  const p = await runPage(summarizeCounts(ROWS, NOW));
  const usage = p.view();
  assert.equal(usage.err, '');
  assert.deepEqual(cards(usage.out), ['open']);
  for (const m of QUALITY) assert.doesNotMatch(usage.out, new RegExp(`<td>${LABELS.metric[m]}</td>`), `${m} not in Usage raw tables`);
  assert.match(usage.out, /role="tab"[^>]*data-tab="quality"[^>]*>Data quality</);
  p.click({ tab: 'quality' });
  const q = p.view();
  assert.deepEqual(cards(q.out), ['live_share', 'upstream', 'upstream_fail', 'live_arr', 'sched_arr']);
  assert.doesNotMatch(q.out, /<td>Opens<\/td>/, 'Usage metrics not in the Data quality raw tables');
  assert.doesNotMatch(q.out + q.chart, /NaN|undefined|Infinity/);
});

test('Live share = live / (live + scheduled), chip in points with one decimal; failure rate next to Failed calls', async () => {
  const p = await runPage(summarizeCounts(ROWS, NOW));
  p.click({ tab: 'quality' });
  const { out } = p.view();
  assert.equal(bigOf(out, 'live_share'), '75%');
  assert.match(out, /▲ 5\.0 pts <span class="w">vs previous 7 days/, '75% against 70%');
  assert.equal(bigOf(out, 'upstream_fail'), '3');
  assert.match(out, /<span class="rate">1\.5% of calls<\/span>/);
  assert.match(out, /Patras <b>75%<\/b>/);
  assert.match(out, /Corfu <b>—<\/b>/, 'a city with no arrivals shows —, not NaN');
});

test('Live share with no arrivals at all (0 / 0) shows —, never NaN', async () => {
  const p = await runPage(summarizeCounts([{ day: TODAY, metric: 'upstream', city: 'patra', n: 4 }], NOW));
  p.click({ tab: 'quality' });
  const { out, chart } = p.view();
  assert.equal(bigOf(out, 'live_share'), '—');
  assert.doesNotMatch(out + chart, /NaN|Infinity/);
});

test('Without any data-quality numbers (before PR A) the tab says so and Usage still works', async () => {
  const p = await runPage(summarizeCounts([{ day: TODAY, metric: 'open', city: 'patra', n: 5 }], NOW));
  assert.deepEqual(cards(p.view().out), ['open']);
  p.click({ tab: 'quality' });
  const { out, err } = p.view();
  assert.equal(err, '');
  assert.match(out, /No data quality numbers yet/);
  assert.equal(cards(out).length, 0);
});

test('An unknown metric still shows on Usage, in grey', async () => {
  const p = await runPage(summarizeCounts([...ROWS, { day: TODAY, metric: 'mystery', city: 'patra', n: 2 }], NOW));
  const { out } = p.view();
  assert.deepEqual(cards(out), ['open', 'mystery']);
  assert.match(out, /data-metric="mystery"[\s\S]*?<span class="chip flat"/);
});

test('Failed calls charts the failure rate in %; the counts chart stacked bars', async () => {
  const p = await runPage(summarizeCounts(ROWS, NOW));
  p.click({ tab: 'quality' });
  p.click({ metric: 'upstream_fail' });
  let v = p.view();
  assert.match(v.out, /<h3>Failure rate per day · last 7 days<\/h3>/);
  assert.match(v.chart, />4%<\/text>/, '1.5% fits under a 0-4% axis of whole percents');
  assert.match(v.chart, /1\.5%<\/title>/);
  p.click({ metric: 'upstream' });
  v = p.view();
  assert.match(v.out, /<h3>Citybus calls per day/);
  assert.doesNotMatch(v.chart, /%<\/text>/);
});

test('Lowest live share / highest failure rate leave out today, which is not over', async () => {
  // Today is the worst day for both; yesterday is the only other day with data.
  const rows = [
    { day: TODAY, metric: 'live_arr', city: 'patra', n: 1 },
    { day: TODAY, metric: 'sched_arr', city: 'patra', n: 9 },
    { day: TODAY, metric: 'upstream', city: 'patra', n: 10 },
    { day: TODAY, metric: 'upstream_fail', city: 'patra', n: 5 },
    { day: dayBefore(1), metric: 'live_arr', city: 'patra', n: 8 },
    { day: dayBefore(1), metric: 'sched_arr', city: 'patra', n: 2 },
    { day: dayBefore(1), metric: 'upstream', city: 'patra', n: 100 },
    { day: dayBefore(1), metric: 'upstream_fail', city: 'patra', n: 2 },
  ];
  const p = await runPage(summarizeCounts(rows, NOW));
  p.click({ tab: 'quality' });
  assert.match(p.view().out, /Lowest live share in the last 7 days: <b>24 Oct · 80%<\/b>/);
  p.click({ metric: 'upstream_fail' });
  assert.match(p.view().out, /Highest failure rate in the last 7 days: <b>24 Oct · 2\.0%<\/b>/);
});

test('The day details have a Live share row above the four counts', async () => {
  const p = await runPage(summarizeCounts(ROWS, NOW));
  p.click({ tab: 'quality' });
  const detail = p.view().out.split('class="panel detail"')[1];
  const order = ['Live share', 'Citybus calls', 'Failed calls', 'Live arrivals', 'Scheduled arrivals'].map((t) => detail.indexOf(`<th scope="row">${t}</th>`));
  assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), String(order));
  assert.match(detail, /<tr class="sh"><th scope="row">Live share<\/th><td class="n">75%<\/td>/);
});

test('makeDemo: the four data-quality metrics for both cities, about 1-2 % failures with one bad day, same seed', () => {
  const demo = makeDemo(TODAY, LABELS);
  const t = (metric, city) => demo.totals.find((x) => x.metric === metric && x.city === city);
  for (const m of QUALITY) for (const c of ['patra', 'corfu']) assert.ok(t(m, c), `${m} ${c}`);
  const calls = t('upstream', 'patra').series;
  const fails = t('upstream_fail', 'patra').series;
  const rates = calls.map((n, i) => fails[i] / n);
  assert.equal(rates.filter((r) => r > 0.1).length, 1, 'one outage day');
  assert.ok(rates.filter((r) => r <= 0.1).every((r) => r < 0.025));
  const share = (c) => t('live_arr', c).d30 / (t('live_arr', c).d30 + t('sched_arr', c).d30);
  assert.ok(share('patra') > 0.6 && share('patra') < 0.8, String(share('patra')));
  assert.ok(share('corfu') > 0.35 && share('corfu') < 0.55, String(share('corfu')));
  assert.ok(t('upstream', 'patra').d7 / 7 > 800 && t('upstream', 'corfu').d7 / 7 < 200);
  assert.deepEqual(makeDemo(TODAY, LABELS), demo, 'same numbers every time');
});

test('/stats#demo opens the Data quality tab, also after the wrangler bundle (keepNames)', async () => {
  const { build } = await import('esbuild');
  const res = await build({
    entryPoints: [new URL('../worker/src/admin.js', import.meta.url).pathname],
    bundle: true, format: 'esm', platform: 'neutral', keepNames: true, write: false, logLevel: 'silent',
  });
  const mod = await import('data:text/javascript;base64,' + Buffer.from(res.outputFiles[0].text).toString('base64'));
  for (const html of [STATS_HTML, mod.STATS_HTML]) {
    const p = await runPage(undefined, html);
    p.click({ tab: 'quality' });
    const v = p.view();
    assert.equal(v.err, '');
    assert.match(v.out, /DEMO · made-up numbers/);
    assert.deepEqual(cards(v.out), ['live_share', 'upstream', 'upstream_fail', 'live_arr', 'sched_arr']);
    assert.match(v.chart, /<svg class="chart"/);
    assert.doesNotMatch(v.out + v.chart, /NaN|undefined/);
  }
});

// ---- TEL-467: «Came back» = returned_week / active_week on «Usage» ----
const BACK = [
  { day: TODAY, metric: 'open', city: 'patra', n: 9 },
  { day: dayBefore(1), metric: 'active_week', city: 'patra', n: 10 },
  { day: dayBefore(1), metric: 'returned_week', city: 'patra', n: 6 },
  { day: dayBefore(1), metric: 'active_week', city: 'corfu', n: 4 },
  { day: dayBefore(1), metric: 'returned_week', city: 'corfu', n: 1 },
];

test('Came back: a card after Active this week, returned / active in %; no card for returned_week itself', async () => {
  const p = await runPage(summarizeCounts(BACK, NOW));
  const { out } = p.view();
  assert.deepEqual(cards(out), ['open', 'active_week', 'came_back']);
  assert.equal(bigOf(out, 'came_back'), '50%'); // (6 + 1) / (10 + 4)
  assert.match(out, /Patras <b>60%<\/b>/);
  assert.match(out, /Corfu <b>25%<\/b>/);
  assert.match(out, /<td>Came back \(devices\)<\/td>/, 'returned_week stays in the raw tables');
  assert.match(out, /<th scope="row">Came back \(devices\)<\/th>/, 'and in the day details');
  p.click({ metric: 'came_back' });
  const v = p.view();
  assert.match(v.out, /<h3>Came back per day · last 7 days<\/h3>/);
  assert.match(v.chart, />100%<\/text>/, 'a 0-100% axis');
  assert.doesNotMatch(v.out + v.chart, /NaN|undefined|Infinity/);
});

test('Came back: — before the first day with returned_week, and with no returned_week at all', async () => {
  // Active devices 8 days ago, but returned_week only starts yesterday: the week before is no data, not 0%.
  const rows = [...BACK, { day: dayBefore(8), metric: 'active_week', city: 'patra', n: 20 }];
  const p = await runPage(summarizeCounts(rows, NOW));
  const { out } = p.view();
  assert.equal(bigOf(out, 'came_back'), '50%');
  assert.match(out, /data-metric="came_back"[\s\S]*?<span class="chip flat" title="Not enough data to compare">—<\/span>/);
  // A 30-day period that starts before it: counted only from the first day, so still 50%, not 7 / 34.
  p.click({ period: '30' });
  assert.equal(bigOf(p.view().out, 'came_back'), '50%');
  const none = await runPage(summarizeCounts([{ day: TODAY, metric: 'active_week', city: 'patra', n: 5 }], NOW));
  assert.equal(bigOf(none.view().out, 'came_back'), '—');
  assert.doesNotMatch(none.view().out, /NaN|Infinity/);
});

test('Came back: no card without active_week or returned_week', async () => {
  const p = await runPage(summarizeCounts([{ day: TODAY, metric: 'open', city: 'patra', n: 5 }], NOW));
  assert.deepEqual(cards(p.view().out), ['open']);
});

test('/stats#demo shows Came back on Usage, also after the wrangler bundle (keepNames)', async () => {
  const demo = makeDemo(TODAY, LABELS);
  const rw = demo.totals.find((x) => x.metric === 'returned_week' && x.city === 'patra');
  const aw = demo.totals.find((x) => x.metric === 'active_week' && x.city === 'patra');
  assert.ok(rw.series.slice(0, 40).every((n) => n === 0), 'counted only from day 40');
  assert.ok(rw.d7 / aw.d7 > 0.5 && rw.d7 / aw.d7 < 0.7, String(rw.d7 / aw.d7));
  const { build } = await import('esbuild');
  const res = await build({
    entryPoints: [new URL('../worker/src/admin.js', import.meta.url).pathname],
    bundle: true, format: 'esm', platform: 'neutral', keepNames: true, write: false, logLevel: 'silent',
  });
  const mod = await import('data:text/javascript;base64,' + Buffer.from(res.outputFiles[0].text).toString('base64'));
  for (const html of [STATS_HTML, mod.STATS_HTML]) {
    const p = await runPage(undefined, html);
    const { out } = p.view();
    assert.ok(cards(out).includes('came_back') && !cards(out).includes('returned_week'));
    assert.match(bigOf(out, 'came_back'), /^\d+%$/);
    p.click({ metric: 'came_back' });
    assert.match(p.view().chart, /<svg class="chart"/);
    assert.doesNotMatch(p.view().out + p.view().chart, /NaN|undefined/);
  }
});
