import test from 'node:test';
import assert from 'node:assert/strict';
import { athensMs, departureOf, judge, summary, toCsv, fromCsv } from '../scripts/check-no-signal.mjs';

const MIN = 60_000;
const DEP = athensMs('20270111', 10, 0);
const CODE = '20270111_6011_1000000_10_00';
const bus = (over) => ({ line: '601', route: '6011', code: CODE, live: false, etaSec: 0, ...over });
// Stop 322, ten minutes after the terminus: one answer a minute, minute 0 = departure.
const watch = (at, to = 25) => Array.from({ length: to + 1 }, (_, m) => ({ t: DEP + m * MIN, stop: '322', vehicles: at(m) }));
const eta = (m, due = 10) => (due - m) * 60;
const only = (polls) => judge(polls, [5]).map((r) => r.result);

test('departure time comes from the trip form, in Athens time, winter and summer', () => {
  assert.equal(departureOf(CODE), Date.UTC(2027, 0, 11, 8, 0));
  assert.equal(departureOf('20260706_3019-1_1000000_10_00'), Date.UTC(2026, 6, 6, 7, 0));
  assert.equal(departureOf('1620331632811368635'), null);
  assert.equal(departureOf(null), null);
});

test('scheduled to the end and no bus: right', () => {
  assert.deepEqual(only(watch((m) => (m <= 10 ? [bus({ etaSec: eta(m) })] : []))), ['right']);
});

test('live at the threshold: no mark', () => {
  assert.deepEqual(only(watch((m) => (m <= 10 ? [bus({ etaSec: eta(m), live: m >= 2 })] : []))), ['live']);
});

test('a signal that comes later makes the mark wrong, with its delay', () => {
  const [r] = judge(watch((m) => (m <= 12 ? [bus({ etaSec: eta(m, 12), live: m >= 8 })] : [])), [5]);
  assert.equal(r.result, 'wrong');
  assert.equal(r.signalMin, 3);
});

test('an unmatched live bus of the same route near the due time makes it wrong; one of another route does not', () => {
  const withOther = (route) => watch((m) => (m <= 10
    ? [bus({ etaSec: eta(m) }), ...(m >= 7 ? [bus({ route, code: '1620331632811368635', live: true, etaSec: eta(m, 13) })] : [])] : []));
  assert.deepEqual(only(withOther('6011')), ['wrong']);
  assert.deepEqual(only(withOther('6012')), ['right']);
});

test('a bus already due at the stop is not counted', () => {
  assert.deepEqual(only(watch((m) => (m <= 3 ? [bus({ etaSec: eta(m, 3), live: true })] : []))), []);
});

test('the mark counts from the first answer that lists the trip as scheduled, also after a hole or a lost signal', () => {
  assert.deepEqual(only(watch((m) => (m >= 7 && m <= 10 ? [bus({ etaSec: eta(m) })] : []))), ['right']);
  assert.deepEqual(only(watch((m) => (m <= 10 ? [bus({ etaSec: eta(m), live: m < 7 })] : []))), ['right']);
});

test('a watch that stops early or has a hole is unfinished, not right', () => {
  const polls = watch((m) => (m <= 10 ? [bus({ etaSec: eta(m) })] : []));
  assert.deepEqual(only(polls.slice(0, 12)), ['unfinished']);
  assert.deepEqual(only(polls.filter((p, m) => m < 7 || m > 14)), ['unfinished']);
});

test('summary leaves out the unfinished; the CSV keeps empty answers and codes as strings', () => {
  const rows = ['right', 'wrong', 'live', 'live', 'unfinished'].map((result) => ({ after: 5, result, signalMin: 2 }));
  const [s] = summary(rows, [5]);
  assert.deepEqual([s.trips, s.marked, s.markedShare, s.rightShare], [4, 2, 0.5, 0.5]);
  const polls = [{ t: 1, stop: '093', vehicles: [] }, { t: 2, stop: '093', vehicles: [bus({ etaSec: 60 })] }];
  assert.deepEqual(fromCsv(polls.map(toCsv).join('')), polls);
});
