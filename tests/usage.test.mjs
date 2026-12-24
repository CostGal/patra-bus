import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { reportUsage, usageAllowed, weekOf, lastWeekOf, PROD_ORIGIN } from '../web/js/usage.js';
import { DEFAULT_SETTINGS } from '../web/js/store.js';

const NOW = Date.UTC(2026, 9, 26, 9, 0); // 2026-10-26 in Athens
const DAY = 86400 * 1000;

// Runs reportUsage with an in-memory settings object and a recording post().
// `fresh: true` starts as a brand-new device; otherwise new_device / week / month count as already sent, so the older
// tests stay about open and install.
const SENT_BEFORE = { usageNew: true, usageWeek: '2026-10-26', usageMonth: '2026-10' };
function run({ settings = {}, ok = true, fresh = false, ...opts } = {}) {
  const s = { ...DEFAULT_SETTINGS, usageStats: true, ...(fresh ? {} : SENT_BEFORE), ...settings };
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
  const base = { settings: { ...DEFAULT_SETTINGS, usageStats: true }, origin: PROD_ORIGIN, demo: false, gpc: undefined };
  assert.equal(usageAllowed(base), true);
  assert.equal(usageAllowed({ ...base, settings: { usageStats: false } }), false);
  assert.equal(usageAllowed({ ...base, gpc: true }), false);
  assert.equal(usageAllowed({ ...base, demo: true }), false);
  assert.equal(usageAllowed({ ...base, origin: 'http://localhost:8080' }), false);
  assert.equal(usageAllowed({ ...base, origin: 'https://claude-tel-1-x-patra-bus-dev.patra-bus.workers.dev' }), false);
  assert.equal(usageAllowed({ ...base, settings: DEFAULT_SETTINGS }), false, 'off until the user says yes (TEL-501)');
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
  // Monday 2/11 after the month was sent on 1/11: new week only, and the device came back (TEL-467).
  const s = { ...first.settings, usageMonth: '2026-11' };
  assert.deepEqual((await run({ settings: s, now: NOW + 7 * DAY })).sent, ['open', 'active_week', 'returned_week']);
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

// TEL-467: returned_week. NOW is Monday 2026-10-26 (Athens), so the week before starts on 2026-10-19.
const fresh7 = { usageMonth: '2026-10' }; // month already sent, so only the week metrics change

test('lastWeekOf: the Monday before, across a change of clock and of year', () => {
  assert.equal(lastWeekOf('2026-10-26'), '2026-10-19'); // the week of 25/10/2026 (summer -> winter time) is 19/10
  assert.equal(lastWeekOf('2026-11-02'), '2026-10-26');
  assert.equal(lastWeekOf('2027-03-29'), '2027-03-22'); // winter -> summer time on 28/3/2027
  assert.equal(lastWeekOf('2027-01-04'), '2026-12-28'); // across the year
});

test('returned_week: a device that sent active_week the week before is counted once this week', async () => {
  const first = await run({ settings: { ...fresh7, usageWeek: '2026-10-19' } });
  assert.deepEqual(first.sent, ['open', 'active_week', 'returned_week']);
  assert.equal(first.settings.usageWeek, '2026-10-26');
  for (const b of first.posted) assert.deepEqual(Object.keys(b).sort(), ['city', 'metric']);
  // Later the same week: neither week metric again.
  const later = await run({ settings: first.settings, now: NOW + 2 * DAY });
  assert.deepEqual(later.sent, ['open']);
});

test('returned_week: not after a missed week', async () => {
  const { sent } = await run({ settings: { ...fresh7, usageWeek: '2026-10-12' } });
  assert.deepEqual(sent, ['open', 'active_week']);
});

test('returned_week: not in the first week (no week before)', async () => {
  assert.ok(!(await run({ fresh: true })).sent.includes('returned_week'));
  const { sent } = await run({ settings: { ...fresh7, usageWeek: undefined } });
  assert.deepEqual(sent, ['open', 'active_week']);
});

test('returned_week: not when the switch was off the week before', async () => {
  // Week of 19/10 with the switch off: nothing is sent and usageWeek stays at 12/10.
  const off = await run({ settings: { ...fresh7, usageWeek: '2026-10-12', usageStats: false }, now: NOW - 7 * DAY });
  assert.deepEqual(off.posted, []);
  assert.equal(off.settings.usageWeek, '2026-10-12');
  // Switched back on this week: active_week, but not returned_week.
  const on = await run({ settings: { ...off.settings, usageStats: true } });
  assert.deepEqual(on.sent, ['open', 'active_week']);
});

test('returned_week: nothing with the switch off or GPC this week', async () => {
  const settings = { ...fresh7, usageWeek: '2026-10-19' };
  assert.deepEqual((await run({ settings: { ...settings, usageStats: false } })).posted, []);
  assert.deepEqual((await run({ settings, gpc: true })).posted, []);
  assert.deepEqual((await run({ settings, demo: true })).posted, []);
  assert.deepEqual((await run({ settings, origin: 'http://localhost:8080' })).posted, []);
});

test('returned_week: lost, never doubled, when it fails after active_week (known limit)', async () => {
  const failReturned = async (b) => b.metric !== 'returned_week';
  const first = await run({ settings: { ...fresh7, usageWeek: '2026-10-19' }, post: failReturned });
  assert.deepEqual(first.sent, ['open', 'active_week']);
  const next = await run({ settings: first.settings, now: NOW + DAY });
  assert.deepEqual(next.posted.map((b) => b.metric), ['open']);
  // active_week failed too: usageWeek stays at the week before, so both go next time.
  const bothFail = await run({ settings: { ...fresh7, usageWeek: '2026-10-19' }, ok: false });
  assert.equal(bothFail.settings.usageWeek, '2026-10-19');
  assert.deepEqual((await run({ settings: bothFail.settings })).sent, ['open', 'active_week', 'returned_week']);
});

test('returned_week: the week turns at Athens midnight, across the change of clock and of year', async () => {
  // Monday 26/10/2026 00:30 Athens (winter time, UTC+2) = Sunday 22:30 UTC.
  const dst = await run({ settings: { ...fresh7, usageWeek: '2026-10-19' }, now: Date.UTC(2026, 9, 25, 22, 30) });
  assert.deepEqual(dst.sent, ['open', 'active_week', 'returned_week']);
  // Sunday 25/10/2026 23:30 Athens is still the week of 19/10: nothing for the week.
  const sunday = await run({ settings: { ...fresh7, usageWeek: '2026-10-19' }, now: Date.UTC(2026, 9, 25, 21, 30) });
  assert.deepEqual(sunday.sent, ['open']);
  // Monday 4/1/2027: the week before is 28/12/2026.
  const year = await run({ settings: { usageMonth: '2027-01', usageWeek: '2026-12-28' }, now: Date.UTC(2027, 0, 4, 9, 0) });
  assert.deepEqual(year.sent, ['open', 'active_week', 'returned_week']);
});

test('one open never sends more than 5 counts', async () => {
  // Every mix of markers, including the odd device whose new_device failed while active_week went through.
  const weeks = [undefined, '2026-10-12', '2026-10-19', '2026-10-26'];
  for (const usageNew of [undefined, true]) for (const usageDay of [undefined, '2026-10-20']) for (const usageWeek of weeks)
    for (const usageMonth of [undefined, '2026-09']) for (const usageInstall of [undefined, true]) {
      const { posted } = await run({ settings: { usageNew, usageDay, usageWeek, usageMonth, usageInstall }, installed: true });
      assert.ok(posted.length <= 5, JSON.stringify({ usageNew, usageDay, usageWeek, usageMonth, usageInstall, posted }));
      const metrics = posted.map((b) => b.metric);
      assert.ok(!(metrics.includes('new_device') && metrics.includes('returned_week')));
    }
  // The two busiest opens are exactly 5.
  assert.equal((await run({ fresh: true, installed: true })).posted.length, 5);
  const back = await run({ settings: { usageWeek: '2026-10-19', usageMonth: '2026-09' }, installed: true });
  assert.deepEqual(back.sent, ['open', 'active_week', 'returned_week', 'active_month', 'install']);
});
