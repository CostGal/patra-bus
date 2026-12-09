// TEL-454: time windows, credit and messages of scripts/done-feed.mjs (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ranges, card, inRange, dayMessage, weekMessage, athensTime, pointsFor, prNumber, pending, weekDue, nextState, skipScheduled, dayLabel, applyAuthor, authorOf } from '../scripts/done-feed.mjs';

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
  assert.equal(lines[4], '🤖 *Claude*   ✅ 0   🔄 0');
  assert.ok(lines.length <= 7);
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

// TEL-460: GitHub started the 6/12 evening runs at 02:04 and 03:00 Athens; nothing may be lost or sent twice.
test('late run: sends what is still unsent, names the evening it belongs to', () => {
  const lastPost = Date.parse('2026-12-05T19:03:00Z'); // 5/12 21:03 Athens
  const state = { last: lastPost, posted: { 'TEL-1': lastPost }, week: '2026-11-29' };
  const cards = [
    card(page({ n: 1, owner: K, date: '2026-12-05', edited: '2026-12-05T10:00:00Z' })), // posted already
    card(page({ n: 2, owner: A, date: '2026-12-06', edited: '2026-12-06T10:00:00Z' })),
    card(page({ n: 3, owner: K, date: '2026-12-06', edited: '2026-12-06T22:30:00Z' })), // 00:30 Athens 7/12
  ];
  const now = Date.parse('2026-12-07T00:04:00Z'); // 02:04 Athens
  assert.equal(skipScheduled(state, now), null);
  const { from, cards: todo } = pending(cards, state, now);
  assert.deepEqual(todo.map((c) => c.tel), ['TEL-2', 'TEL-3']);
  assert.equal(dayLabel(now), '2026-12-06');
  assert.equal(dayMessage(todo, [], { label: dayLabel(now), from }).split('\n')[0], '📊 *Σήμερα 6/12*');
  const next = nextState(state, todo, now);
  assert.deepEqual(Object.keys(next.posted).sort(), ['TEL-1', 'TEL-2', 'TEL-3']);
  // the second late run (03:00) and the next evening's early cron line skip; the next evening sends only new cards
  assert.match(skipScheduled(next, Date.parse('2026-12-07T01:00:00Z')), /last 12 hours/);
  assert.match(skipScheduled(next, Date.parse('2026-12-07T18:03:00Z')), /Before 21:00/);
  const evening = Date.parse('2026-12-07T19:03:00Z');
  assert.equal(skipScheduled(next, evening), null);
  const later = [...cards, card(page({ n: 4, owner: A, date: '2026-12-07', edited: '2026-12-07T12:00:00Z' }))];
  assert.deepEqual(pending(later, next, evening).cards.map((c) => c.tel), ['TEL-4']);
});

test('a card whose close time moved back to 20:59 after the last post is still sent, once', () => {
  const lastPost = Date.parse('2026-12-05T19:03:00Z');
  // closed 5/12 22:00 Athens, edited again 6/12 → counted as 5/12 20:59, before the last post
  const c = card(page({ n: 7, owner: K, date: '2026-12-05', edited: '2026-12-06T09:00:00Z' }));
  assert.ok(c.at < lastPost);
  assert.deepEqual(pending([c], { last: lastPost, since: lastPost - 7 * 864e5, posted: {} }, Date.parse('2026-12-06T19:03:00Z')).cards.length, 1);
  assert.equal(pending([c], { last: lastPost, posted: { 'TEL-7': lastPost } }, Date.parse('2026-12-06T19:03:00Z')).cards.length, 0);
});

test('catch-up title names the span; without a state it starts at 21:00 the day before', () => {
  const now = Date.parse('2026-12-07T19:03:00Z');
  const from = athensTime('2026-12-06', 9);
  const done = [card(page({ n: 2, owner: A, date: '2026-12-06' }))];
  const msg = dayMessage(done, [], { label: dayLabel(now), from }).split('\n');
  assert.equal(msg[0], '📊 *6/12–7/12*');
  assert.equal(msg.at(-2), '_✅ έκλεισαν · 🔄 ανοιχτές τώρα_');
  assert.equal(iso(pending([], null, now).from), '2026-12-06T19:00:00.000Z');
});

test('week ranking is due once after Sunday 21:00, even when the run is late', () => {
  const state = { last: 0, posted: {}, week: '2026-11-29' };
  const mondayLate = Date.parse('2026-12-07T01:00:00Z'); // 03:00 Athens Monday
  assert.deepEqual(weekDue(state, mondayLate).label, ['2026-11-30', '2026-12-06']);
  assert.equal(weekDue({ ...state, week: '2026-12-06' }, mondayLate), null);
  assert.equal(weekDue(null, Date.parse('2026-12-06T19:03:00Z')).label[1], '2026-12-06'); // no state: right after
  assert.equal(weekDue(null, Date.parse('2026-12-09T19:03:00Z')), null); // no state, days later: not again
});

test('TEL-477: never counted twice: nothing from before the state began, even inside the slack', () => {
  const start = Date.parse('2026-12-07T19:30:00Z'); // first post that wrote a state
  const old = card(page({ n: 30, owner: K, date: '2026-12-06', edited: '2026-12-06T10:00:00Z' })); // posted 6/12, not written down
  const late = card(page({ n: 31, owner: K, date: '2026-12-07', edited: '2026-12-08T09:00:00Z' })); // 7/12 20:59, after start? no
  const st = { last: Date.parse('2026-12-07T19:33:00Z'), since: start, posted: {} };
  const now = Date.parse('2026-12-09T03:35:00Z');
  assert.deepEqual(pending([old, late], st, now).cards.map((c) => c.tel), []);
  // an old state without `since` starts at its last post
  assert.deepEqual(pending([old], { last: st.last, posted: {} }, now).cards, []);
  // the next state keeps its first post
  assert.equal(nextState(st, [], now).since, start);
  assert.equal(nextState(null, [], now).since, now);
});

test('TEL-477: Claude\'s work is its own line, from the PR branch; a person\'s branch gives them the card', () => {
  const c1 = applyAuthor(card(page({ n: 40, owner: K, pr: 319 })), authorOf('claude/TEL-470-share-app'));
  const c2 = applyAuthor(card(page({ n: 41, owner: K, pr: 320 })), authorOf('amarildo/TEL-480-x'));
  const c3 = card(page({ n: 42, owner: K })); // no PR, not Claude → Owner
  assert.equal(c1.byClaude, true);
  assert.equal(c2.who, 'Amarildo');
  assert.equal(authorOf('project-thread-x'), null);
  const r = ranges(new Date('2026-12-06T19:03:00Z'));
  const lines = weekMessage([c1, c2, c3], [], r.week).split('\n');
  assert.equal(lines[1], '🥇 *Amarildo*   ✅ 1   ⭐ 1   🔄 0');
  assert.equal(lines[2], '🥇 *Kostas*   ✅ 1   ⭐ 1   🔄 0'); // same points, same place
  assert.equal(lines[4], '🤖 *Claude*   ✅ 1   ⭐ 1   🔄 0   _(εκτός κατάταξης)_');
});
