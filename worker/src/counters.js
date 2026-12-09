// Anonymous daily counters: "how many times did X happen in city Y on day D". One row per (day, metric, city) holding a
// number. No IP, no device id, no timestamps finer than the day, nothing per user. Metric and city come from the
// whitelists below, so no free text is ever stored. The app's metrics add 1; the worker's own data-quality metrics
// (TEL-396) add an amount, e.g. the number of arrivals in one upstream answer.
// One Durable Object (SQLite) named `global` keeps the table; increments are atomic there, unlike a KV read-modify-write.
import { isCity } from '../../web/js/cities.js';

export const METRICS = ['feedback', 'open', 'install', 'push', 'new_device', 'active_week', 'active_month', 'returned_week', 'upstream', 'upstream_fail', 'live_arr', 'sched_arr'];

// Largest amount one event may add to one row. One live answer holds far fewer arrivals than this.
export const MAX_ADD = 1000;

const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit' });

// Calendar day in Athens as YYYY-MM-DD: the day boundary falls at midnight for the riders, not at 02:00-03:00.
export const athensDay = (now) => DAY_FORMAT.format(now);

// -> { metric, city } (city '' = not tied to a city) or null when the metric or city is not on the whitelist.
export function validEvent(metric, city) {
  if (!METRICS.includes(metric)) return null;
  if (city === undefined || city === null || city === '') return { metric, city: '' };
  return isCity(city) ? { metric, city } : null;
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

export class CountersBase {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sql = state.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS counts (day TEXT NOT NULL, metric TEXT NOT NULL, city TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, metric, city))');
  }

  async fetch(request) {
    if (request.method === 'GET') {
      return json({ rows: this.sql.exec('SELECT day, metric, city, n FROM counts ORDER BY day, metric, city').toArray() });
    }
    if (request.method !== 'POST') return json({ error: 'method' }, 405);
    const body = await request.json();
    // Two shapes: { day, metric, city } adds 1 (older callers); { day, city, adds: { metric: amount } } adds amounts.
    const adds = body?.adds ?? { [body?.metric]: 1 };
    const rows = validAdds(body?.city, adds);
    if (!rows || !/^\d{4}-\d{2}-\d{2}$/.test(body.day)) return json({ error: 'bad_request' }, 400);
    // All rows of one event in one transaction: either every metric is added or none.
    this.state.storage.transactionSync(() => {
      for (const { metric, city, n } of rows) {
        this.sql.exec('INSERT INTO counts (day, metric, city, n) VALUES (?, ?, ?, ?) ON CONFLICT (day, metric, city) DO UPDATE SET n = n + excluded.n', body.day, metric, city, n);
      }
    });
    return json({ ok: true });
  }
}

// { metric: amount } -> [{ metric, city, n }] without the zero amounts, or null when any metric, the city or an amount
// (an integer 0..MAX_ADD) is not allowed. Nothing to add is an empty list, not an error.
export function validAdds(city, adds) {
  if (!adds || typeof adds !== 'object' || Array.isArray(adds)) return null;
  const rows = [];
  for (const [metric, n] of Object.entries(adds)) {
    const e = validEvent(metric, city);
    if (!e || !Number.isInteger(n) || n < 0 || n > MAX_ADD) return null;
    if (n) rows.push({ ...e, n });
  }
  return rows;
}

const stub = (env) => env.COUNTERS.get(env.COUNTERS.idFromName('global'));

// Add 1 to today's counter. Best effort: never throws, so a counting problem can never break the request it rides on.
export async function recordCount(env, metric, city, now = Date.now()) {
  if (!env.COUNTERS) return;
  const e = validEvent(metric, city);
  if (!e) return;
  try {
    await stub(env).fetch('https://counters/', { method: 'POST', body: JSON.stringify({ day: athensDay(now), ...e }) });
  } catch (err) {
    console.error(`counters: ${err.message}`);
  }
}

// Add several amounts to today's counters of one city in ONE Durable Object request (TEL-396), e.g.
// { upstream: 1, live_arr: 7, sched_arr: 3 }. Zero amounts are left out; nothing left means no request at all.
// Best effort, never throws, like recordCount.
export async function recordCounts(env, city, adds, now = Date.now()) {
  if (!env.COUNTERS) return;
  const rows = validAdds(city, adds);
  if (!rows?.length) return;
  const clean = Object.fromEntries(rows.map((r) => [r.metric, r.n]));
  try {
    await stub(env).fetch('https://counters/', { method: 'POST', body: JSON.stringify({ day: athensDay(now), city: rows[0].city, adds: clean }) });
  } catch (err) {
    console.error(`counters: ${err.message}`);
  }
}

// All rows [{ day, metric, city, n }], oldest first.
export async function readCounts(env) {
  const res = await stub(env).fetch('https://counters/');
  return (await res.json()).rows;
}
