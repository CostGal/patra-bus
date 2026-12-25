// The operator's timetable (TEL-174, «Φύγε στις» / «Φτάσε ως»): which service runs on a day, and the trips of a chosen
// time. Pure: no network, no storage, no imports; js/data.js loads web/data/timetable.json (built by
// scripts/build-timetable.mjs) and js/app.js hands in planTrips and retime of js/trip.js.
// The file has departures from the FIRST stop of each route only. A time at any other stop is that departure plus the
// ride (legSec), so it is an estimate: isAtTerminus() tells the screen which one it is.
// Days are 'YYYY-MM-DD' and minutes count from midnight in Athens; a trip after midnight is 1440 or more, of the day before.

const MIN = 60000;
export const ARRIVE_MARGIN_MS = 5 * MIN; // «Φτάσε ως»: a trip that arrives later than this before the time is too tight
const HORIZON_MS = 180 * MIN;            // buses are looked for up to 3 hours from the chosen time
const BACK_MIN = [30, 60, 90, 120, 180]; // «Φτάσε ως»: the plan is asked from these many minutes earlier
const SPREAD_MS = 45 * MIN;              // «Φτάσε ως»: an option that leaves this much before the latest one is no help
const LATER_MS = 60 * MIN;               // «Φύγε στις»: nor one that arrives this much after the first
const LEG_FALLBACK_SEC = 90;             // as js/trip.js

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
function tripsOf(tt, ymd) {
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

// The timetable as the live answer of a stop (js/trip.js reads it the same way), for the buses that pass there between
// fromMs and toMs. `d` comes from dataAt(). Nothing in it is live.
export function boardAt(d, tt, fromMs, toMs) {
  const { ymd } = wallOf(fromMs);
  const days = [addDays(ymd, -1), ymd, addDays(ymd, 1)].map((x) => ({ zero: x, trips: tripsOf(tt, x) }));
  return async (code) => {
    const vehicles = [];
    for (const r of d.routesByStop.get(String(code)) || []) {
      const i = r.stops.indexOf(String(code));
      let ride = 0;
      for (let k = 0; k < i; k++) ride += r.legSec?.[k] ?? LEG_FALLBACK_SEC;
      for (const { zero, trips } of days) {
        for (const m of trips.get(r.code) || []) {
          const at = msOf(zero, m) + ride * 1000;
          if (at >= fromMs && at <= toMs) vehicles.push({ routeCode: r.code, lineCode: r.lineCode, etaSec: (at - fromMs) / 1000, live: false, vehicleCode: null });
        }
      }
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

// «Φτάσε ως»: the same trip with the latest bus that still arrives by `limit`; null when no listed bus does.
export function latestBy(it, limit, retime) {
  if (it.kind === 'walk') {
    const leaveAt = limit - walkSec(it) * 1000;
    return { ...it, leaveAt, arriveAt: limit, legs: [{ ...it.legs[0], startAt: leaveAt, endAt: limit }] };
  }
  const deps = it.legs.find((l) => l.kind === 'bus').departures;
  for (let i = deps.length - 1; i >= 0; i--) {
    if (deps[i].departAt >= limit) continue;
    const now = deps[i].departAt - (it.legs[0].seconds + it.bufferSec) * 1000;
    const x = retime(structuredClone(it), now, null);
    if (x.arriveAt != null && x.arriveAt <= limit) return x;
  }
  return null;
}

// Trips for a chosen time. when = { mode: 'leave' | 'arrive', at: ms }; the rest are planTrips' own arguments.
// → planTrips' result and `service` (serviceOf the day). A result without any bus has reason 'no-service' (the day has
// none) or 'no-bus' (none around that time); a near walk still comes through.
export async function planAt({ planTrips, retime, farWalkM = 1000 }, data, tt, from, to, when, opts) {
  const { ymd } = wallOf(when.at);
  const service = { ...serviceOf(tt, ymd), ymd };
  const { onUpdate, prefer, ...rest } = opts; // one answer, when it is ready: a chosen time does not hurry
  const ask = (at, until) => {
    const d = dataAt(data, tt, at);
    return planTrips(d, from, to, { ...rest, deps: { ...opts.deps, fetchLive: boardAt(d, tt, at, until) }, now: at });
  };
  const finish = (res, its) => {
    const kept = its.filter((i) => i.arriveAt != null && (i.kind !== 'walk' || walkM(i) <= farWalkM || its.some((x) => x.kind !== 'walk')));
    const bad = ['outside-from', 'outside-to', 'no-board-stops', 'no-alight-stops', 'no-data'].includes(res.reason);
    return { ...res, service, itineraries: kept.slice(0, 3), reason: kept.length ? null : bad ? res.reason : service.use === 'none' ? 'no-service' : 'no-bus' };
  };
  if (when.mode !== 'arrive') {
    const res = await ask(when.at, when.at + HORIZON_MS);
    const first = Math.min(...res.itineraries.map((i) => i.arriveAt ?? Infinity));
    return finish(res, res.itineraries.filter((i) => i.arriveAt <= first + LATER_MS));
  }
  const limit = when.at - ARRIVE_MARGIN_MS;
  const best = new Map(); // id → the trip with its latest bus
  let res = null;
  for (const back of BACK_MIN) {
    res = await ask(when.at - back * MIN, when.at);
    for (const it of res.itineraries) {
      if (best.has(it.id)) continue;
      const x = latestBy(it, limit, retime);
      if (x) best.set(it.id, x);
    }
    if (res.reason?.startsWith('outside')) break;
  }
  // the latest leave first; a trip with more than 1 km on foot after the others (as rankItineraries), or least walking first
  const far = (i) => (walkM(i) > farWalkM ? 1 : 0);
  const less = (a, b) => (opts.lessWalk ? Math.round(walkSec(a) / 60) - Math.round(walkSec(b) / 60) : 0);
  const near = (i) => (i.kind === 'walk' && !far(i) && !opts.lessWalk ? 0 : 1);
  const its = [...best.values()].sort((a, b) => near(a) - near(b) || far(a) - far(b) || less(a, b) || b.leaveAt - a.leaveAt || walkSec(a) - walkSec(b));
  const last = Math.max(...its.map((i) => i.leaveAt));
  return finish(res, its.filter((i) => i.leaveAt >= last - SPREAD_MS));
}
