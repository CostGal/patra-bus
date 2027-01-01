// TEL-450: the whole timetable of a line (web/js/line-times.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildIndex } from '../web/js/data.js';
import { msOf } from '../web/js/timetable.js';
import { lineGroups, findLine, linesWithout, dayTabs, departures, nextOf, byHour } from '../web/js/line-times.js';

const read = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
const tt = read('web/data/timetable.json');
const data = buildIndex(read('web/data/stops.json'), read('web/data/lines.json'), read('web/data/routes.json'));
const at = (ymd, hhmm = '12:00') => { const [a, b] = hhmm.split(':').map(Number); return msOf(ymd, a * 60 + b); };
const tabs = (ymd) => { const { today, days } = dayTabs(tt, at(ymd)); return [today, Object.fromEntries(days)]; };

test('every route with times is in exactly one line, under the number the bus shows', () => {
  const listed = lineGroups().flatMap((g) => g.ways.flatMap((w) => w.routes.map((r) => [r, w.code])));
  const timed = new Set(Object.values(tt.services).flatMap((s) => Object.keys(s)));
  assert.equal(new Set(listed.map(([r]) => r)).size, listed.length, 'a route is listed twice');
  assert.deepEqual([...timed].filter((r) => !listed.some(([x]) => x === r)), []);
  for (const [r, code] of listed) {
    assert.ok(timed.has(r), `${r} has no times`);
    assert.equal(data.routeByCode.get(r).lineCode, code, r);
  }
  assert.deepEqual(linesWithout(data), ['118', '502', '607']);
});

test('a line is found by either number', () => {
  assert.deepEqual([findLine('601').group.code, findLine('601').way], ['601', 0]);
  assert.deepEqual([findLine('609').group.code, findLine('609').way], ['601', 1]);
  assert.equal(findLine('118'), null);
});

test('the day behind each tab: today first, special days are never the example of a kind', () => {
  assert.deepEqual(tabs('2026-12-27'), ['sunday', { sunday: '2026-12-27', weekday: '2026-12-28', saturday: '2027-01-09' }]);
  assert.deepEqual(tabs('2026-12-31'), ['saturday', { saturday: '2026-12-31', sunday: '2027-01-03', weekday: '2027-01-04' }]); // Thursday, runs as a Saturday
  assert.deepEqual(tabs('2027-01-01'), ['weekday', { weekday: '2027-01-01', sunday: '2027-01-03', saturday: '2027-01-09' }]); // hardly any bus
  assert.deepEqual(tabs('2027-06-16'), [null, {}]); // past validTo
});

test('departures of a day: in order, variants marked, the last bus of 31/12', () => {
  const [out, back] = findLine('601').group.ways;
  const wd = departures(tt, out, '2027-01-12');
  assert.equal(wd.length, 56); // the operator's table has 56
  assert.deepEqual([wd[0].min, wd.at(-1).min], [335, 1440]);
  assert.ok(wd.every((d, i) => !i || d.min >= wd[i - 1].min));
  assert.deepEqual([...new Set(wd.map((d) => d.v))].sort(), [0, 1, 2]);
  assert.equal(departures(tt, back, '2027-01-12').length, 53);
  assert.ok(departures(tt, out, '2026-12-31').at(-1).min <= 1200);
  assert.deepEqual(departures(tt, out, '2027-01-01').map((d) => d.min), [390, 850, 1330]);
  assert.deepEqual(departures(tt, findLine('602').group.ways[0], '2026-12-28'), []);
});

test('the next departure and the rows by hour', () => {
  const deps = [{ min: 335 }, { min: 600 }, { min: 620 }, { min: 1440 }];
  assert.equal(nextOf(deps, 600).min, 600);
  assert.equal(nextOf(deps, 601).min, 620);
  assert.equal(nextOf([{ min: 335 }], 336), null);
  assert.deepEqual(byHour(deps).map(([hh, l]) => [hh, l.length]), [[5, 1], [10, 2], [24, 1]]);
});
