// TEL-454: dates, credit and messages of scripts/done-feed.mjs (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ranges, card, inRange, dayMessage, weekMessage } from '../scripts/done-feed.mjs';

const page = ({ n, owner, size, date, edited = '2026-12-06T10:00:00Z', what = 'Κάτι' }) => ({
  url: `https://www.notion.so/p${n}`,
  last_edited_time: edited,
  properties: {
    ID: { unique_id: { prefix: 'TEL', number: n } },
    Owner: { people: owner ? [{ id: owner }] : [] },
    'Μέγεθος': { select: size ? { name: size } : null },
    'Τι είναι': { rich_text: [{ plain_text: what }] },
    Task: { title: [{ plain_text: 'Title' }] },
    'Completed on': { date: date ? { start: date } : null },
  },
});
const K = 'ae70eca1-b5f8-4529-981c-da29e1882421';
const A = 'fffd872b-594c-8153-b363-000216b47319';

test('ranges: yesterday and last Monday–Sunday, in Athens time', () => {
  // Monday 7/12, 06:07 UTC = 08:07 Athens
  const r = ranges(new Date('2026-12-07T06:07:00Z'));
  assert.deepEqual(r.day, ['2026-12-06', '2026-12-06']);
  assert.deepEqual(r.week, ['2026-11-30', '2026-12-06']);
  assert.equal(r.isMonday, true);
  // 23:30 UTC on Sunday 6/12 is already Monday 7/12 in Athens
  assert.equal(ranges(new Date('2026-12-06T23:30:00Z')).isMonday, true);
  assert.equal(ranges(new Date('2026-12-08T06:07:00Z')).isMonday, false);
});

test('card: Owner gets the credit, size gives points, no date falls back to last edit (Athens)', () => {
  const c = card(page({ n: 12, owner: A, size: 'Μεγάλο', date: '2026-12-05' }));
  assert.equal(c.tel, 'TEL-12');
  assert.equal(c.who, 'Amarildo');
  assert.equal(c.points, 3);
  assert.equal(c.date, '2026-12-05');
  const d = card(page({ n: 13, owner: K, edited: '2026-12-05T22:30:00Z' }));
  assert.equal(d.date, '2026-12-06'); // 00:30 Athens
  assert.equal(d.points, 1);
  assert.equal(d.size, null);
  assert.equal(card(page({ n: 14 })).who, null);
});

test('day message lists each card with who did it; nothing to say → null', () => {
  const cards = [card(page({ n: 9, owner: A, size: 'Μικρό', date: '2026-12-06' }))];
  const msg = dayMessage(cards, ['2026-12-06', '2026-12-06']);
  assert.match(msg, /Έκλεισαν χθες \(6\/12\): 1 κάρτα/);
  assert.match(msg, /TEL-9> · Κάτι — \*Amarildo\* · Μικρό/);
  assert.equal(dayMessage([], ['2026-12-06', '2026-12-06']), null);
});

test('week ranking: points by Owner, everyone listed, cards without Owner or size named', () => {
  const week = ['2026-11-30', '2026-12-06'];
  const cards = [
    page({ n: 1, owner: A, size: 'Μεγάλο', date: '2026-12-01' }),
    page({ n: 2, owner: K, size: 'Μεσαίο', date: '2026-12-02' }),
    page({ n: 3, owner: K, date: '2026-12-03' }),
    page({ n: 4, size: 'Μικρό', date: '2026-12-04' }),
    page({ n: 5, owner: A, size: 'Μεγάλο', date: '2026-12-07' }), // next week
  ].map(card).filter((c) => inRange(c, week));
  const msg = weekMessage(cards, week);
  const lines = msg.split('\n');
  assert.match(lines[0], /30\/11–6\/12: 4 κάρτες Done/);
  // same points: more cards first
  assert.equal(lines[1], '🥇 *Kostas*: 3 πόντοι (2 κάρτες)');
  assert.equal(lines[2], '🥈 *Amarildo*: 3 πόντοι (1 κάρτα)');
  assert.ok(msg.includes('▫️ *Fanis*: 0 πόντοι (0 κάρτες)'));
  assert.ok(msg.includes('Χωρίς Owner, δεν μέτρησαν: TEL-4'));
  assert.ok(msg.includes('Χωρίς μέγεθος, μέτρησαν 1 πόντο: TEL-3'));
});
