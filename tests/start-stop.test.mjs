// TEL-365: which stop a cold start opens. The order is the one Kostas chose; the rule is CLAUDE.md rule 6.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickStartStop, START_NEAR_M, START_FAV_M } from '../web/js/start-stop.js';

const A = { code: '093', lat: 38.2661, lng: 21.7568 };
const B = { code: '1011', lat: 38.2466, lng: 21.7346 };
const stops = [A, B];
const stopByCode = new Map(stops.map((s) => [s.code, s]));
const pick = (o) => pickStartStop({ stops, stopByCode, ...o });
const nearA = { lat: 38.2662, lng: 21.7569, accuracy: 20 };

test('start stop: with no favourite near, the nearest stop wins over a far favourite and a recent; codes stay strings', () => {
  const far = { code: '777', lat: 38.2661 + (START_FAV_M + 500) / 111000, lng: 21.7568 };
  const all = [...stops, far];
  const o = { stops: all, stopByCode: new Map(all.map((s) => [s.code, s])) };
  assert.equal(pickStartStop({ ...o, fix: nearA, favorites: ['777'], recents: ['1011'] }), '093');
});

test('start stop: the nearest favourite within 2 km wins over a nearer stop that is not one (TEL-481)', () => {
  // The fix is on stop 0500 (not a favourite) and ~960 m from the favourite 1011.
  const mid = { lat: 38.2530, lng: 21.7420, accuracy: 20 };
  const C = { code: '0500', lat: 38.2531, lng: 21.7421 };
  const all = [...stops, C];
  const o = { stops: all, stopByCode: new Map(all.map((s) => [s.code, s])) };
  assert.equal(pickStartStop({ ...o, fix: mid, favorites: ['1011'] }), '1011');
  assert.equal(pickStartStop({ ...o, fix: mid, favorites: [] }), '0500', 'no favourite: the nearest stop');
  assert.equal(pick({ fix: nearA, favorites: ['1011', '093'] }), '093', 'nearest of two favourites');
  assert.equal(pick({ fix: { lat: 38.2470, lng: 21.7350, accuracy: 20 }, favorites: ['093', '1011'] }), '1011', 'order does not matter');
});

test('start stop: no fix, the first favourite; no favourite, the last stop opened; nothing, null', () => {
  assert.equal(pick({ favorites: ['1011', '093'], recents: ['093'] }), '1011');
  assert.equal(pick({ recents: ['093', '1011'] }), '093');
  assert.equal(pick({}), null);
});

test('start stop: a fix that says nothing useful falls through to the favourite', () => {
  const far = { lat: 38.2466 + (START_NEAR_M + 3000) / 111000, lng: 21.9, accuracy: 20 }; // in no stop's reach
  assert.equal(pick({ fix: far, favorites: ['1011'] }), '1011');
  assert.equal(pick({ fix: { ...nearA, accuracy: 5000 }, favorites: ['1011'] }), '1011', 'too coarse');
  assert.equal(pick({ fix: { lat: 40.64, lng: 22.94, accuracy: 10 }, favorites: ['1011'] }), '1011', 'outside the city');
});

test('start stop: a saved code the data no longer has is skipped', () => {
  assert.equal(pick({ favorites: ['9999'], recents: ['093'] }), '093');
  assert.equal(pick({ favorites: ['93'] }), null, '93 is not 093');
});
