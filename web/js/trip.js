// Trip core (TEL-290, TEL-292): direct and one-transfer bus trips from A to B as plain data, no screen.
// Imports only ./geo.js (guard test).
import { haversine, nearestStops, inArea } from './geo.js';

// How planTrips chooses: 1) the trips that are possible on the map, with every stop in reach; 2) up to 3 stops asked, those
// that tell most about them; 3) one listed bus gives its time at every stop of its route (knownBuses), so the trips that
// can really be made now come out of a search over those buses (tripsWith); 4) the other stops asked confirm the best ones.
// With a timetable (TEL-511) the buses of the day are known before anything is asked: the search runs over them first, the
// stops asked are the ones where its best trips are boarded, and the answers correct or remove its buses (withPaper).

// Hard limits of one plan; each one is enforced by a test in tests/trip.test.mjs.
export const LIMITS = {
  maxResults: 3, maxLiveStops: 5, maxOsrmLegs: 6,
  liveWaitMs: 4000,        // with a timetable, a round of live questions waits this long
  firstLiveStops: 3,       // of maxLiveStops, asked in the first round (the rest go where the first answers point)
  boardRadius: 800, alightRadius: 800, farRadius: 1500, // metres, straight line
  bufferSec: 120,          // spare time before the bus: fixed for the beta (docs/DECISIONS.md, 2026-11-12)
  lowConfidence: 0.7,      // routes.json stop order below this is shown as "estimated"
  walkOnlyFallbackSec: 2700, // a walk-only trip is never longer than this
  // transfers (TEL-292): change stops ≤ transferWalkM apart, ≤ maxTransfers shown (inside maxResults)
  transferWalkM: 300, maxTransfers: 2,
  waitEstSec: 300,         // wait assumed at the change while ranking candidates (no live data yet); never shown
};
const XFER_MARGIN_SEC = 60;       // minimum slack between reaching the change stop and bus B leaving
const LATE_SEC = 120;             // … and this much more when bus A is only scheduled: those run late more than early
// Spare seconds between getting off bus A and being able to take bus B, without the walk. driftSec: how much the ride of A
// may be off. The one rule for every trip with a change: connect() here and js/trip-search.js, or the card would show
// another bus than the one found.
// lateSec, for «now»: LATE_SEC when A is only scheduled, see lateFor(). 0 for a chosen time.
export const changeMarginSec = (driftSec, lateSec = 0) => XFER_MARGIN_SEC + lateSec + driftSec;
// Scheduled buses run late more than early. When B is one of the timetable too, it is late as often as A: nothing extra.
const lateFor = (a, b) => (a.live || (b.paper && !b.live) ? 0 : LATE_SEC);
const XFER_PENALTY_SEC = 300;     // ranking handicap of a transfer (+5′), so a direct bus wins ties
const XFER_EST_PENALTY_SEC = 300; // +5′ more when the wait at the change is estimated
const HIDE_SEC = 300;             // a transfer with a known wait is hidden when a direct bus arrives ≤ 5′ after it
const HIDE_EST_SEC = 600;         // … ≤ 10′ after it when the wait is an estimated range
const MIN_GAP_SEC = 120;          // smallest headway believed from two listed buses
const FAR_WALK_SEC = 1000 / 1.3;  // FAR_WALK_M at the usual pace
const FAR_PENALTY_SEC = 1800;     // choosing trips: over 1 km on foot only when nothing else is near it in time
const farCost = (walkSec) => (walkSec > FAR_WALK_SEC ? FAR_PENALTY_SEC : 0);
const WALK_WEIGHT = 0.2;          // … a minute on foot costs 12″ more than one on the bus
const TIGHT_PENALTY_SEC = 600;    // … a bus that needs a run
const NOT_LIVE_SEC = 120;         // … a first bus that is only scheduled
const MISS_WEIGHT = 0.7;          // … a change that may be missed: this part of the wait for the next bus
const EARLY_WEIGHT = 0.3;         // … or that may catch an earlier bus than the one shown
const LIVE_SPREAD_SEC = 40, PAPER_SPREAD_SEC = 130; // how far from its time a live and a scheduled bus really pass
const LONG_WAIT_SEC = 480;        // a wrong guess about the change matters when the buses are this far apart
const UNSEEN_DOUBT = 0.06;        // a bus that no stop lists yet may not run
const MAX_DOUBT = 0.05;           // a change with more doubt than this is only ever the first option …
const SHOWN_DOUBT = 0.15;         // … or stays while it is on screen
const STAY_SEC = 60;              // … and a trip on screen keeps its place until another one is this much better
const MAX_BUSES = 3;              // buses of one route worth looking at
const LISTED_MS = 20 * 60000;     // a stop that answers lists at least the buses due this soon
const SAME_BUS_MS = 180000;       // two rows of a route this close, without a common code, are one bus
const VIEW_SEC = 4500;            // how far ahead a stop's answer looks
const GUESS_SEC = 600, KNOWN_SEC = 420; // how fast a slower trip loses weight when choosing what to ask
const SOON_MS = 90 * 60000;       // «now», with a timetable: the first bus leaves within this; a later one is the «next bus»
const SECOND_MS = 180 * 60000;    // … and the second bus passes its first stop within this
const LATER_MS = 60 * 60000;      // … and a trip that arrives this much after the best one is no help
const NIGHT_MS = 4 * 3600000;     // the buses after midnight still belong to the day before
const PAPER_SEC = 60;             // choosing trips: a boarding time that no stop confirmed
const TWIN_SEC = 600;             // a listed bus and a trip of the timetable this close are the same bus
const MEAN_DELAY_SEC = 150;       // … a live one runs about this late
const EARLY_MS = 120000;          // a bus due this soon may have left early: a stop that does not list it proves nothing
const TERMINUS_MS = 25 * 60000;   // the first stop lists only the next one or two departures, about this far ahead
const UNKNOWN_WEIGHT = 0.3;       // round 2: a line not seen yet, against confirming a trip already found
const MIN_VIEW = 0.2;             // a stop that shows less of a route than this says nothing about it
const CHANGE_WEIGHT = 0.3, END_WEIGHT = 0.02; // … and a listed time at the change, or where the rider gets off
const MAX_GUESSES = 40;           // trips on the map (direct, and with a change) that decide round 1
const LESS_WALK_X = 3;            // «Λιγότερο περπάτημα»: a minute on foot costs as three on the bus when picking stops
export const driftOf = (sec) => Math.min(120, sec * 0.1); // how much an estimated ride may be off
const LEG_FALLBACK_SEC = 90; // bus seconds per stop when legSec is missing
const MAX_STALE_SEC = 20;    // a bus due "now" stays listed for a few seconds
const estWalkSec = (a, b) => (haversine(a, b) * 1.3) / 1.3; // straight ×1.3 at 1.3 m/s
const ROW_SOURCES = new Set(['live', 'scheduled']);

// Stop-order confidence of a route, 0..1. Missing or broken counts as 0 (estimated).
export const confOf = (route) => (Number.isFinite(route?.confidence) ? Math.min(1, Math.max(0, route.confidence)) : 0);

// ---------------------------------------------------------------- candidates

const posCache = new WeakMap();
// code → ascending indexes in route.stops (loop routes visit a stop twice).
export function positions(route) {
  let m = posCache.get(route);
  if (!m) {
    m = new Map();
    route.stops.forEach((c, i) => (m.get(c) || m.set(c, []).get(c)).push(i));
    posCache.set(route, m);
  }
  return m;
}

const offCache = new WeakMap();
// Seconds from the first stop of the route to each of its stops.
export function offsetsOf(route) {
  let o = offCache.get(route);
  if (!o) {
    o = [0];
    for (let i = 1; i < route.stops.length; i++) o.push(o[i - 1] + (route.legSec?.[i - 1] ?? LEG_FALLBACK_SEC));
    offCache.set(route, o);
  }
  return o;
}

const legOf = (data, route, bi, ai) => ({
  route, board: data.stopByCode.get(route.stops[bi]), alight: data.stopByCode.get(route.stops[ai]), bi, ai, nStops: ai - bi,
  rideEst: offsetsOf(route)[ai] - offsetsOf(route)[bi],
});

const aroundCache = new WeakMap();
// Stops within `meters` of a stop, itself first; kept per data, because the same stops are asked again and again.
function stopsAround(data, stop, meters) {
  let m = aroundCache.get(data.stops);
  if (!m || m.meters !== meters) aroundCache.set(data.stops, m = { meters, by: new Map() });
  if (!m.by.has(stop.code)) m.by.set(stop.code, nearestStops(data.stops, stop, { limit: Infinity, maxMeters: meters }));
  return m.by.get(stop.code);
}

// Best (board, alight) pair per route, pruned with straight-line walking estimates.
// A pair is valid only if the board stop comes before the alight stop in the route's order.
export function candidateTrips(data, from, to, opts = {}) {
  const o = { ...LIMITS, ...opts };
  const walk = o.walkEst || estWalkSec;
  const boards = nearestStops(data.stops, from, { limit: Infinity, maxMeters: o.boardRadius });
  const alights = nearestStops(data.stops, to, { limit: Infinity, maxMeters: o.alightRadius });
  if (!boards.length || !alights.length) return [];
  const direct = walk(from, to);
  const wTo = new Map(boards.map(({ stop }) => [stop.code, walk(from, stop)]));
  const wFrom = new Map(alights.map(({ stop }) => [stop.code, walk(stop, to)]));
  const routes = new Set(boards.flatMap(({ stop }) => data.routesByStop.get(stop.code) || []));
  const weight = o.lessWalk ? LESS_WALK_X : 1 + WALK_WEIGHT;
  const out = [];
  for (const route of routes) {
    const off = offsetsOf(route);
    let best = null, soon = -1, near = -1; // boarding stops so far: the soonest all in all, and the one with the shorter walk
    route.stops.forEach((code, ai) => {
      const walkFromEst = wFrom.get(code);
      if (walkFromEst !== undefined && soon >= 0) {
        for (const bi of soon === near ? [soon] : [soon, near]) {
          const walkToEst = wTo.get(route.stops[bi]), walkSec = walkToEst + walkFromEst;
          if (walkSec >= direct) continue; // walking straight there is no worse
          const cost = walkSec * weight + off[ai] - off[bi] + farCost(walkSec);
          if (!best || cost < best.cost) best = { bi, ai, walkToEst, walkFromEst, cost };
        }
      }
      const w = wTo.get(code);
      if (w === undefined) return;
      if (soon < 0 || w * weight - off[ai] < wTo.get(route.stops[soon]) * weight - off[soon]) soon = ai;
      if (near < 0 || w < wTo.get(route.stops[near])) near = ai;
    });
    if (best) out.push({ ...legOf(data, route, best.bi, best.ai), ...best, confidence: confOf(route) });
  }
  return out.sort((a, b) => a.cost - b.cost);
}

// The first few that differ: one per line, and boarded at no more than `maxStops` stops not in `used`.
export function shortlist(cands, used = new Set(), maxStops = LIMITS.maxLiveStops) {
  const codes = new Set(used), lines = new Set();
  return cands.filter((c) => {
    if (lines.size >= LIMITS.maxResults || lines.has(c.route.lineCode) || (!codes.has(c.board.code) && codes.size >= maxStops)) return false;
    codes.add(c.board.code); lines.add(c.route.lineCode);
    return true;
  });
}

// ---------------------------------------------------------------- transfer candidates

// Two-bus trips: bus A board → x1, walk x1 → x2 (≤ transferWalkM, none when same stop), bus B x2 → alight.
// Joins "stops after a board stop" with "stops before an alight stop" on the same or a nearby stop.
// Routes that alone link the two ends are skipped (that is a direct trip). One option per pair of routes, cheapest
// first; low-confidence routes cost extra. Estimate only: the real wait comes from live data later.
export function transferCandidates(data, from, to, opts = {}) {
  const o = { ...LIMITS, ...opts };
  const walk = o.walkEst || estWalkSec;
  const boards = nearestStops(data.stops, from, { limit: Infinity, maxMeters: o.boardRadius });
  const alights = nearestStops(data.stops, to, { limit: Infinity, maxMeters: o.alightRadius });
  if (!boards.length || !alights.length) return [];
  const direct = walk(from, to);
  const wTo = new Map(boards.map(({ stop }) => [stop.code, walk(from, stop)]));
  const wFrom = new Map(alights.map(({ stop }) => [stop.code, walk(stop, to)]));
  // routes that do the whole trip with little walking: no change is needed with them
  const alone = new Set((opts.directs || candidateTrips(data, from, to, opts)).filter((c) => c.walkToEst + c.walkFromEst <= FAR_WALK_SEC).map((c) => c.route.code));
  const add = (map, code, e) => { if (map.has(code)) map.get(code).push(e); else map.set(code, [e]); };
  const routesAt = (list) => new Set(list.flatMap(({ stop }) => data.routesByStop.get(stop.code) || []).filter((r) => !alone.has(r.code)));
  const fwd = new Map(); // stop code → [{ route, bi, xi, rideEst, walkToEst }]: per route, boarded where it gets there soonest
  for (const route of routesAt(boards)) {
    const off = offsetsOf(route);
    let bi = -1, top = Infinity;
    route.stops.forEach((code, xi) => {
      const rideEst = off[xi] - off[bi], walkToEst = wTo.get(route.stops[bi]);
      if (bi >= 0 && walkToEst + rideEst < direct && data.stopByCode.has(code)) add(fwd, code, { route, bi, xi, rideEst, walkToEst });
      const w = wTo.get(code);
      if (w - off[xi] < top) { top = w - off[xi]; bi = xi; }
    });
  }
  const bwd = new Map(); // stop code → [{ route, ai, xj, rideEst, walkFromEst }]
  for (const route of routesAt(alights)) {
    const off = offsetsOf(route);
    let ai = -1, top = Infinity;
    for (let xj = route.stops.length - 1; xj >= 0; xj--) {
      const code = route.stops[xj], rideEst = off[ai] - off[xj], walkFromEst = wFrom.get(route.stops[ai]);
      if (ai >= 0 && walkFromEst + rideEst < direct && data.stopByCode.has(code)) add(bwd, code, { route, ai, xj, rideEst, walkFromEst });
      const w = wFrom.get(code);
      if (w + off[xj] < top) { top = w + off[xj]; ai = xj; }
    }
  }
  const best = new Map(); // route A → Map route B → candidate
  for (const [code, fs] of fwd) {
    const x1 = data.stopByCode.get(code);
    for (const { stop: x2, meters } of stopsAround(data, x1, o.transferWalkM)) {
      const bs = bwd.get(x2.code);
      if (!bs) continue;
      const same = x2.code === code;
      const walkXEst = same ? 0 : walk(x1, x2);
      for (const f of fs) {
        for (const b of bs) {
          if (f.route.lineCode === b.route.lineCode || f.route.stops[f.bi] === b.route.stops[b.ai]) continue;
          const base = f.walkToEst + f.rideEst + walkXEst + o.waitEstSec + b.rideEst + b.walkFromEst;
          if (base >= direct) continue; // walking straight there is no worse
          const w = f.walkToEst + walkXEst + b.walkFromEst;
          const cost = base + w * WALK_WEIGHT + farCost(w) + (2 - confOf(f.route) - confOf(b.route)) * 300;
          const row = best.get(f.route) || best.set(f.route, new Map()).get(f.route);
          if (row.get(b.route)?.cost <= cost) continue;
          row.set(b.route, {
            kind: 'transfer', x1, x2, xferMeters: same ? 0 : meters, walkXEst, walkToEst: f.walkToEst, walkFromEst: b.walkFromEst,
            a: legOf(data, f.route, f.bi, f.xi), b: legOf(data, b.route, b.xj, b.ai),
            rideEst: f.rideEst + b.rideEst, minConf: Math.min(confOf(f.route), confOf(b.route)), cost,
          });
        }
      }
    }
  }
  return [...best.values()].flatMap((m) => [...m.values()]).sort((a, b) => a.cost - b.cost);
}

// Greedy shortlist within the shared live-fetch budget; `used` = stop codes already asked for direct trips.
export function shortlistTransfers(tcands, used = new Set(), opts = {}) {
  const o = { ...LIMITS, ...opts };
  const codes = new Set(used), perLine = new Map(), out = [];
  for (const c of tcands) {
    if (out.length >= o.maxTransfers) break;
    const need = new Set([c.a.board.code, c.b.board.code].filter((x) => !codes.has(x)));
    if (codes.size + need.size > o.maxLiveStops || (perLine.get(c.a.route.lineCode) || 0) >= 2) continue;
    need.forEach((x) => codes.add(x));
    perLine.set(c.a.route.lineCode, (perLine.get(c.a.route.lineCode) || 0) + 1);
    out.push(c);
  }
  return out;
}

export const transferId = (c) => `${c.a.route.code}:${c.a.board.code}:${c.x1.code}~${c.b.route.code}:${c.x2.code}:${c.b.alight.code}`;

// ---------------------------------------------------------------- departures

// Vehicles of `route` at one stop, from a LiveResult. Absolute departAt = fetchedAt + etaSec.
// Each entry carries source 'live' | 'scheduled'; coordinates only for a live bus, never 0/0. null → live fetch failed.
export function departuresAt(route, res) {
  if (!res || !Array.isArray(res.vehicles)) return null;
  const byKey = new Map();
  let anon = 0;
  for (const v of res.vehicles) {
    if (String(v.routeCode) !== String(route.code) || !Number.isFinite(v.etaSec)) continue;
    const live = !!v.live;
    const hasPos = live && Number.isFinite(v.lat) && Number.isFinite(v.lng) && !(v.lat === 0 && v.lng === 0);
    const d = {
      vehicleCode: v.vehicleCode != null ? String(v.vehicleCode) : null, live, source: live ? 'live' : 'scheduled',
      etaSec: v.etaSec, fetchedAt: res.fetchedAt, departAt: res.fetchedAt + v.etaSec * 1000,
      lat: hasPos ? v.lat : undefined, lng: hasPos ? v.lng : undefined,
    };
    d.key = d.vehicleCode ? d.vehicleCode : `${live ? 'l' : 's'}:${Math.round(d.departAt / 60000)}:${anon++}`;
    const prev = byKey.get(d.key);
    if (!prev || (live && !prev.live)) byKey.set(d.key, d);
  }
  return [...byKey.values()].sort((a, b) => a.departAt - b.departAt);
}

// Which vehicle to catch. `deps` sorted by departAt.
//  chosen: first vehicle with remaining ≥ walk + buffer (leaveInSec ≥ 0); if none, the first one still
//          reachable by hurrying (leaveInSec < 0, status 'run'). `prefer` (key) keeps a bus you are about to
//          miss on screen instead of jumping to the next one.
//  missed: the soonest vehicle if it can no longer be reached (remaining < walk).
//  next:   the catchable vehicle after `chosen`.
export function chooseDeparture(deps, { walkSec, bufferSec = LIMITS.bufferSec, now = Date.now(), prefer = null } = {}) {
  const list = (deps || []).map((dep) => {
    const remainingSec = (dep.departAt - now) / 1000;
    const slackSec = remainingSec - walkSec;
    return { dep, remainingSec, slackSec, leaveInSec: slackSec - bufferSec };
  }).filter((x) => x.remainingSec > -MAX_STALE_SEC);
  const out = { chosen: null, missed: null, next: null };
  if (!list.length) return out;
  let chosen = list.find((x) => x.slackSec >= bufferSec) || null;
  const sticky = prefer ? list.find((x) => x.dep.key === prefer && x.slackSec >= 0 && x.slackSec < bufferSec) : null;
  if (sticky && (!chosen || sticky.dep.departAt < chosen.dep.departAt)) chosen = sticky;
  if (!chosen) chosen = list.find((x) => x.slackSec >= 0) || null;
  if (list[0].slackSec < 0 && list[0] !== chosen) out.missed = list[0];
  if (chosen) {
    out.chosen = chosen;
    out.next = list.find((x) => x.dep.departAt > chosen.dep.departAt && x.slackSec >= bufferSec) || null;
  }
  return out;
}

// Can the same vehicle take `sec` between two stops that are about estSec apart? If not, it is on another lap.
const isRide = (sec, estSec) => sec >= 30 && sec >= estSec * 0.35 && sec <= estSec * 3 + 180;

// Ride time: the same vehicle listed at both stops gives the exact difference (and confirms direction).
export function rideFor(dep, alightDeps, estSec) {
  if (dep.vehicleCode && alightDeps) {
    const m = alightDeps.find((x) => x.vehicleCode === dep.vehicleCode && !!x.live === !!dep.live); // a scheduled time does not know the delay of a live one
    if (m) {
      const d = (m.departAt - dep.departAt) / 1000;
      if (isRide(d, estSec)) return { rideSec: d, rideSource: 'live-match' };
    }
  }
  return { rideSec: estSec, rideSource: 'estimate' };
}

// ---------------------------------------------------------------- the buses we know of

// Every bus in the live answers, and when it passes each stop of its route: one answer tells about the whole route.
// live: Map stop code → LiveResult. → Map route code → [{ key, live, seen: Map stop index → listed time,
// times: [ms per stop], drift: [s per stop, how much the time may be off] }], in order of time.
// At a stop that was asked the time is the listed one; elsewhere it is that time ± the ride between the two stops.
export function knownBuses(data, live) {
  const out = new Map();
  for (const [code, res] of live) {
    for (const route of data.routesByStop.get(code) || []) {
      const at = positions(route).get(code);
      if (at?.length !== 1) continue; // a loop passes here twice: which pass is it?
      const list = out.get(route.code) || out.set(route.code, []).get(route.code);
      const off = offsetsOf(route);
      const p = at[0];
      // one bus: the same code and a possible ride between the two stops, or no code to go by and about the same time
      const isSame = (b, d, t0) => (d.vehicleCode && b.vehicleCode === d.vehicleCode
        ? [...b.seen].every(([q, t]) => isRide(((d.departAt - t) / 1000) * Math.sign(p - q), Math.abs(off[p] - off[q])))
        : (!d.vehicleCode || !b.vehicleCode || d.live !== b.live) && Math.abs(b.t0 - t0) < SAME_BUS_MS);
      for (const d of departuresAt(route, res) || []) {
        const t0 = d.departAt - off[p] * 1000;
        const same = list.find((b) => !b.seen.has(p) && isSame(b, d, t0));
        if (same) { same.seen.set(p, d.departAt); same.live ||= d.live; if (d.live) same.liveAt.add(p); }
        else list.push({ key: d.key, vehicleCode: d.vehicleCode, live: d.live, t0, seen: new Map([[p, d.departAt]]), liveAt: new Set(d.live ? [p] : []) });
      }
    }
  }
  for (const [code, list] of out) {
    const off = offsetsOf(data.routeByCode.get(code));
    for (const b of list) {
      const seen = [...b.seen];
      b.drift = [];
      b.times = off.map((o, i) => {
        const [p, t] = seen.reduce((x, y) => (Math.abs(y[0] - i) < Math.abs(x[0] - i) ? y : x));
        b.drift.push(driftOf(Math.abs(o - off[p])));
        return t + (o - off[p]) * 1000;
      });
    }
    list.sort((a, b) => a.times[0] - b.times[0]);
  }
  return out;
}

const sameKind = (b, i, to) => !b.liveAt || b.liveAt.has(i) === b.liveAt.has(to);
const rideOf = (b, i, to) => ({ rideSec: (b.times[to] - b.times[i]) / 1000, driftSec: b.drift[to], rideSource: b.seen.has(i) && b.seen.has(to) && sameKind(b, i, to) ? 'live-match' : 'estimate' });

// The rows of a route at its stop i, by time: the listed ones if the stop was asked, and the buses known only from other
// stops, marked 'estimated' (never 'live' or 'scheduled'). null: the stop did not answer and nothing else is known.
// A stop that answered and does not list a bus due soon is right: only a later one (LISTED_MS) is added.
// With `to` (the index where the rider gets off) each row also has the ride of that very bus, as far as the answers tell.
// listedOnly: for the first bus, whose «leave in» must come from a listed time.
// With a timetable (withPaper) a bus that was not seen live is 'scheduled' at every stop, and the first bus may be one that
// the stop did not list: withPaper has already taken out those it should have.
export function rowsAt(buses, route, i, res, now, to, listedOnly = false) {
  const listed = departuresAt(route, res), known = buses.get(route.code) || [];
  for (const d of listed || []) {
    const b = known.find((x) => x.seen.get(i) === d.departAt);
    if (!b) continue;
    Object.assign(d, rideOf(b, i, to), b.paper ? { paper: true, key: b.key } : {}); // its trip in the timetable: the same key at every stop and in every answer
    // a second bus that is late already, and that this stop still lists at its scheduled time
    if (b.paper && b.live && !d.live && !listedOnly) Object.assign(d, { departAt: b.times[i], source: 'estimated' });
  }
  const paper = (b) => b.paper && !b.live;
  const extra = known.filter((b) => !b.seen.has(i) && (listedOnly ? b.paper : true) && (!listed || paper(b) || b.times[i] > now + LISTED_MS))
    .map((b) => ({ key: b.key, vehicleCode: b.vehicleCode, live: false, source: paper(b) ? 'scheduled' : 'estimated', departAt: b.times[i], fetchedAt: paper(b) ? now : null, paper: b.paper, ...rideOf(b, i, to) }));
  return listed || extra.length ? [...(listed || []), ...extra].sort((a, b) => a.departAt - b.departAt) : null;
}

// The timetable for a plan at `now`: { data, buses } or null when there is none for this day.
// tools: { coversDay, wallOf, msOf, dataAt, busesAt } of js/timetable.js, handed in (it imports this file).
//   data: every route, the ones that run today in the direction they really go. trips: Map route code → departures (ms) from
//   the first stop; a route of the file that does not run today has none, a route that is not in the file has no entry. lines: the lines of the file.
export function paperOf(data, tt, tools, now) {
  if (!tt || !tools || !tools.coversDay(tt, tools.wallOf(now).ymd)) return null;
  const day = tools.dataAt(data, tt, now);
  const trips = new Map([...Object.values(tt.services), ...Object.values(tt.special || {}).map((x) => x.only || {})].flatMap((x) => Object.keys(x)).map((c) => [c, []]));
  for (const [code, list] of tools.busesAt(day, tt, now)) trips.set(code, list);
  const lines = new Set(data.routes.filter((r) => trips.has(r.code)).map((r) => r.lineCode));
  const routes = data.routes.map((r) => day.routeByCode.get(r.code) || r);
  if (routes.every((r, i) => r === data.routes[i])) return { data, day, trips, lines };
  const routeByCode = new Map(routes.map((r) => [r.code, r]));
  const routesByStop = new Map([...data.routesByStop].map(([c, list]) => [c, list.map((r) => routeByCode.get(r.code))]));
  return { data: { ...data, routes, routeByCode, routesByStop }, day, trips, lines };
}

// The first later trip of the day: { at, lineCode, boardName, boardIndex, arriveAt }, null when there is none. The same
// search as a chosen time (planAt), so asking for that time finds the same bus.
function nextBusOf(paper, gone, from, to, { now, bufferSec, tools, walk }) {
  const buses = new Map([...paper.trips].map(([c, list]) => [c, gone.has(c) ? list.filter((t) => !gone.get(c).has(t)) : list]));
  const end = tools.msOf(tools.wallOf(now).ymd, 1440) + NIGHT_MS;
  const [c] = tools.searchTrips(paper.day, buses, from, to, { mode: 'leave', at: now, horizonMs: end - now, walk, bufferSec, max: 1 });
  if (!c) return null;
  const leg = c.kind === 'transfer' ? c.a : c;
  return {
    at: Math.round(c.leaveAt + (c.walkToEst + bufferSec) * 1000), lineCode: leg.route.lineCode,
    boardName: leg.board.displayName || leg.board.name, boardIndex: leg.bi, arriveAt: Math.round(c.arriveAt),
  };
}

// The departure in a trip's own code, YYYYMMDD_route_mask_HH_MM (docs/UPSTREAM-API.md), in minutes; null without one.
const minuteIn = (code) => { const m = /^\d{8}_.+_(\d\d)_(\d\d)$/.exec(code || ''); return m && Number(m[1]) * 60 + Number(m[2]); };

// The buses of the live answers (knownBuses) together with those of the timetable. A listed bus takes the place of its
// trip in the timetable; a trip that a stop which answered should list, and does not, is out (its departure goes in
// `gone`: Map route code → Set). errs collects how far off our rides are, as parts of them. The rest stay, with the time of the timetable: `paper`, never live.
// Scheduled rows also say how long the operator thinks the ride takes, which corrects ours for the rest of the route.
export function withPaper(data, known, live, trips, { now, minuteOf, gone = new Map(), errs = [] }) {
  const out = new Map(known);
  const lists = new Map(); // stop code → until when its answer lists buses
  for (const [code, res] of live) lists.set(code, Math.max(now + LISTED_MS, ...(res?.vehicles || []).map((v) => res.fetchedAt + v.etaSec * 1000)));
  for (const [code, all] of trips) {
    const route = data.routeByCode.get(code);
    if (!route) continue;
    const off = offsetsOf(route), end = off[off.length - 1] * 1000;
    const deps = all.filter((t) => t + end * 1.4 > now - EARLY_MS && t < now + SECOND_MS);
    const listed = known.get(code) || [];
    if (!deps.length && !listed.length) { out.set(code, []); continue; }

    // Every pair (listed bus, trip) that could be one, the surest first.
    const pairs = [];
    for (const b of listed) {
      const min = minuteOf ? minuteIn(b.vehicleCode) : null;
      const own = min === null ? null : deps.find((t) => minuteOf(t) === min % 1440 && Math.abs(b.t0 - t) < 3600000);
      if (own) { pairs.push([-1, b, own]); continue; }
      for (const t of deps) {
        const d = Math.abs((b.t0 - t) / 1000 - (b.live ? MEAN_DELAY_SEC : 0));
        if (d < TWIN_SEC) pairs.push([d, b, t]);
      }
    }
    pairs.sort((x, y) => x[0] - y[0]);
    const twin = new Map(), taken = new Set();
    for (const [, b, t] of pairs) if (!twin.has(b) && !taken.has(t)) { twin.set(b, t); taken.add(t); }

    // How far the ride to each asked stop is from ours, by its scheduled rows (the middle one).
    const shifts = new Map(); // stop index → [seconds]
    for (const [b, t] of twin) for (const [p, at] of b.seen) if (p > 0 && !b.liveAt.has(p)) (shifts.get(p) || shifts.set(p, []).get(p)).push((at - t) / 1000 - off[p]);
    const marks = [[0, 0], ...[...shifts].map(([p, l]) => [p, l.sort((x, y) => x - y)[l.length >> 1]])].sort((x, y) => x[0] - y[0]);
    for (const [p, s] of marks) if (off[p] >= 300) errs.push(Math.abs(s) / off[p]);
    const mine = off.map((o, i) => {
      let k = marks.length - 1;
      while (marks[k][0] > i) k--;
      const [p, s] = marks[k], next = marks[k + 1];
      if (!next) return o + s * (p ? o / off[p] : 1); // past the last one: as fast as up to there
      return o + s + ((next[1] - s) * (o - off[p])) / (off[next[0]] - off[p]);
    });

    const rows = listed.map((b) => {
      const seen = [...b.seen].filter(([p]) => !b.live || b.liveAt.has(p)); // the delay of a live bus is in its live times only
      const at = mine.map((o, i) => {
        const [p, t] = seen.reduce((x, y) => (Math.abs(y[0] - i) < Math.abs(x[0] - i) ? y : x));
        return [t + (o - mine[p]) * 1000, driftOf(Math.abs(o - mine[p]))];
      });
      return { ...b, ...(twin.has(b) ? { paper: true, key: `p:${code}:${twin.get(b)}` } : {}), times: at.map((x) => x[0]), drift: at.map((x) => x[1]) };
    });
    const asked = [...live.keys()].map((c) => [c, positions(route).get(c)]).filter(([, at]) => at?.length === 1).map(([c, [p]]) => [p, lists.get(c)]);
    for (const dep of deps) {
      if (taken.has(dep)) continue;
      const times = mine.map((o) => dep + o * 1000);
      const missing = asked.some(([p, until]) => times[p] > now + EARLY_MS + driftOf(mine[p]) * 1000
        && times[p] < (p === 0 ? Math.min(until, now + TERMINUS_MS) : until) - driftOf(mine[p]) * 1000);
      if (missing) { (gone.get(code) || gone.set(code, new Set()).get(code)).add(dep); continue; }
      rows.push({ key: `p:${code}:${dep}`, vehicleCode: null, live: false, paper: true, t0: dep, seen: new Map(), liveAt: new Set(), times, drift: mine.map(driftOf) });
    }
    out.set(code, rows.sort((a, b) => a.times[0] - b.times[0]));
  }
  return out;
}

// Where the trip may start and end, for one plan: Map stop code → seconds on foot; and the walks between stops.
export function endsOf(data, from, to, o, walk) {
  const m = (p, r, f) => new Map(nearestStops(data.stops, p, { limit: Infinity, maxMeters: r }).map(({ stop }) => [stop.code, f(stop)]));
  return { start: m(from, o.boardRadius, (s) => walk(from, s)), end: m(to, o.alightRadius, (s) => walk(s, to)), walk, exits: new Map(), onward: new Map() };
}

// What a change that does not go as planned may cost: bus go[n] is missed, or the one before it is caught after all.
// sec: the walk between the two stops; more: how much else the time of bus A may be off. → { sec, doubt: 0..1, the chance
// that the arrival we show is far from the real one }
function changeRisk(a, j, go, n, k, sec, more, checked) {
  const b = go[n], next = go[n + 1], prev = go[n - 1];
  const spreadOf = (x) => (x.live ? LIVE_SPREAD_SEC : PAPER_SPREAD_SEC);
  const spread = Math.hypot(spreadOf(a), spreadOf(b), a.drift[j], b.drift[k], more);
  const chance = (x) => 1 / (1 + Math.exp((1.7 * Math.abs((x.times[k] - a.times[j]) / 1000 - sec)) / spread)); // a logistic curve, close to the normal one
  const gap = (x, y) => Math.min(3600, (y.times[k] - x.times[k]) / 1000);
  const miss = chance(b), late = next ? gap(b, next) : 3600;
  const early = prev ? chance(prev) : 0, soon = prev ? gap(prev, b) : 0;
  const unseen = checked ? [a, b].filter((x) => !x.seen.size).length * UNSEEN_DOUBT : 0;
  return { sec: miss * late * MISS_WEIGHT + early * soon * EARLY_WEIGHT, doubt: (late > LONG_WAIT_SEC ? miss : 0) + (soon > LONG_WAIT_SEC ? early : 0) + unseen };
}

// The trips the known buses can make now, best first: every stop in reach, one or two buses, one trip per first bus
// and pair of routes. → [{ kind, score, route, bi, ai, bus, … }]; candOf makes it the candidate the builders take.
// listed: the first bus is boarded only at a stop that lists it, so its time is not an estimate, or at the time of the
// timetable. within: no trip that arrives this many ms after the first one; latest: the first bus is boarded before this.
// stay: 'route:stop' of the trips on screen, boarded at the same stop if nothing much better is near.
// rough: how wrong our rides are today, as a part of them (withPaper); checked: some stop has answered.
export function tripsWith(data, ends, buses, { now, bufferSec = LIMITS.bufferSec, transferWalkM = LIMITS.transferWalkM, lessWalk = false, keep = null, stay = null, listed = false, within = Infinity, latest = Infinity, rough = 0, checked = false } = {}) {
  const { start, end, walk, exits, onward } = ends;
  const out = [];
  let first = Infinity; // the earliest arrival so far
  const scoreOf = (arriveAt, walkSec, pen) => (arriveAt - now) / 1000 + pen + farCost(walkSec) + walkSec * (lessWalk ? LESS_WALK_X : WALK_WEIGHT);

  // Per route and boarding stop k, where to get off: the soonest there, and the one with the shorter walk.
  const exitsOf = (route) => {
    if (exits.has(route.code)) return exits.get(route.code);
    const off = offsetsOf(route), n = route.stops.length, out = [];
    for (const w of [1, 3]) {
      const a = new Array(n).fill(-1);
      let top = Infinity;
      for (let k = n - 2; k >= 0; k--) {
        const x = end.get(route.stops[k + 1]);
        a[k] = a[k + 1];
        if (x !== undefined && off[k + 1] + x * w < top) { top = off[k + 1] + x * w; a[k] = k + 1; }
      }
      if (a.some((x) => x >= 0)) out.push(a);
    }
    exits.set(route.code, out);
    return out;
  };
  // From stop x1, the routes that go on to the destination: [{ route, k, sec }]
  const onwardOf = (x1) => {
    let list = onward.get(x1.code);
    if (!list) {
      onward.set(x1.code, list = []);
      const easy = new Map();
      for (const { stop: x2, meters } of stopsAround(data, x1, transferWalkM)) {
        for (const route of data.routesByStop.get(x2.code) || []) {
          const k = positions(route).get(x2.code)?.[0];
          if (k === undefined || !(exitsOf(route)[0]?.[k] >= 0)) continue;
          const slack = offsetsOf(route)[k] - (x2 === x1 ? 0 : walk(x1, x2)); // a stop farther on foot only when the bus is easier to catch there
          if (easy.get(route) >= slack) continue;
          easy.set(route, slack);
          list.push({ route, k, x2, meters, sec: x2 === x1 ? 0 : walk(x1, x2) });
        }
      }
    }
    return list;
  };

  for (const [code, list] of buses) {
    const route = data.routeByCode.get(code), off = offsetsOf(route);
    let used = 0;
    for (const bus of list) {
      if (used >= MAX_BUSES) break;
      const best = new Map(); // the route of the second bus (null: none) → trip
      let bi = -1, boardCost = Infinity; // the nearest stop where this bus can still be caught, so far
      for (let j = 0; j < route.stops.length; j++) {
        if (bus.times[j] > first + within) break;
        const x1 = data.stopByCode.get(route.stops[j]);
        if (bi >= 0 && x1) {
          const walkTo = start.get(route.stops[bi]), pen = boardCost - walkTo + (bus.live ? 0 : NOT_LIVE_SEC); // a tight bus, a scheduled one
          if (end.has(x1.code)) {
            const walkFrom = end.get(x1.code), arriveAt = bus.times[j] + walkFrom * 1000, walkSec = walkTo + walkFrom;
            const score = scoreOf(arriveAt, walkSec, pen);
            if (!(best.get(null)?.score <= score)) best.set(null, { kind: 'direct', score, arriveAt, route, bi, ai: j, bus, walkTo, walkFrom });
            if (arriveAt < first) first = arriveAt;
          }
          const sure = changeMarginSec(bus.drift[j]) * 1000;
          for (const { route: rb, k, x2, meters, sec } of onwardOf(x1)) {
            const go = buses.get(rb.code);
            if (!go || rb.lineCode === route.lineCode) continue;
            const there = bus.times[j] + sec * 1000;
            const n = go.findIndex((b) => b.times[k] >= there + sure + lateFor(bus, b) * 1000), next = go[n];
            if (!next || next.times[k] > first + within) continue;
            let r = null; // worked out only for a change that can be the best one
            for (const ex of exitsOf(rb)) {
              const l = ex[k];
              if (l < 0) continue;
              const walkFrom = end.get(rb.stops[l]), arriveAt = next.times[l] + walkFrom * 1000, walkSec = walkTo + sec + walkFrom;
              const base = scoreOf(arriveAt, walkSec, pen + XFER_PENALTY_SEC), top = best.get(rb)?.score;
              if (arriveAt < first) first = arriveAt;
              if (top <= base) continue;
              r ||= changeRisk(bus, j, go, n, k, sec, rough * ((bus.times[j] - now) / 1000), checked);
              if (!(top <= base + r.sec)) best.set(rb, { kind: 'transfer', score: base + r.sec, doubt: r.doubt, arriveAt, route, bi, ai: j, bus, walkTo, walkFrom, rb, x2, k, l, sec, meters });
            }
          }
        }
        const w = start.get(route.stops[j]);
        if (w === undefined || (listed && !bus.seen.has(j) && !bus.paper)) continue;
        const unsure = listed && !bus.seen.has(j);
        const slack = (bus.times[j] - now) / 1000 - w - (unsure ? bus.drift[j] : 0);
        if (slack < 0 || bus.times[j] > latest) continue;
        const cost = w + (slack >= bufferSec || keep?.has(bus.key) ? 0 : TIGHT_PENALTY_SEC) + (unsure ? PAPER_SEC : 0)
          - (stay?.has(`${code}:${route.stops[j]}`) ? 2 * STAY_SEC : 0);
        if (cost < boardCost) { boardCost = cost; bi = j; }
      }
      if (bi >= 0) used++;
      out.push(...best.values());
    }
  }
  return (within < Infinity ? out.filter((x) => x.arriveAt <= first + within) : out).sort((a, b) => a.score - b.score);
}

// A trip of tripsWith as the candidate that buildDirect / buildTransfer take.
export function candOf(data, x) {
  const a = legOf(data, x.route, x.bi, x.ai);
  if (x.kind === 'direct') return { ...a, walkToEst: x.walkTo, walkFromEst: x.walkFrom, confidence: confOf(x.route) };
  const b = legOf(data, x.rb, x.k, x.l);
  return {
    kind: 'transfer', x1: a.alight, x2: x.x2, xferMeters: x.x2 === a.alight ? 0 : x.meters, walkXEst: x.sec, walkToEst: x.walkTo, walkFromEst: x.walkFrom,
    a, b, rideEst: a.rideEst + b.rideEst, minConf: Math.min(confOf(x.route), confOf(x.rb)),
  };
}

// ---------------------------------------------------------------- which stops to ask

// How much of a route's useful buses a stop at index p shows, for someone who boards at index b `inSec` from now (0..1).
// Further on it also lists the buses that have left the boarding stop and sees less far ahead; before it, the buses
// already past it are missing. A first or last stop lists little: only the next scheduled departures.
function viewOf(route, p, b, inSec) {
  const off = offsetsOf(route), d = off[p] - off[b];
  const f = d >= 0 ? 1 - (d + inSec) / VIEW_SEC : 1 - Math.max(0, -d - inSec) / 900;
  return Math.max(0, f) * (p === 0 ? 0.4 : p === route.stops.length - 1 ? 0.7 : 1);
}

// Greedy choice of up to n more stops to ask. items: [{ weight, parts: [Map stop code → 0..1] }]: an item is worth its
// weight when every part is seen; one bus of a change alone is little help.
// Items share their parts (the same Map), so each one is numbered once.
export function chooseStops(items, n, asked = []) {
  const ids = new Map(), byStop = new Map(); // stop code → [[part, what it shows of it]]
  const idOf = (m) => {
    if (!ids.has(m)) {
      const id = ids.size;
      ids.set(m, id);
      for (const [c, v] of m) (byStop.get(c) || byStop.set(c, []).get(c)).push([id, v]);
    }
    return ids.get(m);
  };
  const list = items.map((it) => [it.weight, idOf(it.parts[0]), it.parts[1] ? idOf(it.parts[1]) : -1]);
  const seen = new Float64Array(ids.size);
  const total = (s) => { let t = 0; for (const [w, a, b] of list) t += w * (b < 0 ? s[a] : 0.2 * (s[a] + s[b]) + 0.6 * s[a] * s[b]); return t; };
  const take = (s, c) => { for (const [id, v] of byStop.get(c) || []) if (v > s[id]) s[id] = v; return s; };
  for (const c of asked) take(seen, c);
  const out = [], next = new Float64Array(ids.size);
  while (out.length < n) {
    let top = total(seen) + 1e-6, pick = null;
    for (const c of byStop.keys()) {
      if (out.includes(c) || asked.includes(c)) continue;
      next.set(seen);
      const t = total(take(next, c));
      if (t > top) { top = t; pick = c; }
    }
    if (pick === null) break;
    out.push(pick);
    take(seen, pick);
  }
  return out;
}

// What the plan could be, before any bus is known: the best trips on the map, as items for chooseStops.
function guessItems(cands, tcands) {
  const base = Math.min(cands[0]?.cost ?? Infinity, tcands[0]?.cost ?? Infinity);
  const views = new Map();
  const view = (leg, inSec) => {
    const t = Math.round(inSec / 300), key = `${leg.route.code}:${leg.bi}:${t}`;
    let m = views.get(key);
    if (!m) {
      views.set(key, m = new Map());
      leg.route.stops.forEach((c, p) => { const v = positions(leg.route).get(c).length === 1 ? viewOf(leg.route, p, leg.bi, t * 300) : 0; if (v > MIN_VIEW) m.set(c, v); });
    }
    return m;
  };
  const w = (cost) => Math.exp(-(cost - base) / GUESS_SEC);
  return [
    ...cands.slice(0, MAX_GUESSES).map((c) => ({ weight: w(c.cost), codes: [c.route.code], parts: [view(c, c.walkToEst)] })),
    ...tcands.slice(0, MAX_GUESSES).map((c) => ({ weight: w(c.cost), codes: [c.a.route.code, c.b.route.code], parts: [view(c.a, c.walkToEst), view(c.b, c.walkToEst + c.a.rideEst + c.walkXEst)] })),
  ];
}

// After the first answers: ask where the best known trips are boarded, so that their time is a listed one.
function confirmItems(trips, start, now) {
  const top = trips[0]?.score;
  const weight = (x) => Math.exp(-(x.score - top) / KNOWN_SEC);
  const boards = trips.slice(0, 24).map((x) => {
    const m = new Map();
    for (let i = 0; i < x.ai; i++) {
      const w = start.get(x.route.stops[i]);
      if (w === undefined || (x.bus.times[i] - now) / 1000 < w + LIMITS.bufferSec) continue;
      m.set(x.route.stops[i], Math.max(0.1, 1 - (w - x.walkTo) / 900));
    }
    return { weight: weight(x), parts: [m] };
  });
  // less urgent: the time at the change, and at the end, listed too
  const rest = differentTrips(trips, LIMITS.maxResults).flatMap((x) => (x.rb ? [[x.x2.code, CHANGE_WEIGHT], [x.rb.stops[x.l], END_WEIGHT]] : [[x.route.stops[x.ai], END_WEIGHT]])
    .map(([code, w]) => ({ weight: w * weight(x), parts: [new Map([[code, 1]])] })));
  return [...boards, ...rest];
}

// At most n trips that differ: another line, or another pair of lines. trips: best first.
export function differentTrips(trips, n) {
  const seen = new Set();
  return trips.filter((x) => {
    const key = `${x.route.lineCode}>${x.rb?.lineCode ?? ''}`;
    return seen.size < n && !seen.has(key) && seen.add(key);
  });
}

// With a timetable there are more trips than places. A change that may not work out is shown only as the best trip there
// is, not next to it; what is on screen (ids) stays for a little longer than it would come in. firm: it was there with
// live answers. The timetable's first card gets no such patience: the benchmark had 1-3% more wrong times with it.
function sureTrips(trips, ids, firm = true) {
  const shown = new Map(trips.map((x) => [x, ids.has(tripId(x))]));
  return trips.map((x) => (shown.get(x) ? { ...x, score: x.score - STAY_SEC, was: true } : x)).sort((a, b) => a.score - b.score)
    .filter((x, i) => !i || !(x.doubt > (x.was && firm ? SHOWN_DOUBT : MAX_DOUBT)));
}
const tripId = (x) => (x.kind === 'direct' ? directId(x.route, x.bi, x.ai)
  : `${x.route.code}:${x.route.stops[x.bi]}:${x.route.stops[x.ai]}~${x.rb.code}:${x.x2.code}:${x.rb.stops[x.l]}`); // as transferId
const directId = (route, bi, ai) => `${route.code}:${route.stops[bi]}:${route.stops[ai]}`;

// The ride on every row: exact when the same bus is listed at both stops; otherwise what the row knows, or the estimate.
function addRides(rows, atEnd, estSec) {
  for (const d of rows || []) {
    const r = rideFor(d, atEnd, estSec);
    if (r.rideSource === 'live-match' || d.rideSec == null) Object.assign(d, r);
  }
}

// ---------------------------------------------------------------- itineraries

const place = (p, stop = null) => ({ lat: p.lat, lng: p.lng, name: stop ? stop.displayName || stop.name || null : p.name ?? null, stopCode: stop ? stop.code : null });
const stopInfo = (s) => ({ code: s.code, name: s.name, displayName: s.displayName, lat: s.lat, lng: s.lng });
const walkLegOf = (w, from, to) => ({
  kind: 'walk', from, to, seconds: w.seconds, meters: w.meters, geometry: w.geometry ?? null,
  source: w.source === 'osrm' ? 'osrm' : 'estimate', startAt: null, endAt: null,
});
const busLegOf = (it) => it.legs.find((l) => l.kind === 'bus');
const busLegsOf = (it) => it.legs.filter((l) => l.kind === 'bus');
// s: { route, board, alight, bi, ai, nStops, rideEst } (a direct candidate, or cand.a / cand.b of a transfer)
const busLegFrom = (s, departures, confidence = confOf(s.route)) => ({
  kind: 'bus', lineCode: s.route.lineCode, routeCode: s.route.code, routeName: s.route.displayName || s.route.name || '',
  board: stopInfo(s.board), alight: stopInfo(s.alight), boardIndex: s.bi, alightIndex: s.ai, nStops: s.nStops,
  departAt: null, departSource: null, arriveAt: null, arriveSource: 'estimated', rideSec: s.rideEst, rideEstSec: s.rideEst, rideSource: 'estimate',
  key: null, vehicleCode: null, vehicle: null, fetchedAt: null,
  confidence, orderEstimated: confidence < LIMITS.lowConfidence, departures: departures || [],
});
const NO_BUS = { departAt: null, departSource: null, arriveAt: null, arriveSource: 'estimated', rideSource: 'estimate', key: null, vehicleCode: null, vehicle: null, fetchedAt: null };
// Copy one departure row onto a bus leg (no arrival: the caller sets it).
function fillBus(leg, dep) {
  const hasPos = dep.live && Number.isFinite(dep.lat) && Number.isFinite(dep.lng);
  Object.assign(leg, {
    departAt: dep.departAt, departSource: dep.source, rideSec: dep.rideSec ?? leg.rideEstSec, rideSource: dep.rideSource || 'estimate',
    key: dep.key, vehicleCode: dep.vehicleCode, vehicle: hasPos ? { lat: dep.lat, lng: dep.lng } : null, fetchedAt: dep.fetchedAt,
  });
}

// One direct itinerary (walk → bus → walk) from a candidate and its live answers. from/to are the trip's two ends.
export function buildDirect(cand, { boardRes, alightRes, boardDeps = departuresAt(cand.route, boardRes), walkTo, walkFrom, from, to, bufferSec = LIMITS.bufferSec, now = Date.now(), prefer = null }) {
  const departures = boardDeps;
  const alightDeps = departuresAt(cand.route, alightRes);
  addRides(departures, alightDeps, cand.rideEst);
  const confidence = cand.confidence ?? confOf(cand.route);
  const bus = busLegFrom(cand, departures, confidence);
  const it = {
    id: `${cand.route.code}:${cand.board.code}:${cand.alight.code}`, kind: 'direct', transfers: 0,
    legs: [walkLegOf(walkTo, place(from), place(cand.board, cand.board)), bus, walkLegOf(walkFrom, place(cand.alight, cand.alight), place(to))],
    status: 'none', leaveAt: null, leaveInSec: null, leaveSource: null, arriveAt: null, arriveSource: 'estimated',
    confidence, estimated: confidence < LIMITS.lowConfidence, liveError: departures === null,
    next: null, missed: null, transfer: null, bufferSec,
  };
  return retime(it, now, prefer);
}

// Re-choose the bus and refresh every time for `now`. No network: reads only it.legs[*].departures.
export function retime(it, now = Date.now(), prefer = busLegOf(it)?.key ?? null) {
  if (it.kind === 'walk') return it;
  if (it.kind === 'transfer') return retimeTransfer(it, now, prefer);
  const walk0 = it.legs[0], walkN = it.legs[it.legs.length - 1], bus = busLegOf(it);
  const walkSec = walk0.seconds, walkFromSec = walkN.seconds;
  const d = chooseDeparture(bus.departures, { walkSec, bufferSec: it.bufferSec, now, prefer });
  const arriveOf = (dep) => dep.departAt + ((dep.rideSec ?? bus.rideEstSec) + walkFromSec) * 1000;
  it.missed = d.missed ? { departAt: d.missed.dep.departAt, source: d.missed.dep.source, needSec: walkSec } : null;
  it.next = d.next ? {
    departAt: d.next.dep.departAt, source: d.next.dep.source,
    leaveInSec: ROW_SOURCES.has(d.next.dep.source) ? d.next.leaveInSec : null, arriveAt: arriveOf(d.next.dep),
  } : null;
  if (!d.chosen) {
    Object.assign(bus, NO_BUS, { rideSec: bus.rideEstSec });
    Object.assign(it, { status: 'none', leaveAt: null, leaveInSec: null, leaveSource: null, arriveAt: null, arriveSource: 'estimated' });
    walk0.startAt = walk0.endAt = walkN.startAt = walkN.endAt = null;
    it.estimated = it.confidence < LIMITS.lowConfidence;
    return it;
  }
  const dep = d.chosen.dep;
  fillBus(bus, dep);
  bus.arriveAt = bus.departAt + bus.rideSec * 1000;
  bus.arriveSource = dep.live && bus.rideSource === 'live-match' ? 'live' : 'estimated';
  const leaveSource = ROW_SOURCES.has(dep.source) ? dep.source : null;
  const leaveAt = dep.departAt - (walkSec + it.bufferSec) * 1000;
  Object.assign(it, {
    leaveAt, leaveSource, leaveInSec: leaveSource ? (leaveAt - now) / 1000 : null,
    arriveAt: bus.arriveAt + walkFromSec * 1000, arriveSource: bus.arriveSource,
    status: leaveAt < now ? 'run' : 'ok',
  });
  walk0.startAt = leaveAt; walk0.endAt = leaveAt + walkSec * 1000;
  walkN.startAt = bus.arriveAt; walkN.endAt = it.arriveAt;
  it.estimated = it.confidence < LIMITS.lowConfidence || bus.departSource === 'estimated';
  return it;
}

// ---------------------------------------------------------------- transfers

// Timing of one concrete bus A departure through the change. Three cases for bus B:
//  1. a listed bus B leaves after we are ready → real wait, source of that row;
//  2. none listed after that, but ≥ 2 listed → headway range: wait ≈ half the gap, at most the whole gap ('estimated');
//  3. fewer than 2 listed → wait unknown: no number, no departure, no arrival ('estimated').
function connect(it, depA) {
  const [legA, legB] = busLegsOf(it);
  const walkX = it.transfer.walkSec;
  const walkFromSec = it.legs[it.legs.length - 1].seconds;
  const ds = legB.departures;
  const rideA = depA.rideSec ?? legA.rideEstSec;
  const rideSourceA = depA.rideSource || 'estimate';
  const arriveX = depA.departAt + rideA * 1000;
  const readyFor = (d) => arriveX + (walkX + changeMarginSec(rideSourceA === 'live-match' ? 0 : depA.driftSec ?? driftOf(rideA), it.isNow ? lateFor(depA, d) : 0)) * 1000;
  const depB = ds.find((d) => d.departAt >= readyFor(d)) || null;
  let departB = null, waitSec = null, waitMaxSec = null, waitSource = 'estimated';
  if (depB) { // case 1
    departB = depB.departAt;
    waitSec = (departB - (arriveX + walkX * 1000)) / 1000;
    waitSource = depB.source;
  } else if (ds.length >= 2) { // case 2
    const gapSec = Math.max(MIN_GAP_SEC, (ds[ds.length - 1].departAt - ds[0].departAt) / (ds.length - 1) / 1000);
    waitSec = gapSec / 2;
    waitMaxSec = gapSec;
    departB = arriveX + (walkX + waitSec) * 1000;
  } // else case 3: everything stays null
  const rideB = depB?.rideSec ?? legB.rideEstSec;
  const missedB = depB ? ds.filter((d) => d.departAt < readyFor(d) && d.departAt > arriveX - 120000).at(-1) || null : null;
  return {
    rideA, rideSourceA, arriveX, arriveSourceX: depA.live && rideSourceA === 'live-match' ? 'live' : 'estimated',
    depB, departB, departSourceB: depB ? depB.source : 'estimated', rideB, rideSourceB: depB?.rideSource || 'estimate',
    waitSec, waitMaxSec, waitSource, missedB,
    arriveAt: departB === null ? null : departB + (rideB + walkFromSec) * 1000,
  };
}

function retimeTransfer(it, now, prefer) {
  const [legA, legB] = busLegsOf(it);
  const walk0 = it.legs[0], walkN = it.legs[it.legs.length - 1];
  const walkX = it.transfer.sameStop ? null : it.legs[it.legs.indexOf(legA) + 1];
  const walkSec = walk0.seconds;
  const d = chooseDeparture(legA.departures, { walkSec, bufferSec: it.bufferSec, now, prefer });
  it.missed = d.missed ? { departAt: d.missed.dep.departAt, source: d.missed.dep.source, needSec: walkSec } : null;
  it.next = d.next ? {
    departAt: d.next.dep.departAt, source: d.next.dep.source,
    leaveInSec: ROW_SOURCES.has(d.next.dep.source) ? d.next.leaveInSec : null, arriveAt: connect(it, d.next.dep).arriveAt,
  } : null;
  const walks = [walk0, walkX, walkN].filter(Boolean);
  if (!d.chosen) {
    Object.assign(legA, NO_BUS, { rideSec: legA.rideEstSec });
    Object.assign(legB, NO_BUS, { rideSec: legB.rideEstSec, departSource: 'estimated' });
    Object.assign(it.transfer, { arriveAt: null, arriveSource: 'estimated', waitSec: null, waitMaxSec: null, waitSource: 'estimated', missed: null });
    Object.assign(it, { status: 'none', leaveAt: null, leaveInSec: null, leaveSource: null, arriveAt: null, arriveSource: 'estimated' });
    for (const w of walks) w.startAt = w.endAt = null;
    it.estimated = true;
    it.rankPenaltySec = XFER_PENALTY_SEC + XFER_EST_PENALTY_SEC;
    return it;
  }
  const dep = d.chosen.dep, k = connect(it, dep);
  fillBus(legA, dep);
  Object.assign(legA, { rideSec: k.rideA, rideSource: k.rideSourceA, arriveAt: k.arriveX, arriveSource: k.arriveSourceX });
  if (k.depB) fillBus(legB, k.depB); else Object.assign(legB, NO_BUS);
  Object.assign(legB, {
    departAt: k.departB, departSource: k.departSourceB, rideSec: k.rideB, rideSource: k.rideSourceB,
    arriveAt: k.departB === null ? null : k.departB + k.rideB * 1000,
    arriveSource: k.depB?.live && k.rideSourceB === 'live-match' ? 'live' : 'estimated',
  });
  Object.assign(it.transfer, {
    arriveAt: k.arriveX, arriveSource: k.arriveSourceX, waitSec: k.waitSec, waitMaxSec: k.waitMaxSec, waitSource: k.waitSource,
    missed: k.missedB ? { departAt: k.missedB.departAt, source: k.missedB.source } : null,
  });
  const leaveSource = ROW_SOURCES.has(dep.source) ? dep.source : null;
  const leaveAt = dep.departAt - (walkSec + it.bufferSec) * 1000;
  Object.assign(it, {
    leaveAt, leaveSource, leaveInSec: leaveSource ? (leaveAt - now) / 1000 : null,
    arriveAt: k.arriveAt, arriveSource: k.waitSource === 'estimated' ? 'estimated' : legB.arriveSource,
    status: leaveAt < now ? 'run' : 'ok',
  });
  walk0.startAt = leaveAt; walk0.endAt = leaveAt + walkSec * 1000;
  if (walkX) { walkX.startAt = legA.arriveAt; walkX.endAt = legA.arriveAt + walkX.seconds * 1000; }
  walkN.startAt = legB.arriveAt; walkN.endAt = it.arriveAt;
  it.estimated = it.confidence < LIMITS.lowConfidence || it.transfer.waitSource === 'estimated';
  it.rankPenaltySec = XFER_PENALTY_SEC + (it.transfer.waitSource === 'estimated' ? XFER_EST_PENALTY_SEC : 0);
  return it;
}

// One transfer itinerary (walk → bus A → [walk] → bus B → walk) from a transferCandidates() entry and its live answers.
// boardDeps, changeDeps: the rows of each bus where it is boarded (rowsAt); by default what the two stops list.
// changeWalk: walk x1 → x2 ({ seconds, meters, … }), null when it is the same stop. isNow: not a chosen time, see lateFor().
export function buildTransfer(cand, { boardRes, changeRes, boardDeps = departuresAt(cand.a.route, boardRes), changeDeps = departuresAt(cand.b.route, changeRes), alightRes = null, walkTo, walkFrom, changeWalk = null, from, to, bufferSec = LIMITS.bufferSec, now = Date.now(), prefer = null, isNow = false }) {
  const sameStop = cand.x1.code === cand.x2.code;
  const depsA = boardDeps, depsB = changeDeps;
  const aAtChange = sameStop ? departuresAt(cand.a.route, changeRes) : null; // same stop: bus A is listed there too → exact ride
  addRides(depsA, aAtChange, cand.a.rideEst);
  const bAtAlight = departuresAt(cand.b.route, alightRes);
  addRides(depsB, bAtAlight, cand.b.rideEst);
  const legA = busLegFrom(cand.a, depsA), legB = busLegFrom(cand.b, depsB);
  const xw = sameStop ? null : changeWalk || { seconds: cand.walkXEst, meters: cand.xferMeters, geometry: null, source: 'estimate' };
  const stop = stopInfo(cand.x1);
  const legs = [
    walkLegOf(walkTo, place(from), place(cand.a.board, cand.a.board)), legA,
    ...(xw ? [walkLegOf(xw, place(cand.x1, cand.x1), place(cand.x2, cand.x2))] : []),
    legB, walkLegOf(walkFrom, place(cand.b.alight, cand.b.alight), place(to)),
  ];
  const confidence = cand.minConf;
  const it = {
    id: transferId(cand), kind: 'transfer', transfers: 1, legs,
    status: 'none', leaveAt: null, leaveInSec: null, leaveSource: null, arriveAt: null, arriveSource: 'estimated',
    confidence, estimated: true, liveError: depsA === null, next: null, missed: null, bufferSec, isNow,
    transfer: {
      stop, toStop: sameStop ? stop : stopInfo(cand.x2), sameStop,
      walkSec: xw ? xw.seconds : 0, walkMeters: xw ? xw.meters : 0,
      arriveAt: null, arriveSource: 'estimated', waitSec: null, waitMaxSec: null, waitSource: 'estimated', missed: null,
    },
    rankPenaltySec: XFER_PENALTY_SEC,
  };
  return retime(it, now, prefer);
}

// Which transfers are worth showing next to the direct trips (rules on card TEL-292), best first, ≤ maxTransfers.
export function hideWeakTransfers(directs, transfers) {
  const timed = directs.filter((d) => d.arriveAt != null);
  const shown = transfers.filter((t) => {
    // a direct trip that is only "estimated" for its stop order does not hide a transfer on two good routes
    // … and one with more than 1 km on foot, which is shown last, does not hide one with less
    const known = timed.filter((d) => walkMOf(d) <= FAR_WALK_M || walkMOf(t) > FAR_WALK_M);
    const rivals = t.confidence >= LIMITS.lowConfidence ? known.filter((d) => !(d.estimated && d.confidence < LIMITS.lowConfidence)) : known;
    if (t.arriveAt == null) return rivals.length === 0; // case 3: wait unknown
    const slackSec = ROW_SOURCES.has(t.transfer.waitSource) ? HIDE_SEC : HIDE_EST_SEC;
    return !rivals.some((d) => d.arriveAt <= t.arriveAt + slackSec * 1000);
  });
  return rankItineraries(shown).slice(0, LIMITS.maxTransfers);
}

// State of the "leave in" line at time `now`; cheap enough to call every second.
export function leaveState(it, now = Date.now()) {
  if (it.kind === 'walk') return { kind: 'walk' };
  const bus = busLegOf(it);
  if (!bus || bus.departAt == null || !ROW_SOURCES.has(it.leaveSource)) return { kind: 'none' };
  const walkSec = it.legs[0].seconds;
  const remainingSec = (bus.departAt - now) / 1000;
  const leaveInSec = remainingSec - walkSec - it.bufferSec;
  if (remainingSec - walkSec < 0) return { kind: 'missed', leaveInSec, remainingSec };
  if (leaveInSec >= 60) return { kind: 'later', leaveInSec, remainingSec };
  if (leaveInSec >= 0) return { kind: 'now', leaveInSec, remainingSec };
  return { kind: 'run', leaveInSec, remainingSec };
}

// Walk-only itinerary: one walk leg, leave now.
export function walkItinerary(walk, from, to, now = Date.now()) {
  const leg = walkLegOf(walk, place(from), place(to));
  const arriveAt = now + walk.seconds * 1000;
  leg.startAt = now; leg.endAt = arriveAt;
  return {
    id: 'walk', kind: 'walk', transfers: 0, legs: [leg], status: 'ok',
    leaveAt: now, leaveInSec: 0, leaveSource: null, arriveAt, arriveSource: 'estimated',
    confidence: 1, estimated: false, liveError: false, next: null, missed: null, transfer: null, bufferSec: 0,
  };
}

const walkSecOf = (it) => it.legs.reduce((s, l) => s + (l.kind === 'walk' ? l.seconds || 0 : 0), 0);
const estTotalOf = (it) => it.legs.reduce((s, l) => s + (l.kind === 'walk' ? l.seconds || 0 : l.rideSec || 0), 0);

// Order of the results (Kostas, TEL-451 topic 1, 2026-12-06): 1) live first, 2) earlier arrival (+ the handicap of a
// transfer, rankPenaltySec), 3) less walking. A trip that walks more than FAR_WALK_M drops below the others even when
// it arrives sooner. Ties: a direct bus before a transfer. A walk-only trip counts as live (its time is sure).
// Itineraries without a known arrival go last. A walk-only trip up to FAR_WALK_M goes first (topic 2, TEL-173).
export const FAR_WALK_M = 1000;
const walkMOf = (it) => it.legs.reduce((s, l) => s + (l.kind === 'walk' ? (Number.isFinite(l.meters) ? l.meters : (l.seconds || 0) * 1.3) : 0), 0);
const isNearWalk = (it) => it.kind === 'walk' && walkMOf(it) <= FAR_WALK_M;
const isLiveIt = (it) => it.kind === 'walk' || busLegOf(it)?.departSource === 'live';
// lessWalk («Λιγότερο περπάτημα», topic 1, TEL-174): less walking goes first, above live and the earlier arrival (Kostas, 24/12), and a walk-only trip
// goes last.
export function rankItineraries(its, { lessWalk = false } = {}) {
  const walkMin = (it) => Math.round(walkSecOf(it) / 60);
  const at = (it) => (it.arriveAt == null ? null : it.arriveAt + (it.rankPenaltySec || 0) * 1000);
  const isXfer = (it) => it.kind === 'transfer';
  const far = (it) => (walkMOf(it) > FAR_WALK_M ? 1 : 0);
  return [...its].sort((a, b) => {
    if (lessWalk && (a.kind === 'walk') !== (b.kind === 'walk') && its.some((i) => i.kind !== 'walk' && i.arriveAt != null)) return a.kind === 'walk' ? 1 : -1;
    if (!lessWalk && isNearWalk(a) !== isNearWalk(b)) return isNearWalk(a) ? -1 : 1;
    const A = at(a), B = at(b);
    if (A == null || B == null) return A == null && B == null ? estTotalOf(a) - estTotalOf(b) : A == null ? 1 : -1;
    if (far(a) !== far(b)) return far(a) - far(b);
    if (lessWalk && walkMin(a) !== walkMin(b)) return walkMin(a) - walkMin(b);
    if (isLiveIt(a) !== isLiveIt(b)) return isLiveIt(a) ? -1 : 1;
    const ma = Math.floor(A / 60000), mb = Math.floor(B / 60000);
    if (ma !== mb) return ma - mb;
    if (isXfer(a) !== isXfer(b)) return isXfer(a) ? 1 : -1; // a direct bus wins ties
    if (walkMin(a) !== walkMin(b)) return walkMin(a) - walkMin(b);
    return A - B;
  });
}

// Why the first of ranked itineraries is the recommended one, as keys for the screen: 'live' (live, and another
// is not; never for a walk), 'near' (a walk up to 1 km), 'fastest' (arrives first, by the minute), 'least-walk' (walks at least a minute less than every other).
// Empty when there is nothing to compare with.
export function reasonsOf(ranked) {
  const [top, ...rest] = ranked || [];
  if (!top || !rest.length || top.arriveAt == null) return [];
  const out = [];
  if (top.kind !== 'walk' && isLiveIt(top) && rest.some((x) => !isLiveIt(x))) out.push('live');
  if (isNearWalk(top)) out.push('near');
  const min = (it) => Math.floor(it.arriveAt / 60000);
  if (rest.every((x) => x.arriveAt == null || min(top) <= min(x))) out.push('fastest');
  if (rest.every((x) => Math.round(walkSecOf(x) / 60) - Math.round(walkSecOf(top) / 60) >= 1)) out.push('least-walk');
  return out;
}

// ---------------------------------------------------------------- orchestration

const wKey = (a, b) => `${a.lat.toFixed(5)},${a.lng.toFixed(5)}>${b.lat.toFixed(5)},${b.lng.toFixed(5)}`;
const RETRY_ESTIMATE_MS = 60000;
// Walking legs live in a caller-owned Map so the 20 s refresh never re-asks OSRM: key → { v: walk|null, p, at }.
// A leg that fell back to the estimate is retried after a minute.
export function walkLeg(deps, cache, a, b) {
  const k = wKey(a, b);
  let e = cache.get(k);
  if (e?.v?.source === 'estimate' && Date.now() - e.at > RETRY_ESTIMATE_MS) e = null;
  if (!e) {
    e = { v: null, at: Date.now(), p: null };
    const mine = e;
    mine.p = Promise.resolve().then(() => deps.walkRoute(a, b)).catch(() => deps.walkEstimate(a, b)).then((w) => (mine.v = w));
    cache.set(k, mine);
  }
  return e;
}

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

export function whyNoCandidates(data, from, to) {
  const F = LIMITS.farRadius;
  if (!nearestStops(data.stops, from, { limit: 1, maxMeters: F }).length) return 'no-board-stops';
  if (!nearestStops(data.stops, to, { limit: 1, maxMeters: F }).length) return 'no-alight-stops';
  return 'no-route';
}

// The one function the app calls. data = the index from loadData().
// → { itineraries, reason, now, liveTotal, liveFailed, pending }
//   reason (only when itineraries is empty): 'no-data' | 'outside-from' | 'outside-to' | 'no-board-stops' | 'no-alight-stops' | 'no-route'
//   pending: walking legs still on the straight-line estimate (0 in the returned, final result)
// opts: { deps: { fetchLive, walkRoute, walkEstimate, sleep }, now, signal, bufferSec, lessWalk, walkCache: Map, prefer: Map<id, busKey>, refresh, onUpdate }
//   onUpdate fires as soon as live data is in (walks = estimates) and again as each OSRM leg arrives. With a timetable
//   it also fires before any live answer, with the timetable's trips, all scheduled (not on a refresh, when a better
//   answer is on screen already: refresh, or without it a prefer that has buses).
//   sleep(ms) → Promise: with a timetable, a round of live questions ends after LIMITS.liveWaitMs. Without it, it waits for all.
//   timetable: the file of loadTimetable() or null; paper: { coversDay, wallOf, msOf, dataAt, busesAt, searchTrips }, the
//   tools that read it (js/timetable.js, js/trip-search.js). They import this file, so the caller hands them in. Without the
//   two, or on a day the file does not cover, the plan has only the live answers.
// With them, when no bus leaves soon: reason 'no-bus-now' (also next to a walk) and nextBus = the first later trip of the
// day, { at, lineCode, boardName, boardIndex, arriveAt }, or null when there is none.
export async function planTrips(input, from, to, opts = {}) {
  const deps = opts.deps;
  if (!deps?.fetchLive || !deps?.walkRoute || !deps?.walkEstimate) throw new Error('trip: deps missing');
  const now = opts.now ?? Date.now();
  const res = { itineraries: [], reason: null, now, liveTotal: 0, liveFailed: 0, pending: 0 };
  if (!input?.routes?.length) return { ...res, reason: 'no-data' };
  if (!inArea(from)) return { ...res, reason: 'outside-from' };
  if (!inArea(to)) return { ...res, reason: 'outside-to' };
  const bufferSec = opts.bufferSec ?? LIMITS.bufferSec;
  const walkEst = (a, b) => deps.walkEstimate(a, b).seconds;
  const cache = opts.walkCache || new Map();
  const stale = () => { if (opts.signal?.aborted) throw abortError(); };

  const lessWalk = !!opts.lessWalk;
  const paper = paperOf(input, opts.timetable, opts.paper, now);
  const data = paper?.data || input;
  const wide = { boardRadius: LIMITS.farRadius, alightRadius: LIMITS.farRadius };
  // The trips on the map, whether a bus comes or not. Slow, so with a timetable only when it does not have the answer.
  let map = null;
  const onMap = () => {
    if (map) return map;
    const find = (radii) => {
      const cands = candidateTrips(data, from, to, { walkEst, lessWalk, ...radii });
      return { cands, tcands: transferCandidates(data, from, to, { walkEst, directs: cands, ...radii }), radii };
    };
    map = find({ boardRadius: LIMITS.boardRadius, alightRadius: LIMITS.alightRadius });
    if (!map.cands.length && !map.tcands.length) map = find(wide);
    map.guesses = guessItems(map.cands, map.tcands);
    return map;
  };
  const direct = walkEst(from, to);

  // Live budget: maxLiveStops in total, each stop once per plan; api.fetchLive holds the 15 s per-stop floor.
  // Round 1 asks the stops that tell most about the lines that could help, round 2 the stops where the best trips of
  // the buses that really come are boarded (and what is still unknown).
  const live = new Map(), asked = [];
  let closed = false; // the rounds are over: a late answer would change the options without a reason
  const ask = async (codes) => {
    asked.push(...codes);
    const all = Promise.all(codes.map((code) => Promise.resolve().then(() => deps.fetchLive(code)).then((r) => { if (!closed) live.set(code, r); }, () => {})));
    await (paper && deps.sleep ? Promise.race([all, deps.sleep(LIMITS.liveWaitMs)]) : all);
    stale();
  };
  let ends = endsOf(data, from, to, paper ? { boardRadius: LIMITS.boardRadius, alightRadius: LIMITS.alightRadius } : onMap().radii, walkEst);
  const search = { now, bufferSec, lessWalk, within: paper ? LATER_MS : Infinity, latest: paper ? now + SOON_MS : Infinity, keep: new Set() };
  let prefer = null; // the bus on screen for each option
  const onScreen = (map) => {
    prefer = map;
    search.keep = new Set(map?.values() || []);
    if (paper) search.stay = new Set([...(map?.keys() || [])].map((id) => id.split(':').slice(0, 2).join(':')));
  };
  onScreen(opts.prefer);
  // The bus on screen, also when the trip now starts from another stop.
  const preferOf = (id, rows) => prefer?.get(id) ?? (paper && rows?.find((d) => search.keep.has(d.key))?.key) ?? null;
  const gone = new Map();
  const minuteOf = paper && ((ms) => opts.paper.wallOf(ms).min);
  const busesNow = () => {
    const b = knownBuses(data, live);
    if (!paper) return b;
    const errs = [], out = withPaper(data, b, live, paper.trips, { now, minuteOf, gone, errs });
    search.checked = live.size > 0;
    if (errs.length) search.rough = errs.reduce((x, y) => x + y, 0) / errs.length;
    return out;
  };
  // Which stops to ask, once some buses are known: where the best trips are boarded, and what is still unknown.
  const untold = !paper || data.routes.some((r) => !paper.trips.has(r.code) && r.stops.some((c) => ends.start.has(c) || ends.end.has(c)));
  const next = (n) => {
    const unknown = (untold ? onMap().guesses : []).filter((g) => g.codes.some((c) => !buses.has(c))).map((g) => ({ ...g, weight: g.weight * UNKNOWN_WEIGHT }));
    return chooseStops([...confirmItems(trips, ends.start, now), ...unknown], n, asked);
  };
  let buses = busesNow();
  let trips = paper ? tripsWith(data, ends, buses, search) : [];
  if (paper && !trips.length) { // nothing near runs soon: a farther stop, as searchTrips does
    const far = endsOf(data, from, to, wide, walkEst);
    trips = tripsWith(data, far, buses, search);
    if (trips.length || onMap().radii === wide) ends = far;
  }
  let tplain = []; // no bus known yet: the best trips on the map, asked where their buses are boarded
  // The options to show for `trips`, with what is known at this moment.
  const optionsNow = () => {
    const chosen = differentTrips(paper ? sureTrips(trips, new Set(prefer?.keys() || []), prefer === opts.prefer) : trips, LIMITS.maxResults);
    // With no trip to time, the ones on the map are shown without a time: a line with no bus now, or a wait that is not known.
    const of = (kind) => chosen.filter((x) => x.kind === kind).map((x) => candOf(data, x));
    // With a timetable that is only for a line it does not have, at a stop that did not answer: any other is known not to come.
    const unknown = (route, stop) => !paper || (!paper.lines.has(route.lineCode) && !live.has(stop.code));
    const picks = chosen.length ? of('direct') : shortlist(onMap().cands.filter((c) => asked.includes(c.board.code) && unknown(c.route, c.board)));
    const tpicks = chosen.length ? of('transfer') : tplain.filter((c) => unknown(c.a.route, c.a.board) || unknown(c.b.route, c.b.board));
    const nearWalk = direct <= LIMITS.walkOnlyFallbackSec && deps.walkEstimate(from, to).meters <= FAR_WALK_M;
    const later = paper && !chosen.length && !nearWalk && (onMap().cands.length || onMap().tcands.length) ? { nextBus: nextBusOf(paper, gone, from, to, { now, bufferSec, tools: opts.paper, walk: deps.walkEstimate }) } : null;
    // The options, and the next bus when there is none now. A line without a time is no reason to say that nothing else comes.
    const answer = (its) => ({ itineraries: its, ...(later && !its.some((i) => i.kind !== 'walk' && (i.arriveAt != null || !later.nextBus)) ? { ...later, reason: 'no-bus-now' } : {}) });

    const walkFor = (a, b) => cache.get(wKey(a, b))?.v || deps.walkEstimate(a, b);
    const assemble = () => {
      let its = picks.map((c) => {
        const boardDeps = rowsAt(buses, c.route, c.bi, live.get(c.board.code), now, c.ai, true);
        return buildDirect(c, {
          boardRes: live.get(c.board.code) ?? null, alightRes: live.get(c.alight.code) ?? null, boardDeps,
          walkTo: walkFor(from, c.board), walkFrom: walkFor(c.alight, to), from, to,
          bufferSec, now, prefer: preferOf(`${c.route.code}:${c.board.code}:${c.alight.code}`, boardDeps),
        });
      });
      const tits = tpicks.map((c) => {
        const boardDeps = rowsAt(buses, c.a.route, c.a.bi, live.get(c.a.board.code), now, c.a.ai, true);
        return buildTransfer(c, {
          boardRes: live.get(c.a.board.code) ?? null, changeRes: live.get(c.b.board.code) ?? null, alightRes: live.get(c.b.alight.code) ?? null, boardDeps,
          changeDeps: rowsAt(buses, c.b.route, c.b.bi, live.get(c.b.board.code), now, c.b.ai),
          walkTo: walkFor(from, c.a.board), walkFrom: walkFor(c.b.alight, to),
          changeWalk: c.x1.code === c.x2.code ? null : deps.walkEstimate(c.x1, c.x2), // straight-line estimate: no OSRM leg
          from, to, bufferSec, isNow: true, now, prefer: preferOf(transferId(c), boardDeps),
        });
      }).filter((t) => t.status !== 'none' && !(paper && t.transfer.waitMaxSec != null)); // the timetable knows every bus: no guess at the wait
      its.push(...hideWeakTransfers(its, tits));
      if (its.some((i) => i.arriveAt != null)) its = its.filter((i) => i.arriveAt != null); // no time: no place next to one that has it
      // On foot (Kostas, TEL-451 topic 2, 2026-12-15, TEL-173): up to 1 km it is offered, and first. Farther it is
      // shown last, and only when it arrives before every bus with a known time (2026-12-24), or when there is none.
      let walkIt = direct <= LIMITS.walkOnlyFallbackSec ? walkItinerary(walkFor(from, to), from, to, now) : null;
      const timed = its.filter((i) => i.arriveAt != null);
      if (walkIt && !isNearWalk(walkIt) && timed.length) {
        if (timed.some((i) => i.arriveAt < walkIt.arriveAt + 60000)) walkIt = null;
        else return [...rankItineraries(its, { lessWalk }).slice(0, LIMITS.maxResults - 1), walkIt];
      }
      if (walkIt && isNearWalk(walkIt) && !lessWalk) { // short walk: buses that do not beat it are noise
        its = its.filter((i) => i.arriveAt != null && i.arriveAt < walkIt.arriveAt - 60000);
      }
      if (walkIt) its.push(walkIt);
      return rankItineraries(its, { lessWalk }).slice(0, LIMITS.maxResults);
    };
    return { picks, tpicks, answer: () => answer(assemble()), assemble };
  };

  // The timetable's trips at once, while the stops are asked. Then they are on screen, and stay as on a refresh.
  if (paper && trips.length && !(opts.refresh ?? prefer?.size)) {
    const early = optionsNow().answer();
    onScreen(new Map(early.itineraries.filter((i) => i.kind !== 'walk').map((i) => [i.id, busLegOf(i).key])));
    if (opts.onUpdate && early.itineraries.some((i) => i.kind !== 'walk' || isNearWalk(i))) {
      opts.onUpdate({ ...res, ...early, pending: early.itineraries.length });
      await deps.sleep?.(0); // so that the screen is drawn before the next search
      stale();
    }
  }
  await ask(trips.length ? next(LIMITS.firstLiveStops) : chooseStops(onMap().guesses, LIMITS.firstLiveStops));
  buses = busesNow();
  trips = tripsWith(data, ends, buses, search);
  const heard = !paper || live.size > 0; // no stop of round 1 answered: the timetable is the answer, no more waiting
  if (heard && trips.length) await ask(next(LIMITS.maxLiveStops - asked.length));
  else if (heard) {
    const { cands, tcands } = onMap();
    const plain = shortlist(cands, new Set(asked), LIMITS.maxLiveStops - (tcands.length ? 1 : 0));
    tplain = shortlistTransfers(tcands, new Set([...asked, ...plain.map((c) => c.board.code)]));
    const codes = new Set([...plain.map((c) => c.board.code), ...tplain.flatMap((c) => [c.a.board.code, c.b.board.code]), ...plain.map((c) => c.alight.code)]);
    await ask([...codes].filter((c) => !asked.includes(c)).slice(0, LIMITS.maxLiveStops - asked.length));
  }
  buses = busesNow();
  trips = tripsWith(data, ends, buses, { ...search, listed: true });
  closed = true;
  res.liveTotal = asked.length;
  res.liveFailed = asked.filter((c) => !live.has(c)).length;
  const { picks, tpicks, answer, assemble } = optionsNow();

  // Precise walking legs, requested in rank order so the best result settles first.
  const first = assemble();
  const entries = new Map();
  for (const it of first) {
    const legs = it.kind === 'walk' ? [[from, to]] : [[from, busLegOf(it).board], [busLegsOf(it).at(-1).alight, to]];
    for (const [a, b] of legs) if (entries.size < LIMITS.maxOsrmLegs || entries.has(wKey(a, b))) entries.set(wKey(a, b), walkLeg(deps, cache, a, b));
  }
  const open = () => [...entries.values()].filter((e) => !e.v).length;
  let finished = false, queued = false;
  const emit = () => {
    if (finished || queued || !opts.onUpdate || opts.signal?.aborted) return;
    queued = true;
    Promise.resolve().then(() => { queued = false; if (!finished && !opts.signal?.aborted) opts.onUpdate({ ...res, ...answer(), pending: open() }); });
  };
  emit();
  for (const e of entries.values()) e.p.then(emit);
  await Promise.all([...entries.values()].map((e) => e.p));
  finished = true;
  stale();

  Object.assign(res, answer());
  if (!res.itineraries.length && !res.reason) res.reason = !picks.length && !tpicks.length ? whyNoCandidates(data, from, to) : 'no-route';
  return res;
}
