// TEL-454: time windows, credit and messages of scripts/done-feed.mjs (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ranges, card, inRange, dayMessage, weekMessage, athensTime, pointsFor, prNumber } from '../scripts/done-feed.mjs';

const page = ({ n, owner, pr, date, edited = '2026-12-06T10:00:00Z', what = 'Κάτι' }) => ({
  url: `https://www.notion.so/p${n}`,
  last_edited_time: edited,
  properties: {
    ID: { unique_id: { prefix: 'TEL', number: n } },
    Owner: { people: owner ? [{ id: owner }] : [] },
    PR: { url: pr ? `https://github.com/CostGal/patra-bus/pull/${pr}` : null },
    'Τι είναι': { rich_text: [{ plain_text: what }] },
    Task: { title: [{ plain_text: 'Title' }] },
    'Completed on': { date: date ? { start: date } : null },
  },
});
const K = 'ae70eca1-b5f8-4529-981c-da29e1882421';
const A = 'fffd872b-594c-8153-b363-000216b47319';
const iso = (t) => new Date(t).toISOString();

test('athensTime handles winter and summer time', () => {
  assert.equal(iso(athensTime('2026-12-06', 21)), '2026-12-06T19:00:00.000Z');
  assert.equal(iso(athensTime('2026-07-05', 21)), '2026-07-05T18:00:00.000Z');
});

test('ranges: 21:00 to 21:00, and the week ends 21:00 Sunday', () => {
  // Sunday 6/12, 19:03 UTC = 21:03 Athens
  const r = ranges(new Date('2026-12-06T19:03:00Z'));
  assert.equal(iso(r.day.from), '2026-12-05T19:00:00.000Z');
  assert.equal(iso(r.day.to), '2026-12-06T19:00:00.000Z');
  assert.equal(r.isSunday, true);
  assert.equal(iso(r.week.from), '2026-11-29T19:00:00.000Z');
  assert.deepEqual(r.week.label, ['2026-11-30', '2026-12-06']);
  // by hand at 10:00 Athens on Monday: the day that ended Sunday 21:00
  const m = ranges(new Date('2026-12-07T08:00:00Z'));
  assert.equal(iso(m.day.to), '2026-12-06T19:00:00.000Z');
  assert.equal(ranges(new Date('2026-12-07T19:03:00Z')).isSunday, false);
});

test('card: Owner gets the credit, PR read from the card; when it closed', () => {
  const c = card(page({ n: 12, owner: A, pr: 1, date: '2026-12-05', edited: '2026-12-05T20:30:00Z' }));
  assert.equal(c.tel, 'TEL-12');
  assert.equal(c.who, 'Amarildo');
  assert.equal(c.pr, '1');
  assert.equal(c.points, 1); // until addPoints() reads the PR
  assert.equal(iso(c.at), '2026-12-05T20:30:00.000Z'); // 22:30 Athens, same day: after the 21:00 cut → next evening
  // edited days later: stays on its day, before the cut, so it is not posted again
  assert.equal(iso(card(page({ n: 1, date: '2026-12-05', edited: '2026-12-09T08:00:00Z' })).at), '2026-12-05T18:59:00.000Z');
  const d = card(page({ n: 13, owner: K, edited: '2026-12-05T22:30:00Z' }));
  assert.equal(iso(d.at), '2026-12-05T22:30:00.000Z');
  assert.equal(d.points, 1);
  assert.equal(d.pr, null);
  assert.equal(card(page({ n: 14 })).who, null);
});

test('a card closed at 22:30 goes in the next evening’s message, once', () => {
  const c = card(page({ n: 12, owner: A, date: '2026-12-05', edited: '2026-12-05T20:30:00Z' }));
  assert.equal(inRange(c, ranges(new Date('2026-12-05T19:03:00Z')).day), false);
  assert.equal(inRange(c, ranges(new Date('2026-12-06T19:03:00Z')).day), true);
});

test('day message: one short line per person, done and open; nothing closed → null', () => {
  const r = ranges(new Date('2026-12-06T19:03:00Z'));
  const done = [card(page({ n: 9, owner: A, pr: 3, date: '2026-12-06' }))];
  const open = [card(page({ n: 10, owner: K })), card(page({ n: 11, owner: K }))];
  const lines = dayMessage(done, open, r.day).split('\n');
  assert.equal(lines[0], '📊 *Σήμερα 6/12*');
  assert.equal(lines[1], '*Amarildo*   ✅ 1   🔄 0');
  assert.ok(lines.includes('*Kostas*   ✅ 0   🔄 2'));
  assert.ok(lines.includes('*Fanis*   ✅ 0   🔄 0'));
  assert.ok(lines.length <= 6);
  assert.equal(dayMessage([], open, r.day), null);
});

test('week ranking: points by Owner, everyone listed, missing Owner or PR counted in one line', () => {
  const { week } = ranges(new Date('2026-12-06T19:03:00Z'));
  const done = [
    page({ n: 1, owner: A, pr: 1, date: '2026-12-01', edited: '2026-12-01T10:00:00Z' }),
    page({ n: 2, owner: K, pr: 2, date: '2026-12-02', edited: '2026-12-02T10:00:00Z' }),
    page({ n: 3, owner: K, date: '2026-12-03', edited: '2026-12-03T10:00:00Z' }),
    page({ n: 4, pr: 3, date: '2026-12-04', edited: '2026-12-04T10:00:00Z' }),
    page({ n: 5, owner: A, pr: 1, date: '2026-12-06', edited: '2026-12-06T20:00:00Z' }), // Sunday 22:00: next week
  ].map(card).filter((c) => inRange(c, week));
  const sizes = { 1: 400, 2: 120, 3: 10 }; // lines per PR, as addPoints() would read them
  for (const c of done) if (c.pr) c.points = pointsFor(sizes[c.pr]);
  const lines = weekMessage(done, [card(page({ n: 6, owner: A }))], week).split('\n');
  assert.equal(lines[0], '🏆 *Εβδομάδα 30/11–6/12*');
  // same points: more cards first
  assert.equal(lines[1], '🥇 *Kostas*   ✅ 2   ⭐ 3   🔄 0');
  assert.equal(lines[2], '🥈 *Amarildo*   ✅ 1   ⭐ 3   🔄 1');
  assert.equal(lines[3], '▫️ *Fanis*   ✅ 0   ⭐ 0   🔄 0');
  assert.match(lines.at(-1), /⚠️ 1 χωρίς Owner .* 1 χωρίς PR \(1 πόντος\)/);
});

test('points come from the PR size: ≤50 → 1, ≤300 → 2, more → 3; no PR or unreadable → 1', () => {
  assert.equal(pointsFor(null), 1);
  assert.equal(pointsFor(50), 1);
  assert.equal(pointsFor(51), 2);
  assert.equal(pointsFor(300), 2);
  assert.equal(pointsFor(301), 3);
  assert.equal(prNumber('https://github.com/CostGal/patra-bus/pull/302'), '302');
  assert.equal(prNumber('https://example.com/pull/3'), null);
});
