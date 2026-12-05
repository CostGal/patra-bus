// TEL-25: the maths and the message of scripts/cf-usage.mjs (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { METRICS, windows, summarize, line, message, DAYS } from '../scripts/cf-usage.mjs';

const m = (id) => METRICS.find((x) => x.id === id);

test('windows cover the last 30 full UTC days, at most 7 days each, without gaps', () => {
  const w = windows(new Date('2026-12-01T06:17:00Z'));
  assert.equal(w[0][0], '2026-11-01');
  assert.equal(w.at(-1)[1], '2026-11-30');
  let days = 0;
  for (const [f, t] of w) {
    const n = (Date.parse(t) - Date.parse(f)) / 864e5 + 1;
    assert.ok(n >= 1 && n <= 7);
    days += n;
  }
  assert.equal(days, DAYS);
});

test('worst day adds production and staging; staging share and levels', () => {
  const rows = [
    { sum: { requests: 50_000 }, dimensions: { date: '2026-11-03', scriptName: 'patra-bus' } },
    { sum: { requests: 25_000 }, dimensions: { date: '2026-11-03', scriptName: 'patra-bus-staging' } },
    { sum: { requests: 10_000 }, dimensions: { date: '2026-11-04', scriptName: 'patra-bus' } },
  ];
  const s = summarize(m('workers'), rows);
  assert.equal(s.worst, 75_000);
  assert.equal(s.worstDay, '2026-11-03');
  assert.equal(s.level, 'warn');
  assert.equal(Math.round(s.staging * 100), 29);
  assert.match(line(m('workers'), s), /^🟡 .*75\.000 από 100\.000 \(75%\) στις 3\/11 .*staging 29%/);
});

test('KV metrics pick their own action type', () => {
  const rows = [
    { sum: { requests: 950 }, dimensions: { date: '2026-11-05', actionType: 'write' } },
    { sum: { requests: 900 }, dimensions: { date: '2026-11-05', actionType: 'read' } },
  ];
  assert.equal(summarize(m('kv_write'), rows).level, 'bad');
  assert.equal(summarize(m('kv_read'), rows).level, 'ok');
  assert.equal(summarize(m('kv_list'), rows).worst, 0);
});

test('Durable Objects duration: microseconds to GB-s at 128 MB', () => {
  const rows = [{ sum: { activeTime: 8_000_000 }, dimensions: { date: '2026-11-05', scriptName: 'patra-bus' } }];
  assert.equal(summarize(m('do_gbs'), rows).worst, 1);
});

test('message: one line per metric, an unreadable metric says so, header follows the worst level', () => {
  const w = windows(new Date('2026-12-01T06:17:00Z'));
  const ok = summarize(m('workers'), []);
  const results = Object.fromEntries(METRICS.map((x) => [x.id, ok]));
  results.do_gbs = { error: 'unknown field' };
  const text = message(results, w);
  assert.equal(text.split('\n').length, METRICS.length + 2);
  assert.match(text, /^📊 .*1\/11–30\/11/);
  assert.match(text, /⚪ Durable Objects διάρκεια \(GB-s\): δεν διαβάστηκε \(unknown field\)/);
  results.kv_write = { ...ok, level: 'bad' };
  assert.match(message(results, w), /^🔴/);
});
