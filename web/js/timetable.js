// The operator's timetable (TEL-174, «Φύγε στις» / «Φτάσε ως»): which service runs on a day, and the trips of a chosen
// time. Pure: no network, no storage; js/data.js loads web/data/timetable.json (built by scripts/build-timetable.mjs).
// js/trip-search.js finds the trips, js/trip.js makes them itineraries (TEL-509).
// The file has departures from the FIRST stop of each route only. A time at any other stop is that departure plus the
// ride (legSec), so it is an estimate: isAtTerminus() tells the screen which one it is.
// Days are 'YYYY-MM-DD' and minutes count from midnight in Athens; a trip after midnight is 1440 or more, of the day before.

import { inArea } from './geo.js';
import { LIMITS, FAR_WALK_M, buildDirect, buildTransfer, rankItineraries, walkItinerary, whyNoCandidates } from './trip.js';
import { searchTrips, offsetsOf } from './trip-search.js';

const MIN = 60000;
export const ARRIVE_MARGIN_MS = 5 * MIN; // «Φτάσε ως»: a trip that arrives later than this before the time is too tight
const HORIZON_MS = 180 * MIN;            // buses are looked for up to 3 hours from the chosen time
const WALK_DIFF_SEC = 30;                // a street walk this different from the estimate asks for a new search

const wall = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
// { ymd, min } on the clocks of Athens.
export function wallOf(ms) {
  const p = Object.fromEntries(wall.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
export const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
// Athens is 2 or 3 hours ahead of UTC: the first guess is right except when the clocks change that day.
export function msOf(ymd, min) {
  const utc = Date.parse(`${ymd}T00:00:00Z`) + min * MIN;
  const off = (ms) => { const w = wallOf(ms); return Date.parse(`${w.ymd}T00:00:00Z`) + w.min * MIN - ms; };
  return utc - off(utc - off(utc));
}

// The service of a day: { use: 'weekday' | 'holiday' | 'saturday' | 'sunday' | 'none', last?, only?, natural }.
// natural: it is the one everybody expects on that weekday, so the screen does not name it.
export function serviceOf(tt, ymd) {
  const dow = new Date(`${ymd}T12:00:00Z`).getUTCDay();
  const base = dow === 0 ? 'sunday' : dow === 6 ? 'saturday' : 'weekday';
  const sp = tt.special?.[ymd];
  if (sp) return { ...sp, natural: sp.use === base };
  if (base === 'weekday' && ymd >= tt.holiday.from && ymd <= tt.holiday.to) return { use: 'holiday', natural: false };
  return { use: base, natural: true };
}
// Can this day be planned? Not before the file was read, not after the date it is good for.
export const coversDay = (tt, ymd) => !!tt?.services && ymd >= tt.fetchedAt && ymd <= tt.validTo;

// Departures (minutes) of every route on a service day: Map route code → [minutes].
export function tripsOf(tt, ymd) {
  if (!coversDay(tt, ymd)) return new Map();
  const s = serviceOf(tt, ymd);
  const by = s.use === 'none' ? s.only || {} : tt.services[s.use] || {};
  return new Map(Object.entries(by).map(([r, mins]) => [r, s.last ? mins.filter((m) => m <= s.last) : mins]).filter(([, m]) => m.length));
}

// A route whose stored order starts at the wrong end (tt.start) is turned round.
function rightWay(r, tt) {
  const first = tt.start?.[r.code];
  if (!first || r.stops[0] === first) return r;
  const stops = [...r.stops].reverse();
  return { ...r, stops, legSec: [...r.legSec].reverse(), pos: new Map(stops.map((c, i) => [c, i])) };
}

// The app's data with only the routes that run around `ms`, so a line that does not run takes no place in the results.
export function dataAt(data, tt, ms) {
  const { ymd } = wallOf(ms);
  const runs = new Set([...tripsOf(tt, addDays(ymd, -1)).keys(), ...tripsOf(tt, ymd).keys()]);
  const routes = data.routes.filter((r) => runs.has(r.code)).map((r) => rightWay(r, tt));
  const routesByStop = new Map();
  for (const r of routes) for (const c of new Set(r.stops)) (routesByStop.get(c) || routesByStop.set(c, []).get(c)).push(r);
  return { ...data, routes, routeByCode: new Map(routes.map((r) => [r.code, r])), routesByStop };
}

// The buses of the day of `ms`, the day before (after midnight) and the next one: route code → sorted departures (ms) from
// its first stop. `d` comes from dataAt().
export function busesAt(d, tt, ms) {
  const { ymd } = wallOf(ms);
  const out = new Map();
  for (const zero of [addDays(ymd, -1), ymd, addDays(ymd, 1)]) {
    const start = msOf(zero, 0);
    const even = msOf(zero, 1800) === start + 1800 * MIN; // no clock change on the way: no need to ask for each bus
    for (const [r, mins] of tripsOf(tt, zero)) {
      if (!d.routeByCode.has(r)) continue;
      const list = out.get(r) || out.set(r, []).get(r);
      for (const m of mins) list.push(even ? start + m * MIN : msOf(zero, m));
    }
  }
  for (const list of out.values()) list.sort((a, b) => a - b);
  return out;
}

// The timetable as the live answer of a stop (js/trip.js reads it the same way), for the buses that pass there between
// fromMs and toMs. Nothing in it is live.
export function boardAt(d, tt, fromMs, toMs, buses = busesAt(d, tt, fromMs)) {
  return async (code) => {
    const vehicles = [];
    for (const r of new Set(d.routesByStop.get(String(code)))) {
      const list = buses.get(r.code);
      if (!list) continue;
      const off = offsetsOf(r);
      r.stops.forEach((c, i) => {
        if (c !== String(code)) return;
        for (const dep of list) {
          const at = dep + off[i] * 1000;
          if (at >= fromMs && at <= toMs) vehicles.push({ routeCode: r.code, lineCode: r.lineCode, etaSec: (at - fromMs) / 1000, live: false, vehicleCode: null });
        }
      });
    }
    return { fetchedAt: fromMs, vehicles };
  };
}

const NEXT_DAYS = 7;  // how far ahead nextAtStop() looks
const NEXT_LINES = 3; // and how many lines it lists
const PARTIAL = new Set(['606', '701', '702']); // some of their trips match no route of the app (scripts/build-timetable.mjs leaves them out)
const SCHOOL = /ΣΧΟΛΙΚΟ|ΓΥΜΝΑΣΙΟ/; // school trips are not in the timetable and never run at night: not counted as missing

// The next buses of a stop by the timetable (TEL-513): the soonest one of each line, all on the first day that has any.
// → { inDays, ymd, buses: [{ routeCode, lineCode, min, exact }], missing: [line codes] } or null when nothing is known.
// inDays: 0 = today. After midnight the buses of the night before are still «today», and so are those shortly after
// midnight when asked late in the evening. min: minutes of the clock (0–1439); exact: the stop is the terminus, else an
// estimate. missing: lines of the stop we do not have (all) the times of, so nobody says «no more today» there.
export function nextAtStop(data, tt, code, now) {
  if (!tt?.services) return null;
  const { ymd, min: nowMin } = wallOf(now);
  const here = data.routesByStop.get(String(code)) || [];
  const known = new Set(Object.values(tt.services).flatMap((s) => Object.keys(s)));
  const missing = [...new Set(here.filter((r) => PARTIAL.has(r.lineCode) || (!known.has(r.code) && !SCHOOL.test(r.name))).map((r) => r.lineCode))].sort();
  const routes = here.filter((r) => known.has(r.code)).map((r) => {
    const { stops, legSec } = rightWay(r, tt);
    const i = stops.indexOf(String(code));
    let ride = 0;
    for (let k = 0; k < i; k++) ride += legSec?.[k] ?? LEG_FALLBACK_SEC;
    return { r, i, ride: Math.floor(ride / 60), last: i === stops.length - 1 }; // rounded down: better early than missed
  }).filter((x) => !x.last); // the bus ends here: nobody gets on
  const found = []; // { inDays, at, … }; at = minutes from today's midnight
  for (let d = -1; d <= NEXT_DAYS; d++) {
    const trips = tripsOf(tt, addDays(ymd, d));
    for (const { r, i, ride } of routes) {
      const m = (trips.get(r.code) || []).find((x) => d * 1440 + x + ride >= nowMin);
      if (m == null) continue;
      const at = d * 1440 + m + ride;
      found.push({ inDays: d <= 0 ? 0 : Math.floor(at / 1440), at, routeCode: r.code, lineCode: r.lineCode, min: at % 1440, exact: i === 0 });
    }
  }
  if (!found.length) return null;
  found.sort((a, b) => a.at - b.at);
  const { inDays } = found[0];
  const byLine = new Map();
  for (const x of found) if (x.inDays === inDays && !byLine.has(x.lineCode)) byLine.set(x.lineCode, x);
  const buses = [...byLine.values()].slice(0, NEXT_LINES).map(({ at, inDays: _, ...b }) => b);
  return { inDays, ymd: addDays(ymd, inDays), buses, missing };
}

export const isAtTerminus = (leg) => leg?.boardIndex === 0;

const walkSec = (it) => it.legs.reduce((s, l) => s + (l.kind === 'walk' ? l.seconds || 0 : 0), 0);
const walkM = (it) => it.legs.reduce((s, l) => s + (l.kind === 'walk' ? l.meters || 0 : 0), 0);

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
const spotKey = (a, b) => `${a.lat},${a.lng}>${b.lat},${b.lng}`;

// The order of «Φτάσε ως»: a short walk first, a trip with more than 1 km on foot last (as rankItineraries), then the
// latest start by the minute (a change must win 5′, as there), then less walking.
function rankArrive(its, { farWalkM, lessWalk }) {
  const far = (i) => (walkM(i) > farWalkM ? 1 : 0);
  const near = (i) => (i.kind === 'walk' && !far(i) && !lessWalk ? 0 : 1);
  const mins = (i) => Math.round(walkSec(i) / 60);
  const start = (i) => Math.floor((i.leaveAt - (i.rankPenaltySec || 0) * 1000) / MIN);
  return [...its].sort((a, b) => near(a) - near(b) || far(a) - far(b) || (lessWalk ? mins(a) - mins(b) : 0) || start(b) - start(a) || mins(a) - mins(b) || b.leaveAt - a.leaveAt);
}

// Trips for a chosen time. when = { mode: 'leave' | 'arrive', at: ms }; opts are planTrips' own (deps, signal, bufferSec,
// lessWalk) and now (ms): with it no trip starts in the past. Nothing is asked live; onUpdate and prefer are not used: one answer, when it is ready.
// → { itineraries, reason, now, liveTotal, liveFailed, pending } as planTrips, and `service` (serviceOf the day). A result
// without any bus has reason 'no-service' (the day has none) or 'no-bus' (none around that time), or 'too-late'
// when the only ones had to start before `now`; a near walk still comes through.
export async function planAt({ farWalkM = FAR_WALK_M }, data, tt, from, to, when, opts) {
  const { deps, signal, lessWalk = false, bufferSec = LIMITS.bufferSec, now: notBefore = -Infinity } = opts;
  const { ymd } = wallOf(when.at);
  const service = { ...serviceOf(tt, ymd), ymd };
  const res = { itineraries: [], reason: null, now: when.at, liveTotal: 0, liveFailed: 0, pending: 0, service };
  if (!data?.routes?.length) return { ...res, reason: 'no-data' };
  if (!inArea(from)) return { ...res, reason: 'outside-from' };
  if (!inArea(to)) return { ...res, reason: 'outside-to' };
  const stale = () => { if (signal?.aborted) throw abortError(); };

  const arrive = when.mode === 'arrive';
  const limit = arrive ? when.at - ARRIVE_MARGIN_MS : null;
  const d = dataAt(data, tt, when.at), buses = busesAt(d, tt, when.at);
  const board = arrive ? boardAt(d, tt, when.at - HORIZON_MS, when.at, buses) : boardAt(d, tt, when.at, when.at + HORIZON_MS, buses);

  // Walks along the streets, once they are known; until then (and for the change between two stops) the estimate.
  const street = new Map(), guess = new Map();
  const walk = (a, b) => {
    const k = spotKey(a, b);
    return street.get(k) || guess.get(k) || guess.set(k, deps.walkEstimate(a, b)).get(k);
  };
  const find = (since = notBefore) => searchTrips(d, buses, from, to, { mode: when.mode, at: arrive ? limit : when.at, horizonMs: HORIZON_MS, walk, bufferSec, lessWalk, notBefore: since });
  const endsOf = (c) => (c.kind === 'transfer' ? [c.a.board, c.b.alight] : [c.board, c.alight]);

  let trips = find();
  const onFoot = walk(from, to).seconds <= LIMITS.walkOnlyFallbackSec;
  // The street walks of the trips found, the best first; when they differ, the search runs again with them. Twice at
  // most, and never more than maxOsrmLegs requests.
  for (let round = 0; round < 2; round++) {
    const legs = new Map();
    const want = [...trips.flatMap((c) => { const [a, b] = endsOf(c); return [[from, a], [b, to]]; }), ...(onFoot ? [[from, to]] : [])];
    for (const [a, b] of want) if (!street.has(spotKey(a, b)) && street.size + legs.size < LIMITS.maxOsrmLegs) legs.set(spotKey(a, b), [a, b]);
    if (!legs.size) break;
    let moved = false;
    await Promise.all([...legs].map(async ([k, [a, b]]) => {
      const est = walk(a, b);
      const w = await Promise.resolve().then(() => deps.walkRoute(a, b)).catch(() => est);
      street.set(k, w);
      if (Math.abs(w.seconds - est.seconds) > WALK_DIFF_SEC) moved = true;
    }));
    stale();
    if (!moved) break;
    trips = find();
  }

  const build = async (c) => {
    const [a, b] = endsOf(c);
    const base = { walkTo: walk(from, a), walkFrom: walk(b, to), from, to, bufferSec };
    const now = Math.floor(c.leaveAt); // the bus of this trip is the first one you can catch
    if (c.kind !== 'transfer') return buildDirect(c, { ...base, boardRes: await board(a.code), alightRes: null, now });
    const changeWalk = c.x1.code === c.x2.code ? null : walk(c.x1, c.x2);
    return buildTransfer(c, { ...base, boardRes: await board(a.code), changeRes: await board(c.x2.code), changeWalk, now });
  };
  let its = (await Promise.all(trips.map(build))).filter((i) => i.arriveAt != null && (!arrive || i.arriveAt <= limit));
  // two buses of the same line between the same stops are two options: each needs its own id
  its.forEach((it, i) => { if (its.findIndex((x) => x.id === it.id) < i) it.id += `@${wallOf(it.legs[1].departAt).min}`; });

  // On foot, as planTrips: up to 1 km it is offered and buses that do not beat it are noise; farther only when no bus
  // beats it.
  const w = onFoot ? walk(from, to) : null;
  const far = !!w && w.meters > farWalkM;
  const walkAt = w && (arrive ? limit - w.seconds * 1000 : Math.max(when.at, notBefore));
  const walkIt = w && walkAt >= notBefore ? walkItinerary(w, from, to, walkAt) : null;
  const beats = (i) => (arrive ? i.leaveAt > walkIt.leaveAt + MIN : i.arriveAt < walkIt.arriveAt - MIN);
  if (walkIt && !far && !lessWalk) its = its.filter(beats);
  const order = (list) => (arrive ? rankArrive(list, { farWalkM, lessWalk }) : rankItineraries(list, { lessWalk }));
  if (walkIt && !far) its = order([...its, walkIt]);
  else if (walkIt && its.length && !its.some(beats)) its = [...order(its).slice(0, LIMITS.maxResults - 1), walkIt];
  else its = order(its);
  its = its.slice(0, LIMITS.maxResults);
  // would there have been one, had you asked earlier? (a far walk alone is never an answer)
  const tooLate = !its.length && notBefore > -Infinity && ((w && !far) || find(-Infinity).length > 0);
  const why = its.length || trips.length ? null : whyNoCandidates(data, from, to);
  const reason = its.length ? null : tooLate ? 'too-late' : why && why !== 'no-route' ? why : service.use === 'none' ? 'no-service' : 'no-bus';
  return { ...res, itineraries: its, reason };
}
