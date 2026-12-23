// TEL-488 (TEL-449): the Durable Object `Reminder` behind the arrival reminder and the get-off alert (getoff.js).
// CLAUDE.md rules 4 and 6 (Push): one object per city (name = the city id) keeps, per alert, the push subscription
// (endpoint and keys) with {city, stop, route, minutes} (reminder) or {city, destination stop, route, vehicleCode}
// (get-off alert), plus its own progress (next check, sends, sightings). Nothing else: no IP, no device id, no location. A row is
// deleted when its notification is sent, when the user cancels it, when the push service says the subscription is
// gone, or 90 minutes after it was made, whichever comes first. Nothing of it is logged or written to KV or Notion,
// and it is never linked to the counters: the `push` counter only gets +1 per notification sent (day × city).
//
// How it runs: an alarm, only while the city has alerts. Each run asks every stop it needs once, through the
// worker's own live path (`live()`, given by the subclass in index.js: liveBody, the same 15 s cache as the app), and
// runs are at least MIN_GAP_MS apart, so this object never asks one stop more than once per 15 s (CLAUDE.md, citybus.gr).
// An alert whose bus is still far away is checked less often (up to every 5 minutes).
import { isCity } from '../../web/js/cities.js';
import { recordCount } from './counters.js';
import { sendPush, validSubscription, vapidKeys } from './webpush.js';
import { STOP_RE, ROUTE_RE } from './constants.js';
import { stopsBefore, startGetoff, decideGetoff, needsDestination } from './getoff.js';

export const LIFETIME_MS = 90 * 60 * 1000;
export const MIN_GAP_MS = 15 * 1000; // between two runs of one city's object: the citybus.gr floor per stop
export const STEP_MS = 20 * 1000; // the usual next check, like the app's 20 s poll
export const FAR_STEP_MS = 5 * 60 * 1000; // the longest wait when the bus is far away
export const NO_BUS_STEP_MS = 60 * 1000; // no bus of that route in the stop's answer yet
export const MAX_MINUTES = 30;
export const MAX_ALERTS_PER_CITY = 2000;
export const MAX_ALERTS_PER_ENDPOINT = 5;
export const MAX_TRIES = 3; // a push service that keeps failing (not "gone"): give up after this many sends
export const PUSH_TTL_S = 60; // a late «the bus is in 5 minutes» is wrong: the push service drops it after 1 minute
const STEPS = { step: STEP_MS, far: FAR_STEP_MS, noBus: NO_BUS_STEP_MS };

const ID_RE = /^([a-z]{1,12})\.([0-9a-f]{32})$/;

// An alert id: the city (so DELETE finds the right object) and 128 random bits (so nobody can guess someone else's).
export function newAlertId(city) {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${city}.${hex}`;
}

// -> the city of an alert id, or null when the id is not ours.
export function alertCity(id) {
  const m = typeof id === 'string' && ID_RE.exec(id);
  return m && isCity(m[1]) ? m[1] : null;
}

// POST /api/push/reminder body -> {ok: true, value} or {ok: false, field}. Codes stay strings (leading zeros).
export function validReminder(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, field: 'json' };
  const sub = validSubscription(raw.subscription);
  if (!sub) return { ok: false, field: 'subscription' };
  if (!isCity(raw.city)) return { ok: false, field: 'city' };
  if (typeof raw.stop !== 'string' || !STOP_RE.test(raw.stop)) return { ok: false, field: 'stop' };
  if (typeof raw.route !== 'string' || !ROUTE_RE.test(raw.route)) return { ok: false, field: 'route' };
  if (!Number.isInteger(raw.minutes) || raw.minutes < 1 || raw.minutes > MAX_MINUTES) return { ok: false, field: 'minutes' };
  return { ok: true, value: { kind: 'reminder', sub, city: raw.city, stop: raw.stop, route: raw.route, minutes: raw.minutes } };
}

class AlertError extends Error {
  constructor(code, status) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

// Seconds until this vehicle reaches the stop, now: the answer may come from the cache, so age it by its fetchedAt.
const remainingSec = (result, v, now) => v.etaSec - Math.max(0, (now - (result.fetchedAt ?? now)) / 1000);

// What one reminder does with its stop's answer: send now, or check again at `next`. The bus is the first one of
// that route still to come (up to 15 s past, the age of a cached answer), live or scheduled; `live` goes with it.
export function decideReminder(row, result, now) {
  if (!result) return { next: now + STEP_MS };
  const bus = (result.vehicles || []).find((v) => v.routeCode === row.route && remainingSec(result, v, now) >= -15);
  if (!bus) return { next: now + NO_BUS_STEP_MS };
  const left = remainingSec(result, bus, now);
  const target = row.minutes * 60;
  if (left <= target) {
    return {
      send: {
        kind: 'reminder', id: row.id, city: row.city, stop: row.stop, route: row.route, minutes: row.minutes,
        eta: Math.max(0, Math.round(left / 60)), live: Boolean(bus.live),
      },
    };
  }
  // Half the time to the target, at least the usual step, at most 5 minutes: close in on it without missing it.
  return { next: now + Math.min(FAR_STEP_MS, Math.max(STEP_MS, ((left - target) * 1000) / 2)) };
}

export class ReminderBase {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sql = state.storage.sql;
    // For the get-off alert (PR C): vehicle = the bus's vehicleCode, sent = how far it got, seen = at which stops the
    // bus has been seen (bit flags). tries: failed sends.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS alerts (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, city TEXT NOT NULL,
      endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      stop TEXT NOT NULL, route TEXT NOT NULL, minutes INTEGER, vehicle TEXT,
      sent INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL, next INTEGER NOT NULL)`);
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)');
  }

  // The stop's live answer, as the app gets it. Given by the subclass in index.js (liveBody); tests give their own.
  // eslint-disable-next-line no-unused-vars
  async live(city, stop, ctx) {
    throw new Error('live() not provided');
  }

  // live() through a 15 s memo per stop (a failure is remembered too, as in the app's api.js), so this object never
  // asks one stop twice in 15 s, whether for a run or for a registration (TEL-488 PR C). null = failed.
  async ask(city, stop, ctx, now) {
    this.memo ??= new Map();
    for (const [k, m] of this.memo) if (now - m.t >= MIN_GAP_MS) this.memo.delete(k);
    const key = `${city}/${stop}`;
    const hit = this.memo.get(key);
    if (hit) return hit.res;
    const res = await this.live(city, stop, ctx).catch(() => null);
    this.memo.set(key, { t: now, res });
    return res;
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method !== 'POST') return reply({ error: 'method' }, 405);
    const body = await request.json().catch(() => null);
    const now = Date.now();
    if (pathname === '/add') {
      try {
        return reply(await this.add(body, now), 201);
      } catch (err) {
        if (err instanceof AlertError) return reply({ error: err.code }, err.status);
        throw err;
      }
    }
    if (pathname === '/cancel') {
      this.cancel(body?.id);
      await this.schedule(now);
      return reply({ ok: true });
    }
    return reply({ error: 'not_found' }, 404);
  }

  // `a` is a validReminder() or validGetoff() value with its new id. -> {id, expiresAt}
  async add(a, now) {
    if (!a || !alertCity(a.id) || !['reminder', 'getoff'].includes(a.kind)) throw new AlertError('bad_request', 400);
    this.expire(now);
    const [{ n }] = this.sql.exec('SELECT COUNT(*) AS n FROM alerts').toArray();
    if (n >= MAX_ALERTS_PER_CITY) throw new AlertError('push_full', 503);
    const [{ m }] = this.sql.exec('SELECT COUNT(*) AS m FROM alerts WHERE endpoint = ?', a.sub.endpoint).toArray();
    if (m >= MAX_ALERTS_PER_ENDPOINT) throw new AlertError('too_many', 429);
    let sent = 0;
    let seen = 0;
    if (a.kind === 'getoff') {
      // Where is the bus already (the user may get on 1 or 2 stops before the destination)? N-2, N-1, then the
      // destination only if it is in neither.
      const pos = stopsBefore(a.city, a.route, a.stop);
      if (pos.error) throw new AlertError('bad_request', 400);
      const pending = [];
      const ctx = { waitUntil: (p) => { pending.push(p); } };
      const answers = { a: null, b: null, d: null };
      if (pos.before2) answers.a = await this.ask(a.city, pos.before2, ctx, now);
      answers.b = await this.ask(a.city, pos.before1, ctx, now);
      const inList = (res) => res?.vehicles?.some((v) => v.vehicleCode === a.vehicle);
      if (!inList(answers.a) && !inList(answers.b)) answers.d = await this.ask(a.city, a.stop, ctx, now);
      await Promise.allSettled(pending);
      const start = startGetoff(pos, a.vehicle, answers, now);
      if (start.error) throw new AlertError(start.error, 409);
      ({ sent, seen } = start);
    }
    this.sql.exec(
      'INSERT INTO alerts (id, kind, city, endpoint, p256dh, auth, stop, route, minutes, vehicle, sent, seen, created, next) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      a.id, a.kind, a.city, a.sub.endpoint, a.sub.keys.p256dh, a.sub.keys.auth, a.stop, a.route, a.minutes ?? null, a.vehicle ?? null, sent, seen, now, now,
    );
    await this.schedule(now);
    return { id: a.id, expiresAt: now + LIFETIME_MS };
  }

  cancel(id) {
    if (typeof id === 'string') this.sql.exec('DELETE FROM alerts WHERE id = ?', id);
  }

  expire(now) {
    this.sql.exec('DELETE FROM alerts WHERE created <= ?', now - LIFETIME_MS);
  }

  lastRun() {
    return this.sql.exec("SELECT v FROM meta WHERE k = 'lastRun'").toArray()[0]?.v ?? 0;
  }

  // The alarm goes to the earliest `next`, never sooner than MIN_GAP_MS after the last run, and never later than the
  // moment the oldest alert turns 90 minutes old, so it is deleted on time. No alerts: no alarm.
  async schedule(now) {
    const [{ t, born }] = this.sql.exec('SELECT MIN(next) AS t, MIN(created) AS born FROM alerts').toArray();
    if (t === null || t === undefined) {
      await this.state.storage.deleteAlarm();
      return;
    }
    const check = Math.max(t, this.lastRun() + MIN_GAP_MS, now);
    await this.state.storage.setAlarm(Math.max(now, Math.min(check, born + LIFETIME_MS)));
  }

  async alarm() {
    const now = Date.now();
    try {
      await this.run(now);
    } catch (err) {
      // Never rethrow: Cloudflare retries a failed alarm within seconds, which would break the 15 s floor.
      console.error(`reminder: run failed: ${err?.name || 'Error'}`);
    }
    try {
      await this.schedule(Date.now());
    } catch (err) {
      console.error(`reminder: schedule failed: ${err?.name || 'Error'}`);
    }
  }

  async run(now) {
    this.expire(now); // always, also on a run too soon to ask citybus.gr
    if (now - this.lastRun() < MIN_GAP_MS) return; // too soon: schedule() puts the alarm back after the gap
    this.sql.exec("INSERT INTO meta (k, v) VALUES ('lastRun', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", now);
    const due = this.sql.exec('SELECT * FROM alerts WHERE next <= ? ORDER BY next', now).toArray();
    if (!due.length) return;

    // Each stop once per run (ask() keeps a 15 s memo), whatever number of alerts need it.
    const pending = [];
    const ctx = { waitUntil: (p) => { pending.push(p); } };
    let keys;
    const send = async (row, payload) => {
      keys ??= await vapidKeys(this.env);
      const r = keys && this.env.VAPID_SUBJECT
        ? await sendPush({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, payload, keys, this.env.VAPID_SUBJECT, { ttl: PUSH_TTL_S, now })
        : { ok: false, gone: false };
      if (r.ok) pending.push(recordCount(this.env, 'push', row.city, now));
      return r;
    };
    // Cancelled while this run was waiting for citybus.gr: send nothing.
    const stillThere = (row) => this.sql.exec('SELECT 1 AS x FROM alerts WHERE id = ?', row.id).toArray().length > 0;

    for (const row of due) {
      if (row.kind === 'getoff') {
        await this.runGetoff(row, now, ctx, send, stillThere);
        continue;
      }
      const d = decideReminder(row, await this.ask(row.city, row.stop, ctx, now), now);
      if (!d.send) {
        this.sql.exec('UPDATE alerts SET next = ? WHERE id = ?', d.next, row.id);
        continue;
      }
      if (!stillThere(row)) continue;
      const r = await send(row, d.send);
      if (r.ok || r.gone || row.tries + 1 >= MAX_TRIES) {
        this.sql.exec('DELETE FROM alerts WHERE id = ?', row.id);
      } else {
        this.sql.exec('UPDATE alerts SET tries = tries + 1, next = ? WHERE id = ?', now + STEP_MS, row.id);
      }
    }
    await Promise.allSettled(pending);
  }

  // A get-off alert: N-2 only while its notification is still to come, N-1 always. A send is never retried: by the
  // next run the bus has moved on, so a late «2 stops» or «next stop» would be wrong. 404/410 ends the alert.
  async runGetoff(row, now, ctx, send, stillThere) {
    const pos = stopsBefore(row.city, row.route, row.stop);
    if (pos.error) {
      // The route data changed under it (a new web/data after a deploy): nothing sensible left to do.
      this.sql.exec('DELETE FROM alerts WHERE id = ?', row.id);
      return;
    }
    const a = row.sent === 0 && pos.before2 ? await this.ask(row.city, pos.before2, ctx, now) : null;
    const b = await this.ask(row.city, pos.before1, ctx, now);
    const dest = needsDestination(row, b) ? await this.ask(row.city, row.stop, ctx, now) : null;
    const d = decideGetoff(row, pos, { a, b, d: dest }, now, STEPS);
    if (d.send) {
      if (!stillThere(row)) return;
      const r = await send(row, d.send);
      if (d.done || r.gone) {
        this.sql.exec('DELETE FROM alerts WHERE id = ?', row.id);
        return;
      }
    } else if (d.done) {
      this.sql.exec('DELETE FROM alerts WHERE id = ?', row.id);
      return;
    }
    this.sql.exec('UPDATE alerts SET sent = ?, seen = ?, next = ? WHERE id = ?', d.sent, d.seen, d.next, row.id);
  }
}
