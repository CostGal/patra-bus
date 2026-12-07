// TEL-407: the Durable Object classes behind the counters and the delay stats, run for real.
// CountersBase gets a real SQLite (node:sqlite) behind the same `storage.sql.exec(...).toArray()` shape as Cloudflare.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { CountersBase } from '../worker/src/counters.js';
import { StatsBase } from '../worker/src/stats.js';

function sqlStorage() {
  const db = new DatabaseSync(':memory:');
  return {
    db,
    exec(query, ...binds) {
      const stmt = db.prepare(query);
      const rows = /^\s*SELECT/i.test(query) ? stmt.all(...binds).map((r) => ({ ...r })) : (stmt.run(...binds), []);
      return { toArray: () => rows };
    },
  };
}

// The `state.storage` of a SQLite Durable Object: `sql` plus `transactionSync`, which rolls back if the callback throws.
function doStorage(sql = sqlStorage()) {
  return {
    sql,
    transactionSync(fn) {
      sql.db.exec('BEGIN');
      try {
        const out = fn();
        sql.db.exec('COMMIT');
        return out;
      } catch (err) {
        sql.db.exec('ROLLBACK');
        throw err;
      }
    },
  };
}

function kvStorage() {
  const m = new Map();
  return {
    puts: 0,
    get: async (k) => structuredClone(m.get(k)),
    async put(k, v) { this.puts++; m.set(k, structuredClone(v)); },
  };
}

const post = (body) => new Request('https://do/', { method: 'POST', body: JSON.stringify(body) });
const get = () => new Request('https://do/');

test('CountersBase: empty table answers no rows', async () => {
  const c = new CountersBase({ storage: doStorage() }, {});
  assert.deepEqual(await (await c.fetch(get())).json(), { rows: [] });
});

test('CountersBase: each POST adds 1 to its own (day, metric, city) row', async () => {
  const c = new CountersBase({ storage: doStorage() }, {});
  for (const e of [
    { day: '2026-11-25', metric: 'open', city: 'patra' },
    { day: '2026-11-25', metric: 'open', city: 'patra' },
    { day: '2026-11-25', metric: 'open', city: 'corfu' },
    { day: '2026-11-24', metric: 'install', city: '' },
  ]) assert.equal((await c.fetch(post(e))).status, 200);
  assert.deepEqual((await (await c.fetch(get())).json()).rows, [
    { day: '2026-11-24', metric: 'install', city: '', n: 1 },
    { day: '2026-11-25', metric: 'open', city: 'corfu', n: 1 },
    { day: '2026-11-25', metric: 'open', city: 'patra', n: 2 },
  ]);
});

test('CountersBase: the table survives a new instance on the same storage', async () => {
  const sql = sqlStorage();
  await new CountersBase({ storage: doStorage(sql) }, {}).fetch(post({ day: '2026-11-25', metric: 'feedback', city: 'patra' }));
  const rows = (await (await new CountersBase({ storage: doStorage(sql) }, {}).fetch(get())).json()).rows;
  assert.equal(rows.length, 1);
});

for (const [name, body] of [
  ['unknown metric', { day: '2026-11-25', metric: 'clicks', city: 'patra' }],
  ['unknown city', { day: '2026-11-25', metric: 'open', city: 'athens' }],
  ['bad day', { day: '25/11/2026', metric: 'open', city: 'patra' }],
  ['free text as day', { day: "2026-11-25'; DROP TABLE counts; --", metric: 'open', city: 'patra' }],
]) {
  test(`CountersBase: ${name} is refused with 400 and stores nothing`, async () => {
    const c = new CountersBase({ storage: doStorage() }, {});
    const res = await c.fetch(post(body));
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'bad_request' });
    assert.deepEqual((await (await c.fetch(get())).json()).rows, []);
  });
}

// TEL-396: the worker's own metrics add an amount, several metrics in one request.
test('CountersBase: { city, adds } adds each amount to its own row, in one request', async () => {
  const c = new CountersBase({ storage: doStorage() }, {});
  const add = (adds) => c.fetch(post({ day: '2026-11-30', city: 'patra', adds }));
  assert.equal((await add({ upstream: 1, live_arr: 7, sched_arr: 3 })).status, 200);
  assert.equal((await add({ upstream: 1, upstream_fail: 1 })).status, 200);
  assert.equal((await add({ upstream: 1, live_arr: 2, sched_arr: 0 })).status, 200);
  assert.deepEqual((await (await c.fetch(get())).json()).rows, [
    { day: '2026-11-30', metric: 'live_arr', city: 'patra', n: 9 },
    { day: '2026-11-30', metric: 'sched_arr', city: 'patra', n: 3 },
    { day: '2026-11-30', metric: 'upstream', city: 'patra', n: 3 },
    { day: '2026-11-30', metric: 'upstream_fail', city: 'patra', n: 1 },
  ]);
});

for (const [name, adds] of [
  ['a negative amount', { upstream: 1, live_arr: -5 }],
  ['an amount that is not an integer', { upstream: 1, live_arr: 2.5 }],
  ['an amount as text', { upstream: '1' }],
  ['an amount over the cap', { upstream: 1, live_arr: 1001 }],
  ['an unknown metric among good ones', { upstream: 1, stopCode: 1 }],
  ['a list instead of an object', [1, 2]],
]) {
  test(`CountersBase: ${name} is refused with 400 and nothing of that request is stored`, async () => {
    const c = new CountersBase({ storage: doStorage() }, {});
    const res = await c.fetch(post({ day: '2026-11-30', city: 'patra', adds }));
    assert.equal(res.status, 400);
    assert.deepEqual((await (await c.fetch(get())).json()).rows, []);
  });
}

test('CountersBase and StatsBase: other methods get 405', async () => {
  const c = new CountersBase({ storage: doStorage() }, {});
  const s = new StatsBase({ storage: kvStorage() }, {});
  for (const o of [c, s]) {
    const res = await o.fetch(new Request('https://do/', { method: 'DELETE' }));
    assert.equal(res.status, 405);
  }
});

const NOW = Date.now();
const veh = (vehicleCode, live, etaSec) => ({ vehicleCode, live, etaSec });

test('StatsBase: no data yet gives null stats', async () => {
  const s = new StatsBase({ storage: kvStorage() }, {});
  const body = await (await s.fetch(get())).json();
  assert.equal(body.samples, 0);
  assert.equal(body.medianDelaySec, null);
});

test('StatsBase: scheduled then live sighting records one delay and GET shows it', async () => {
  const storage = kvStorage();
  const s = new StatsBase({ storage }, {});
  const r1 = await (await s.fetch(post({ fetchedAt: NOW - 1000000, vehicles: [veh('A', false, 1200)] }))).json();
  assert.deepEqual(r1, { ok: true, recorded: 0 });
  const r2 = await (await s.fetch(post({ fetchedAt: NOW, vehicles: [veh('A', true, 250)] }))).json();
  assert.deepEqual(r2, { ok: true, recorded: 1 });
  const body = await (await s.fetch(get())).json();
  assert.equal(body.samples, 1);
  assert.equal(body.medianDelaySec, 50);
});

test('StatsBase: a POST that changes nothing does not write storage', async () => {
  const storage = kvStorage();
  const s = new StatsBase({ storage }, {});
  await s.fetch(post({ fetchedAt: NOW, vehicles: [] }));
  assert.equal(storage.puts, 0);
});
