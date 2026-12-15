// TEL-428: the alert rules of scripts/health-check.mjs (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, readStamp, compareVersions, beaconHeaders, FAILS_TO_ALERT } from '../scripts/health-check.mjs';

const fail = { ok: false, why: 'x' };

test('alerts only after FAILS_TO_ALERT failures in a row, once', () => {
  let state = {};
  const msgs = [];
  for (let i = 0; i < FAILS_TO_ALERT + 2; i++) {
    const r = decide(state, { site: fail }, 1000 * i);
    state = r.state;
    msgs.push(...r.messages);
  }
  assert.equal(msgs.length, 1);
  assert.match(msgs[0], /^🔴/);
});

test('one failure then ok: no message at all', () => {
  const a = decide({}, { worker: fail });
  const b = decide(a.state, { worker: { ok: true } });
  assert.deepEqual([...a.messages, ...b.messages], []);
});

test('recovery after an alert posts once, with the duration', () => {
  let s = decide({}, { site: fail }, 0).state;
  s = decide(s, { site: fail }, 600000).state;
  const r = decide(s, { site: { ok: true } }, 1200000);
  assert.equal(r.messages.length, 1);
  assert.match(r.messages[0], /^🟢.*20 λεπτά/);
  assert.equal(decide(r.state, { site: { ok: true } }).messages.length, 0);
});

test('a skipped check keeps its state and says nothing', () => {
  const s = decide({}, { google: fail }).state;
  const r = decide(s, { google: { skip: true, why: 'no key' } });
  assert.deepEqual(r.messages, []);
  assert.deepEqual(r.state.google, s.google);
});

test('versions: reads the stamp and compares', () => {
  const site = readStamp("export const APP_VERSION = '0.9.2';\nexport const APP_BUILD = 'abcd1234';");
  assert.deepEqual(site, { version: '0.9.2', build: 'abcd1234' });
  assert.equal(compareVersions(site, { app: '0.9.2', build: 'abcd1234' }).ok, true);
  assert.equal(compareVersions(site, { app: '0.9.1', build: 'abcd1234' }).ok, false);
  assert.equal(compareVersions(site, { app: '0.9.2', build: 'ffff0000' }).ok, false);
  assert.equal(compareVersions(site, { app: null }).ok, false);
});

test('TEL-435: beaconHeaders finds NEL / Report-To (rule 4), case-insensitive', () => {
  assert.deepEqual(beaconHeaders(new Headers({ 'Content-Type': 'application/json' })), []);
  assert.deepEqual(beaconHeaders(new Headers({ NEL: '{"report_to":"cf-nel"}', 'Report-To': '{}' })), ['nel', 'report-to']);
  assert.deepEqual(beaconHeaders(new Headers({ nel: '{}' })), ['nel']);
});

// TEL-149: the citybus token per city, from the worker's /health.
test('tokenProblems: every city needs a token with at least an hour left', async () => {
  const { tokenProblems, TOKEN_MIN_LEFT_S } = await import('../scripts/health-check.mjs');
  const now = 1_000_000;
  const ok = { cities: { patra: { tokenExp: now + 40 * 3600 }, corfu: { tokenExp: now + TOKEN_MIN_LEFT_S } } };
  assert.deepEqual(tokenProblems(ok, now), []);
  const bad = tokenProblems({ cities: { patra: { tokenExp: now + 600 }, corfu: { tokenExp: null } } }, now);
  assert.equal(bad.length, 2);
  assert.match(bad[0], /^patra: .* 10 λεπτά$/);
  assert.match(bad[1], /^corfu: δεν υπάρχει κλειδί$/);
  assert.equal(tokenProblems(null, now).length, 1, 'no body is a problem');
  assert.equal(tokenProblems({ cities: {} }, now).length, 1, 'no cities is a problem');
});
