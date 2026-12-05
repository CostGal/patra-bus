import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reportUsage, usageAllowed, weekOf, PROD_ORIGIN } from '../web/js/usage.js';
import { DEFAULT_SETTINGS } from '../web/js/store.js';

const NOW = Date.UTC(2026, 9, 26, 9, 0); // 2026-10-26 in Athens
const DAY = 86400 * 1000;

// Runs reportUsage with an in-memory settings object and a recording post().
// `fresh: true` starts as a brand-new device; otherwise new_device / week / month count as already sent, so the older
// tests stay about open and install.
const SENT_BEFORE = { usageNew: true, usageWeek: '2026-10-26', usageMonth: '2026-10' };
function run({ settings = {}, ok = true, fresh = false, ...opts } = {}) {
  const s = { ...DEFAULT_SETTINGS, ...(fresh ? {} : SENT_BEFORE), ...settings };
  const posted = [];
  const p = reportUsage({
    settings: s,
    set: (k, v) => { s[k] = v; },
    origin: PROD_ORIGIN,
    demo: false,
    gpc: undefined,
    installed: false,
    city: 'patra',
    now: NOW,
    post: async (body) => { posted.push(body); return ok; },
    ...opts,
  });
  return p.then((sent) => ({ sent, posted, settings: s }));
}

test('usageAllowed: production only, switch on, no demo, no GPC', () => {
  const base = { settings: DEFAULT_SETTINGS, origin: PROD_ORIGIN, demo: false, gpc: undefined };
  assert.equal(usageAllowed(base), true);
  assert.equal(usageAllowed({ ...base, settings: { usageStats: false } }), false);
  assert.equal(usageAllowed({ ...base, gpc: true }), false);
  assert.equal(usageAllowed({ ...base, demo: true }), false);
  assert.equal(usageAllowed({ ...base, origin: 'http://localhost:8080' }), false);
  assert.equal(usageAllowed({ ...base, origin: 'https://claude-tel-1-x-patra-bus-dev.patra-bus.workers.dev' }), false);
  assert.equal(DEFAULT_SETTINGS.usageStats, true, 'on by default');
});

test('open: sent once per Athens day, again the next day', async () => {
  const first = await run();
  assert.deepEqual(first.sent, ['open']);
  assert.equal(first.settings.usageDay, '2026-10-26');
  const again = await run({ settings: first.settings });
  assert.deepEqual(again.posted, []);
  const tomorrow = await run({ settings: first.settings, now: NOW + DAY });
  assert.deepEqual(tomorrow.sent, ['open']);
  assert.equal(tomorrow.settings.usageWeek, '2026-10-26', 'same week, no active_week');
  assert.equal(tomorrow.settings.usageDay, '2026-10-27');
});

test('install: only as an installed app, only once', async () => {
  assert.deepEqual((await run()).posted.map((b) => b.metric), ['open']);
  const first = await run({ installed: true });
  assert.deepEqual(first.sent, ['open', 'install']);
  assert.equal(first.settings.usageInstall, true);
  const later = await run({ installed: true, settings: first.settings, now: NOW + DAY });
  assert.deepEqual(later.sent, ['open']);
});

test('the body is only { metric, city }', async () => {
  const { posted } = await run({ installed: true, city: 'corfu' });
  assert.deepEqual(posted, [{ metric: 'open', city: 'corfu' }, { metric: 'install', city: 'corfu' }]);
});

test('nothing is sent with the switch off, GPC, ?demo or outside production', async () => {
  for (const opts of [
    { settings: { usageStats: false } },
    { gpc: true },
    { demo: true },
    { origin: 'http://localhost:8080' },
  ]) {
    const { posted } = await run({ installed: true, ...opts });
    assert.deepEqual(posted, [], JSON.stringify(opts));
  }
});

test('a failed send is not marked and is retried on the next launch', async () => {
  const failed = await run({ installed: true, ok: false });
  assert.deepEqual(failed.sent, []);
  assert.equal(failed.settings.usageDay, undefined);
  assert.equal(failed.settings.usageInstall, undefined);
  const retry = await run({ installed: true, settings: failed.settings });
  assert.deepEqual(retry.sent, ['open', 'install']);
});

test('weekOf: the Monday of the week, Monday to Sunday', () => {
  assert.equal(weekOf('2026-10-26'), '2026-10-26'); // Monday
  assert.equal(weekOf('2026-11-01'), '2026-10-26'); // Sunday
  assert.equal(weekOf('2026-11-02'), '2026-11-02'); // next Monday
  assert.equal(weekOf('2027-01-01'), '2026-12-28'); // across the year
});

test('a brand-new device sends new_device once, then open, active_week, active_month', async () => {
  const first = await run({ fresh: true });
  assert.deepEqual(first.sent, ['new_device', 'open', 'active_week', 'active_month']);
  assert.equal(first.settings.usageNew, true);
  assert.equal(first.settings.usageWeek, '2026-10-26');
  assert.equal(first.settings.usageMonth, '2026-10');
  const sameDay = await run({ settings: first.settings });
  assert.deepEqual(sameDay.posted, []);
  // Saturday 31/10: same week, same month -> only open.
  assert.deepEqual((await run({ settings: first.settings, now: NOW + 5 * DAY })).sent, ['open']);
  // Sunday 1/11: same week, new month.
  assert.deepEqual((await run({ settings: first.settings, now: NOW + 6 * DAY })).sent, ['open', 'active_month']);
  // Monday 2/11 after the month was sent on 1/11: new week only.
  const s = { ...first.settings, usageMonth: '2026-11' };
  assert.deepEqual((await run({ settings: s, now: NOW + 7 * DAY })).sent, ['open', 'active_week']);
});

test('new_device: a device that already sent open before is not new, and is only marked', async () => {
  const { sent, settings } = await run({ settings: { usageDay: '2026-10-20', usageNew: undefined } });
  assert.ok(!sent.includes('new_device'));
  assert.equal(settings.usageNew, true);
  const installedBefore = await run({ settings: { usageInstall: true, usageNew: undefined } });
  assert.ok(!installedBefore.sent.includes('new_device'));
  assert.equal(installedBefore.settings.usageNew, true);
});

test('new_device, week and month: nothing with the switch off or GPC; a failure is retried', async () => {
  assert.deepEqual((await run({ fresh: true, settings: { usageStats: false } })).posted, []);
  assert.deepEqual((await run({ fresh: true, gpc: true })).posted, []);
  const failed = await run({ fresh: true, ok: false });
  assert.equal(failed.settings.usageNew, undefined);
  assert.equal(failed.settings.usageWeek, undefined);
  assert.equal(failed.settings.usageMonth, undefined);
  assert.deepEqual((await run({ fresh: true, settings: failed.settings })).sent, ['new_device', 'open', 'active_week', 'active_month']);
});

test('the body is still only { metric, city } for the new metrics', async () => {
  const { posted } = await run({ fresh: true, city: 'corfu' });
  for (const b of posted) assert.deepEqual(Object.keys(b).sort(), ['city', 'metric']);
});

test('never throws, even when post() throws', async () => {
  const { sent } = await run({ post: async () => { throw new Error('boom'); } });
  assert.deepEqual(sent, []);
});

test('wiring: app.js calls it after boot, the service worker precaches it', () => {
  const read = (f) => readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
  assert.match(read('js/app.js'), /import\('\.\/usage\.js'\)\.then\(\(m\) => m\.reportUsage\(\)\)\.catch/);
  assert.ok(read('sw.js').includes("'js/usage.js'"));
});
