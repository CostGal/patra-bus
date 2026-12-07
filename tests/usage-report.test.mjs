// TEL-466: the week maths and the message of scripts/usage-report.mjs (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCounts } from '../worker/src/admin.js';
import { mondayOf, cityReport, message, alreadyPosted, WEEKS } from '../scripts/usage-report.mjs';

// Sunday 13 Dec 2026, 16:00 Athens.
const NOW = new Date('2026-12-13T14:00:00Z');

const rows = [
  // last week (Mon 30/11 .. Sun 6/12): only Sunday 6/12 has the new metrics
  { day: '2026-12-06', metric: 'active_week', city: 'patra', n: 10 },
  { day: '2026-12-06', metric: 'active_month', city: 'patra', n: 10 },
  // this week
  { day: '2026-12-07', metric: 'active_week', city: 'patra', n: 8 },
  { day: '2026-12-13', metric: 'active_week', city: 'patra', n: 7 },
  { day: '2026-12-08', metric: 'new_device', city: 'patra', n: 3 },
  { day: '2026-12-09', metric: 'install', city: 'patra', n: 2 },
  { day: '2026-12-07', metric: 'active_month', city: 'patra', n: 4 },
  { day: '2026-12-10', metric: 'active_week', city: 'corfu', n: 2 },
  // an old row, outside the 60 days: never in a week
  { day: '2026-09-01', metric: 'active_week', city: 'patra', n: 999 },
];
const data = summarizeCounts(rows, NOW);

test('mondayOf gives the Monday of the week, Sunday included', () => {
  assert.equal(mondayOf('2026-12-13'), '2026-12-07');
  assert.equal(mondayOf('2026-12-07'), '2026-12-07');
  assert.equal(mondayOf('2026-11-01'), '2026-10-26');
});

test('8 calendar weeks, oldest first, the last one is this week', () => {
  const r = cityReport(data, 'patra');
  assert.equal(r.weeks.length, WEEKS);
  assert.equal(r.weeks.at(-1).from, '2026-12-07');
  assert.equal(r.weeks.at(-2).from, '2026-11-30');
  assert.equal(r.weeks.at(-1).active, 15);
  assert.equal(r.weeks.at(-2).active, 10);
  assert.equal(r.weeks.at(-1).newDev, 3);
  assert.equal(r.weeks.at(-1).install, 2);
  assert.ok(r.weeks.every((w) => w.active < 999));
  assert.equal(r.month, 14); // 6/12 + 7/12
});

test('cities are kept apart', () => {
  assert.equal(cityReport(data, 'corfu').weeks.at(-1).active, 2);
  assert.equal(cityReport(data, 'corfu').month, 0);
});

test('the message has both cities, the change against last week and no zero division', () => {
  const text = message(data);
  assert.match(text, /\*Πάτρα\*/);
  assert.match(text, /\*Κέρκυρα\*/);
  assert.match(text, /αυτή την εβδομάδα: 15 \(\+50% από την προηγούμενη\)/);
  assert.match(text, /αυτή την εβδομάδα: 2\n/); // Corfu: no week before, no %
  assert.match(text, /Δεκέμβριο ως τώρα: 14/);
});

test('a scheduled run posts once per Athens week', () => {
  assert.equal(alreadyPosted(null, '2026-12-13'), false);
  assert.equal(alreadyPosted({ week: '2026-12-07' }, '2026-12-13'), true);
  assert.equal(alreadyPosted({ week: '2026-11-30' }, '2026-12-13'), false);
});
