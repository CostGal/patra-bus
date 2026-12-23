// TEL-488 PR C (TEL-449): the get-off alert («κατέβα»). Pure logic, no network: which stops come before the
// destination, what a registration may hold, and what one bus's sightings mean. The Reminder object (reminder.js)
// asks citybus.gr and sends.
//
// The rule (CLAUDE.md rules 4 and 6, Push): the worker keeps the push subscription with {city, destination stop, route,
// vehicleCode}, once; at most two notifications: when the bus leaves the stop 2 before the destination (N-2) and when
// it leaves the stop 1 before it (N-1). The stops N-2 and N-1 are not stored: they come from the route's stop order
// in web/data (the same files the app reads), every time.
//
// «Left a stop» (Amarildo, 2026-12-16), always from successful answers, and only while the bus is no longer in that
// stop's own list:
//   - it was in that stop's list, close to it, and is then missing from a successful, non-empty answer of that stop;
//     «close» (NEAR_S) guards against a list that only shows the first few buses: a bus seen 10 minutes away that
//     drops out is more likely pushed off the list than arrived; or
//   - it shows up at most AT_NEXT_S from the next stop (N-1 for N-2, the destination for N-1): positive evidence,
//     for a bus alone on the line, whose stop's list is simply empty once it has passed.
// A failed call, a timeout or an empty list (also «no service») is never by itself a sign that it left.
// vehicleCode stays the same from stop to stop (docs/UPSTREAM-API.md, TEL-485). A scheduled bus leaves the list at its
// timetable time, not when it really arrives, so every notification says whether the bus was live (`live`).
import patraRoutes from '../../web/data/routes.json' with { type: 'json' };
import corfuRoutes from '../../web/data/corfu/routes.json' with { type: 'json' };
import { isCity } from '../../web/js/cities.js';
import { validSubscription } from './webpush.js';
import { STOP_RE, ROUTE_RE } from './constants.js';

// One entry per city of web/js/cities.js (a new city adds its routes.json here: docs/MULTI-CITY.md).
const ROUTES = { patra: patraRoutes.routes, corfu: corfuRoutes.routes };

// The two forms seen in TEL-485: the trip form YYYYMMDD_route_mask_HH_MM and a number (19 digits seen; a little
// room either way, so a slightly longer or shorter id is not refused). Always a string.
export const VEHICLE_RE = /^(\d{8}_\d{1,8}_\d{7}_\d{2}_\d{2}|\d{15,20})$/;

export const NEAR_S = 180; // a sighting this close to the stop (seconds) can later count as «left»
export const WATCH_S = 240; // from this close on, check every STEP (20 s), so the «close» sighting is not missed
export const AT_NEXT_S = 60; // this close to the next stop (seconds) means it has left the one before

// Bits of the row's `seen`: seen close to N-2 / N-1, and whether it was live then.
export const NEAR_2 = 1;
export const LIVE_2 = 2;
export const NEAR_1 = 4;
export const LIVE_1 = 8;

// -> {before2, before1} (before2 null when the destination is the route's 2nd stop) or {error: 'route' | 'stop'}.
export function stopsBefore(city, route, dest) {
  const byRoute = Object.hasOwn(ROUTES, city) ? ROUTES[city] : null;
  const r = byRoute && Object.hasOwn(byRoute, route) ? byRoute[route] : null;
  if (!r || !Array.isArray(r.stops)) return { error: 'route' };
  const i = r.stops.indexOf(dest);
  // Not on the route, its first stop (no stop before it), or twice on it (ambiguous; none today).
  if (i < 1 || r.stops.lastIndexOf(dest) !== i) return { error: 'stop' };
  return { before2: i >= 2 ? r.stops[i - 2] : null, before1: r.stops[i - 1] };
}

// POST /api/push/getoff body -> {ok: true, value} or {ok: false, field}.
export function validGetoff(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, field: 'json' };
  const sub = validSubscription(raw.subscription);
  if (!sub) return { ok: false, field: 'subscription' };
  if (!isCity(raw.city)) return { ok: false, field: 'city' };
  if (typeof raw.stop !== 'string' || !STOP_RE.test(raw.stop)) return { ok: false, field: 'stop' };
  if (typeof raw.route !== 'string' || !ROUTE_RE.test(raw.route)) return { ok: false, field: 'route' };
  if (typeof raw.vehicleCode !== 'string' || !VEHICLE_RE.test(raw.vehicleCode)) return { ok: false, field: 'vehicleCode' };
  const pos = stopsBefore(raw.city, raw.route, raw.stop);
  if (pos.error) return { ok: false, field: pos.error };
  return { ok: true, value: { kind: 'getoff', sub, city: raw.city, stop: raw.stop, route: raw.route, vehicle: raw.vehicleCode } };
}

// A successful answer with at least one bus: the only kind in which a missing bus means anything.
const full = (res) => Boolean(res && Array.isArray(res.vehicles) && res.vehicles.length);
const findBus = (res, code) => (res && Array.isArray(res.vehicles) ? res.vehicles.find((v) => v.vehicleCode === code) : undefined);
const remaining = (res, v, now) => v.etaSec - Math.max(0, (now - (res.fetchedAt ?? now)) / 1000);

// Record one sighting in `seen`: NEAR when close, LIVE as the bus is now.
function sight(seen, res, v, now, near, live) {
  if (!v) return seen;
  let s = seen;
  if (remaining(res, v, now) <= NEAR_S) s |= near;
  return v.live ? s | live : s & ~live;
}

// At registration: where is the bus already? `answers` = {a, b, d}: the live answers of N-2, N-1 and the destination
// (null = failed or not asked). -> {sent, seen} to store, or {error: 'too_close'} when the destination is the next
// stop (nothing left to tell). Anything unclear starts from the beginning; the «left» rule decides later.
//   sent 0: both notifications to come; sent 1: only the «next stop» one.
export function startGetoff(pos, vehicle, { a, b, d }, now) {
  let sent = pos.before2 ? 0 : 1;
  let seen = 0;
  const va = pos.before2 ? findBus(a, vehicle) : undefined;
  const vb = findBus(b, vehicle);
  if (va) {
    seen = sight(seen, a, va, now, NEAR_2, LIVE_2);
    seen = sight(seen, b, vb, now, NEAR_1, LIVE_1);
    return { sent, seen };
  }
  // Not in N-2's list and either close to N-1 with N-2's list full, or within a minute of N-1: it is between them
  // (the user got on at N-2 or before).
  if (vb) {
    const left = remaining(b, vb, now);
    if ((left <= NEAR_S && (!pos.before2 || full(a))) || left <= AT_NEXT_S) {
      return { sent: 1, seen: sight(seen, b, vb, now, NEAR_1, LIVE_1) };
    }
    return { sent, seen: sight(seen, b, vb, now, NEAR_1, LIVE_1) };
  }
  // The same one stop on: it is past N-1 already, the destination is next.
  const vd = findBus(d, vehicle);
  if (vd) {
    const left = remaining(d, vd, now);
    if ((left <= NEAR_S && full(b)) || left <= AT_NEXT_S) return { error: 'too_close' };
  }
  return { sent, seen };
}

// Whether the destination's answer is needed this run: only when the bus is not in N-1's list and may be past it.
export const needsDestination = (row, b) => !findBus(b, row.vehicle) && (row.sent >= 1 || Boolean(row.seen & NEAR_1));

// One run for one alert. `answers` = {a, b, d} as above (a only while the first notification is still to come, d only
// when needsDestination()). -> {send?: payload, sent, seen, done, next}. `done`: delete the row once this step is over.
export function decideGetoff(row, pos, { a, b, d }, now, steps) {
  let { sent, seen } = row;
  let leftA = false;
  let leftB = false;
  const vb = findBus(b, row.vehicle);
  const vd = findBus(d, row.vehicle);
  if (sent === 0 && pos.before2) {
    const va = findBus(a, row.vehicle);
    if (va) seen = sight(seen, a, va, now, NEAR_2, LIVE_2);
    else if ((seen & NEAR_2 && full(a)) || (vb && remaining(b, vb, now) <= AT_NEXT_S)) leftA = true;
  }
  if (vb) seen = sight(seen, b, vb, now, NEAR_1, LIVE_1);
  else if ((seen & NEAR_1 && full(b)) || (vd && remaining(d, vd, now) <= AT_NEXT_S)) leftB = true;

  const base = { kind: 'getoff', id: row.id, city: row.city, stop: row.stop, route: row.route };
  // Past N-1: the last notification. If the first never went out, it is not sent late.
  if (leftB) {
    // Live as last seen at N-1; if it was never seen there, as it is now on the way to the destination.
    const live = seen & (NEAR_1 | LIVE_1) || !vd ? Boolean(seen & LIVE_1) : Boolean(vd.live);
    return { send: { ...base, left: 1, live }, sent: 2, seen, done: true };
  }
  if (leftA && sent === 0) {
    const live = seen & (NEAR_2 | LIVE_2) || !vb ? Boolean(seen & LIVE_2) : Boolean(vb.live);
    return { send: { ...base, left: 2, live }, sent: 1, seen, done: false, next: now + steps.step };
  }
  // Next check: by how far the bus is from the stop being watched now.
  const watchRes = sent === 0 && pos.before2 ? a : b;
  const v = findBus(watchRes, row.vehicle);
  const nearBit = sent === 0 && pos.before2 ? NEAR_2 : NEAR_1;
  let next;
  // Not there: soon again after a failed call or once it was close (an empty list may hide it); else in a minute.
  if (!v) next = now + (!watchRes || seen & nearBit ? steps.step : steps.noBus);
  else {
    const left = remaining(watchRes, v, now);
    next = left <= WATCH_S ? now + steps.step : now + Math.min(steps.far, Math.max(steps.step, ((left - WATCH_S) * 1000) / 2));
  }
  return { sent, seen, done: false, next };
}
