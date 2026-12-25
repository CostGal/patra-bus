// Trips from the timetable (TEL-509): which buses take you from A to B around a time. It knows when every bus passes, so
// it picks the trips by their times and not the stops by their distance. Pure: no DOM, no network, no clock.
// js/timetable.js gives the data (dataAt) and the buses (busesAt) and turns what comes back into itineraries with
// buildDirect / buildTransfer of js/trip.js.
import { nearestStops } from './geo.js';
import { LIMITS, FAR_WALK_M, confOf } from './trip.js';

const MIN = 60000;
export const LATER_MS = 60 * MIN;  // leave: a trip that arrives this much after the best one is no help
export const EARLIER_MS = 45 * MIN; // arrive: nor one that leaves this much before the best one
const XFER_SEC = 300;              // a change must win 5′ (as rankItineraries and hideWeakTransfers of js/trip.js)
const WALK_X = 0.2;                // a minute on foot costs 0.2′ more than one on the bus: decides between equal times
const LESS_WALK_X = 3;             // … and 3′ more with «Λιγότερο περπάτημα»
const TRIP_X = 0.05;               // of two trips that arrive together, the one that leaves later
const FAR_SEC = 4 * 3600;          // over 1 km on foot: after every other trip
const LEG_FALLBACK_SEC = 90;       // as js/trip.js
const ANY = 1e9;

// Spare seconds between getting off bus A and being able to take bus B, without the walk: 1′, and up to 2′ more for a
// long ride. The same as connect() of js/trip.js: the trip on screen must catch the bus found here (tests/trip-search).
const marginSec = (rideA) => 60 + Math.min(120, rideA * 0.1);

const offsets = new WeakMap(); // route → seconds from its first stop to each stop
export function offsetsOf(route) {
  let o = offsets.get(route);
  if (!o) {
    o = [0];
    for (let i = 1; i < route.stops.length; i++) o.push(o[i - 1] + (route.legSec?.[i - 1] ?? LEG_FALLBACK_SEC));
    offsets.set(route, o);
  }
  return o;
}

const around = new WeakMap(); // stops → Map(code → the stops within a change on foot)
function changeStops(data, stop) {
  let m = around.get(data.stops);
  if (!m) around.set(data.stops, (m = new Map()));
  if (!m.has(stop.code)) m.set(stop.code, nearestStops(data.stops, stop, { limit: ANY, maxMeters: LIMITS.transferWalkM }));
  return m.get(stop.code);
}

// The first bus of a sorted list that leaves the first stop at `t` or later (index).
function firstFrom(list, t) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < t) lo = mid + 1; else hi = mid; }
  return lo;
}

// buses: Map route code → sorted times (ms) of departure from the route's first stop.
// opts: { mode: 'leave' | 'arrive', at: ms, horizonMs, walk: (a, b) → { seconds, meters }, bufferSec, lessWalk, max,
//   notBefore: ms, no trip starts earlier }
//   leave: start at `at` or later, the earliest arrival first. arrive: be there by `at`, the latest start first.
// → up to `max` different trips, best first: candidates of js/trip.js (candidateTrips / transferCandidates) with
//   leaveAt, arriveAt (ms) and walkM. Different = other lines, or the same lines with other buses.
export function searchTrips(data, buses, from, to, opts) {
  const near = search(data, buses, from, to, opts, LIMITS.boardRadius);
  return near.length ? near : search(data, buses, from, to, opts, LIMITS.farRadius);
}

function search(data, buses, from, to, { mode = 'leave', at, horizonMs, walk, bufferSec = LIMITS.bufferSec, lessWalk = false, max = LIMITS.maxResults, notBefore = -Infinity }, radius) {
  const arrive = mode === 'arrive';
  const lo = Math.max(notBefore, arrive ? at - horizonMs : at), hi = arrive ? at : at + horizonMs; // every bus of a trip is inside
  const wx = lessWalk ? LESS_WALK_X : WALK_X;
  const onFoot = walk(from, to).seconds;
  const ends = (p, toStop) => new Map(nearestStops(data.stops, p, { limit: ANY, maxMeters: radius })
    .filter(({ stop }) => data.routesByStop.has(stop.code))
    .map(({ stop }) => { const w = toStop ? walk(p, stop) : walk(stop, p); return [stop.code, { sec: w.seconds, m: w.meters }]; }));
  const access = ends(from, true), egress = ends(to, false);
  if (!access.size || !egress.size) return [];

  // Where to get off, for a rider on `route` at each stop: [the soonest at the end, the least walking] of the stops after it.
  const tails = new Map();
  const tailOf = (route) => {
    let tail = tails.get(route);
    if (tail === undefined) {
      tail = null;
      if (buses.get(route.code)?.length && route.stops.some((c) => egress.has(c))) {
        const off = offsetsOf(route);
        let soon = null, low = null;
        tail = new Array(route.stops.length);
        for (let i = route.stops.length - 1; i >= 0; i--) {
          tail[i] = soon && (soon === low ? [soon] : [soon, low]);
          const e = egress.get(route.stops[i]);
          if (!e) continue;
          const x = { i, sec: e.sec, m: e.m, cost: off[i] + e.sec * (1 + wx) };
          if (!soon || x.cost < soon.cost) soon = x;
          if (!low || x.m < low.m) low = x;
        }
      }
      tails.set(route, tail);
    }
    return tail;
  };

  // Second buses from a stop: [{ route, j, stop, sec, m, tail }]. Of one route, a stop farther on foot stays only when
  // the bus is easier to catch there.
  const links = new Map();
  const linksOf = (code) => {
    let out = links.get(code);
    if (out) return out;
    out = [];
    const here = data.stopByCode.get(code), byRoute = new Map();
    for (const { stop } of changeStops(data, here)) { // nearest first
      const w = stop.code === code ? { seconds: 0, meters: 0 } : walk(here, stop);
      for (const route of data.routesByStop.get(stop.code) || []) {
        const tail = tailOf(route);
        if (!tail) continue;
        route.stops.forEach((c, j) => {
          if (c !== stop.code || !tail[j]) return;
          const slack = offsetsOf(route)[j] - w.seconds;
          if (byRoute.get(route) >= slack) return;
          byRoute.set(route, slack);
          out.push({ route, j, stop, sec: w.seconds, m: w.meters, tail: tail[j] });
        });
      }
    }
    links.set(code, out);
    return out;
  };

  const found = [];
  let bound = Infinity; // the cost a trip must beat to be of any help: moves down as better trips are found
  const spreadSec = (arrive ? EARLIER_MS : LATER_MS) / 1000;
  const costOf = (leaveAt, arriveAt, walkSec, walkM, change) => (arrive ? at - leaveAt : arriveAt - at) / 1000
    + ((arriveAt - leaveAt) / 1000) * TRIP_X + walkSec * wx + (change ? XFER_SEC : 0) + (walkM > FAR_WALK_M ? FAR_SEC : 0);

  // Every pair of (where to get on, where to get off), the first that stays within 1 km on foot being enough.
  const pick = (boards, tail, a, depA, ride, xSec, xM, second) => {
    let best = null;
    for (const b of boards) for (const e of tail) {
      const offE = second ? second.off[e.i] : a.off[e.i], depE = second ? second.dep : depA;
      const arriveAt = depE + (offE + e.sec) * 1000;
      if (arrive && arriveAt > at) continue;
      if (b.sec + e.sec + xSec + ride(b, e) >= onFoot) continue; // walking straight there is no worse
      const leaveAt = depA + (a.off[b.i] - b.sec - bufferSec) * 1000;
      const m = b.m + e.m + xM;
      const cost = costOf(leaveAt, arriveAt, b.sec + e.sec + xSec, m, !!second);
      if (!best || cost < best.cost) best = { cost, leaveAt, arriveAt, m, b, e };
      if (m <= FAR_WALK_M) return best;
    }
    return best;
  };
  const keep = (x) => { found.push(x); if (x.cost + spreadSec < bound) bound = x.cost + spreadSec; };

  const firsts = data.routes.filter((r) => buses.get(r.code)?.length && r.stops.some((c) => access.has(c)));
  // Two passes: the trips with one bus set the bound, so the many with two are cut early.
  for (const change of [false, true]) {
    for (const route of firsts) {
      const off = offsetsOf(route), a = { route, off }, list = buses.get(route.code);
      const start = route.stops.findIndex((c) => access.has(c));
      let last = route.stops.length - 1;
      if (!change) { while (last > start && !egress.has(route.stops[last])) last--; if (last === start) continue; }
      const k0 = firstFrom(list, lo - off[off.length - 1] * 1000), k1 = firstFrom(list, hi - off[start] * 1000 + 1);
      for (let n = 0; n < k1 - k0; n++) {
        const dep = list[arrive ? k1 - 1 - n : k0 + n]; // from the chosen time outwards
        let soon = null, low = null, boards = null, seen = null, direct = null;
        for (let i = start; i <= last; i++) {
          const code = route.stops[i], here = dep + off[i] * 1000;
          if (here > hi) break;
          if (boards) {
            // the least a trip through here can cost
            const floor = arrive ? (at - soon.leaveAt) / 1000 : (here - at) / 1000 + (change ? XFER_SEC : 0);
            if (!arrive && floor > bound) break;
            if (floor <= bound) {
              if (!change) {
                const e = egress.get(code);
                if (e) {
                  const x = pick(boards, [{ i, sec: e.sec, m: e.m }], a, dep, (b, y) => off[y.i] - off[b.i], 0, 0, null);
                  if (x && (!direct || x.cost < direct.cost)) direct = x;
                }
              } else {
                for (const l of linksOf(code)) {
                  if (l.route.lineCode === route.lineCode) continue;
                  const offB = offsetsOf(l.route), listB = buses.get(l.route.code);
                  const rideA = off[i] - off[Math.min(soon.i, low.i)];
                  const kb = firstFrom(listB, here + (l.sec + marginSec(rideA) - offB[l.j]) * 1000);
                  const depB = listB[kb];
                  if (depB === undefined || depB + offB[l.j] * 1000 > hi) continue;
                  const x = pick(boards, l.tail, a, dep, (b, e) => off[i] - off[b.i] + offB[e.i] - offB[l.j], l.sec, l.m, { off: offB, dep: depB });
                  if (!x || x.cost > bound) continue;
                  // the pair of buses is one trip, whichever stop you change at: the best one stays
                  seen ||= new Map();
                  const was = seen.get(l.route);
                  if (!was || x.cost < was.cost || (x.cost === was.cost && l.m < was.l.m)) seen.set(l.route, { ...x, i, l, depB });
                }
              }
            }
          }
          const w = access.get(code);
          if (!w || here - (w.sec + bufferSec) * 1000 < lo) continue;
          const b = { i, sec: w.sec, m: w.m, leaveAt: here - (w.sec + bufferSec) * 1000, cost: w.sec * (1 + wx) - (arrive ? off[i] : w.sec) };
          if (!soon || b.cost < soon.cost) soon = b;
          if (!low || b.m < low.m) low = b;
          boards = soon === low ? [soon] : [soon, low];
        }
        if (direct) keep({ ...direct, a: route, depA: dep });
        for (const x of seen?.values() || []) keep({ ...x, a: route, depA: dep });
      }
    }
  }
  return choose(found.filter((x) => x.cost <= bound || x.m > FAR_WALK_M).sort((x, y) => x.cost - y.cost), { max, arrive })
    .map((x) => candidate(data, x, access, egress));
}

// The best trips that are really different, from a list with the best first. First one trip per pair of lines, where two
// trips with a change share no bus; a place that is still empty goes to the same lines with other buses.
function choose(sorted, { max, arrive }) {
  const out = [];
  const bus = (x) => (x.l ? [`${x.a.code}@${x.depA}`, `${x.l.route.code}@${x.depB}`] : [`${x.a.code}@${x.depA}`]);
  const lines = (x) => (x.l ? `${x.a.lineCode}>${x.l.route.lineCode}` : x.a.lineCode);
  const limit = (arrive ? EARLIER_MS : LATER_MS);
  const late = (x) => (arrive ? out[0].leaveAt - x.leaveAt : x.arriveAt - out[0].arriveAt) > limit;
  const weak = (x) => x.l && out.some((y) => !y.l && y.m <= FAR_WALK_M && (arrive ? y.leaveAt >= x.leaveAt - XFER_SEC * 1000 : y.arriveAt <= x.arriveAt + XFER_SEC * 1000));
  for (const again of [false, true]) {
    for (const x of sorted) {
      if (out.length >= max) return out;
      if (out.includes(x) || (out.length && (late(x) || weak(x)))) continue;
      const mine = bus(x);
      if (out.some((y) => ((again || (x.l && y.l)) && bus(y).some((c) => mine.includes(c))) || (!again && lines(y) === lines(x)))) continue;
      out.push(x);
    }
  }
  return out;
}

function candidate(data, x, access, egress) {
  const stop = (r, i) => data.stopByCode.get(r.stops[i]);
  const part = (route, bi, ai) => ({ route, board: stop(route, bi), alight: stop(route, ai), bi, ai, nStops: ai - bi, rideEst: offsetsOf(route)[ai] - offsetsOf(route)[bi] });
  const end = x.l ? x.l.route : x.a;
  const both = {
    walkToEst: access.get(x.a.stops[x.b.i]).sec, walkFromEst: egress.get(end.stops[x.e.i]).sec,
    cost: x.cost, leaveAt: x.leaveAt, arriveAt: x.arriveAt, walkM: x.m,
  };
  if (!x.l) return { ...part(x.a, x.b.i, x.e.i), ...both, confidence: confOf(x.a) };
  const a = part(x.a, x.b.i, x.i), b = part(x.l.route, x.l.j, x.e.i);
  return {
    kind: 'transfer', x1: a.alight, x2: b.board, xferMeters: x.l.stop.code === a.alight.code ? 0 : x.l.m, walkXEst: x.l.sec, a, b, ...both,
    rideEst: a.rideEst + b.rideEst, minConf: Math.min(confOf(x.a), confOf(x.l.route)),
  };
}
