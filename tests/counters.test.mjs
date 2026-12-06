import { test } from 'node:test';
import assert from 'node:assert/strict';
import { METRICS, MAX_ADD, athensDay, validEvent, validAdds, recordCount, recordCounts } from '../worker/src/counters.js';

// A fake COUNTERS binding that remembers what was sent to the Durable Object.
const fakeEnv = (fetchImpl) => {
  const sent = [];
  const env = {
    COUNTERS: {
      idFromName: (name) => name,
      get: () => ({
        fetch: async (url, init) => {
          sent.push(JSON.parse(init.body));
          return fetchImpl ? fetchImpl() : new Response('{"ok":true}');
        },
      }),
    },
  };
  return { env, sent };
};

test('athensDay uses the calendar day in Athens, not UTC', () => {
  // Summer time ends 2026-10-25 01:00 UTC, so 22:30 UTC is 00:30 (UTC+2) on the 26th in Athens.
  assert.equal(athensDay(Date.UTC(2026, 9, 25, 22, 30)), '2026-10-26');
  assert.equal(athensDay(Date.UTC(2026, 9, 25, 12, 0)), '2026-10-25');
  // Winter (UTC+2): 21:59 UTC is still the same day, 22:00 UTC is the next one.
  assert.equal(athensDay(Date.UTC(2026, 0, 15, 21, 59)), '2026-01-15');
  assert.equal(athensDay(Date.UTC(2026, 0, 15, 22, 0)), '2026-01-16');
});

test('validEvent only accepts whitelisted metrics and cities', () => {
  for (const m of METRICS) assert.deepEqual(validEvent(m, 'corfu'), { metric: m, city: 'corfu' });
  assert.deepEqual(validEvent('feedback', undefined), { metric: 'feedback', city: '' });
  assert.deepEqual(validEvent('feedback', null), { metric: 'feedback', city: '' });
  assert.equal(validEvent('feedback', 'athens'), null);
  assert.equal(validEvent('feedback', '__proto__'), null);
  assert.equal(validEvent('visits', 'patra'), null);
  assert.equal(validEvent('../x', 'patra'), null);
  assert.equal(validEvent(undefined, 'patra'), null);
});

test('recordCount sends today (Athens), the metric and the city, and nothing else', async () => {
  const { env, sent } = fakeEnv();
  await recordCount(env, 'feedback', 'patra', Date.UTC(2026, 9, 25, 12, 0));
  assert.deepEqual(sent, [{ day: '2026-10-25', metric: 'feedback', city: 'patra' }]);
});

test('recordCount drops events that are not on the whitelist', async () => {
  const { env, sent } = fakeEnv();
  await recordCount(env, 'feedback', 'athens');
  await recordCount(env, 'visits', 'patra');
  assert.deepEqual(sent, []);
});

test('recordCount never throws: missing binding or failing Durable Object', async () => {
  await recordCount({}, 'feedback', 'patra');
  const { env } = fakeEnv(() => { throw new Error('boom'); });
  await assert.doesNotReject(() => recordCount(env, 'feedback', 'patra'));
});

// TEL-396: the worker's own data-quality metrics.
test('the four data-quality metrics are on the whitelist', () => {
  for (const m of ['upstream', 'upstream_fail', 'live_arr', 'sched_arr']) assert.ok(METRICS.includes(m), m);
});

test('validAdds keeps the non-zero amounts and refuses bad ones', () => {
  assert.deepEqual(validAdds('corfu', { upstream: 1, live_arr: 0, sched_arr: 4 }), [
    { metric: 'upstream', city: 'corfu', n: 1 },
    { metric: 'sched_arr', city: 'corfu', n: 4 },
  ]);
  assert.deepEqual(validAdds('patra', {}), []);
  for (const bad of [{ upstream: -1 }, { upstream: 1.5 }, { upstream: '2' }, { upstream: MAX_ADD + 1 }, { nope: 1 }, null, [1]]) {
    assert.equal(validAdds('patra', bad), null, JSON.stringify(bad));
  }
  assert.equal(validAdds('athens', { upstream: 1 }), null);
});

test('recordCounts sends ONE request with today, the city and every non-zero amount', async () => {
  const { env, sent } = fakeEnv();
  await recordCounts(env, 'patra', { upstream: 1, live_arr: 7, sched_arr: 0 }, Date.UTC(2026, 10, 30, 12, 0));
  assert.deepEqual(sent, [{ day: '2026-11-30', city: 'patra', adds: { upstream: 1, live_arr: 7 } }]);
});

test('recordCounts sends nothing when every amount is zero or something is not allowed', async () => {
  const { env, sent } = fakeEnv();
  await recordCounts(env, 'patra', { live_arr: 0, sched_arr: 0 });
  await recordCounts(env, 'athens', { upstream: 1 });
  await recordCounts(env, 'patra', { upstream: 1, stopCode: 1011 });
  assert.deepEqual(sent, []);
});

test('recordCounts never throws: missing binding or failing Durable Object', async () => {
  await recordCounts({}, 'patra', { upstream: 1 });
  const { env } = fakeEnv(() => { throw new Error('boom'); });
  await assert.doesNotReject(() => recordCounts(env, 'patra', { upstream: 1 }));
});
