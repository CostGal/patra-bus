// Saving a trip on the way (TEL-514): is the bus we wait for still coming, will the change work, and if not, what else.
// Pure: no DOM, no storage, and no network but the deps handed in. js/guide.js (step by step) asks and shows the answers.
// It only says what the answers of the stops prove. It never changes the trip by itself: the rider's tap does.
import {
  LIMITS, buildDirect, buildTransfer, candOf, confOf, driftOf, endsOf, knownBuses, offsetsOf, paperOf,
  positions, rowsAt, tripsWith, walkLeg, withPaper,
} from './trip.js';

export const LATE_SEC = 180;            // later than we first said by this much: worth telling
export const BETTER_MS = 5 * 60000;     // another route is offered next to the next bus only when it wins this much
const DUE_MS = 75000;                   // a live bus this close when last seen has passed, if the stop stops listing it
const OVERDUE_MS = 5 * 60000;           // a scheduled bus runs late more than early: not before this
const LISTED_MS = 20 * 60000;           // as js/trip.js: a stop lists at least the buses due this soon
const SAME_LIVE_MS = 4 * 60000;         // the same bus under another code: a live one …
const SAME_EARLY_MS = 3 * 60000, SAME_LATE_MS = 10 * 60000; // … and a scheduled one, that turned live
const ON_BOARD_STOPS = 5;               // stops asked for a new route from inside the bus
const MOVE_MS = 30000;                  // … and it must not say «get off» for a stop that is only seconds away

// ---------------------------------------------------------------- one bus at one stop

// What we know of the bus of a leg at the stop where it is boarded. A time that is only a guess is no promise: at = null.
export function track(leg) {
  const known = leg.departAt != null && (leg.departSource !== 'estimated' || !!leg.vehicleCode);
  return {
    routeCode: String(leg.routeCode), code: leg.vehicleCode || null, at: known ? leg.departAt : null, live: leg.departSource === 'live',
    first: known && leg.departSource !== 'estimated' ? leg.departAt : null, // the time the rider was told
    misses: 0, fetchedAt: 0, until: 0, codes: new Set(), terminus: leg.boardIndex === 0,
  };
}

const rowsOf = (m, res) => res.vehicles.filter((v) => String(v.routeCode) === m.routeCode)
  .map((v) => ({ code: v.vehicleCode ? String(v.vehicleCode) : null, at: res.fetchedAt + v.etaSec * 1000, live: !!v.live, v }))
  .sort((a, b) => a.at - b.at);

// A new answer of the stop. notBefore: with no bus chosen yet, the first one that can be caught.
export function follow(m, res, notBefore = 0) {
  if (!res || res.fetchedAt <= m.fetchedAt) return m; // the same answer again
  const rows = rowsOf(m, res);
  let x = m.code ? rows.find((r) => r.code === m.code) : null;
  if (!x && m.at == null) x = rows.find((r) => r.at >= notBefore) || null;
  // Not a bus that was listed next to ours before: that is another one.
  if (!x && m.at != null) {
    const near = (r) => { const d = r.at - m.at; return m.live ? Math.abs(d) <= SAME_LIVE_MS : d >= -SAME_EARLY_MS && d <= SAME_LATE_MS; };
    x = rows.filter((r) => near(r) && !(r.code && m.codes.has(r.code)) && (!m.live || r.live)).sort((a, b) => Math.abs(a.at - m.at) - Math.abs(b.at - m.at))[0] || null;
  }
  for (const r of rows) if (r.code && r !== x) m.codes.add(r.code);
  m.fetchedAt = res.fetchedAt;
  // until when this answer would list our bus; a first stop lists only the next one or two
  m.until = Math.max(res.fetchedAt + LISTED_MS, ...(m.terminus ? [] : res.vehicles.map((v) => res.fetchedAt + v.etaSec * 1000)));
  if (!x) { m.misses++; return m; }
  Object.assign(m, { at: x.at, live: x.live, code: x.code, first: m.first ?? x.at, misses: 0 });
  return m;
}

// 'none': no bus known. 'coming'. 'overdue': its scheduled time went by and it is not seen yet. 'passed': it was live, it
// was due and the stop has dropped it. 'unshown': scheduled, and still nothing 5′ later. 'unseen': dropped before its time.
export function stateOf(m, now) {
  if (m.at == null) return 'none';
  if (m.live) {
    if (m.misses < 2) return 'coming';
    if (m.at <= m.fetchedAt + DUE_MS) return 'passed';
    return m.misses >= 3 ? 'unseen' : 'coming';
  }
  if (m.misses >= 2 && now >= m.at + OVERDUE_MS) return 'unshown';
  if (m.misses && now >= m.at) return 'overdue';
  return m.misses >= 3 && m.at < m.until - SAME_EARLY_MS ? 'unseen' : 'coming';
}
export const isGone = (state) => state === 'passed' || state === 'unshown' || state === 'unseen';
export const lateSec = (m) => (m.first == null || m.at == null || m.misses ? 0 : (m.at - m.first) / 1000);

// The next bus of the same line at the same stop, from `after` on, that is not ours: { code, at, live, v } or null.
export function nextOf(m, res, after) {
  if (!res) return null;
  return rowsOf(m, res).find((r) => r.at >= after && (r.code && m.code ? r.code !== m.code : m.at == null || Math.abs(r.at - m.at) > 60000)) || null;
}

// «Ανέβηκα»: which bus was that? Ours, unless another one of the line was at the stop at that moment.
export function boardedBus(m, res, now) {
  const ours = m.at == null ? null : { code: m.code, at: m.at, live: m.live };
  const all = [...(ours ? [ours] : []), ...(res ? rowsOf(m, res).filter((r) => !ours || r.code !== m.code) : [])];
  return all.reduce((best, r) => (!best || Math.abs(r.at - now) < Math.abs(best.at - now) - 30000 ? r : best), null);
}

// ---------------------------------------------------------------- the change

// arrive: { at, live } where you get off; b: the second bus (track); walkSec between the two stops.
// 'ok' | 'tight' | 'lost' | null (not known). sure: both buses are live.
export function changeNow({ arrive, b, walkSec, now }) {
  if (!arrive || b.at == null) return null;
  const sure = arrive.live && b.live, left = Math.max(0, (arrive.at - now) / 1000);
  const marginSec = (b.at - arrive.at) / 1000 - walkSec;
  const state = stateOf(b, now);
  if (state === 'passed') return arrive.at - now > 45000 ? { kind: 'lost', sure: true, marginSec } : { kind: 'tight', sure, marginSec };
  if (isGone(state)) return { kind: 'lost', sure: false, marginSec };
  const doubt = sure ? 10 + left * 0.04 : arrive.live || b.live ? 90 + left * 0.06 : 150 + left * 0.06;
  return { kind: marginSec < -doubt ? 'lost' : marginSec < (sure ? 45 : 30) ? 'tight' : 'ok', sure, marginSec };
}

// «Lost» only after two answers in a row say so, and back only after two that do not. stamp: when both answers came.
export function judge(memo, c, stamp) {
  if (!c) return memo.shown || null;
  if (stamp !== memo.stamp) {
    memo.stamp = stamp;
    memo.hits = c.kind === 'lost' ? Math.max(0, memo.hits || 0) + 1 : Math.min(0, memo.hits || 0) - 1;
  }
  const lost = memo.hits >= 2 || (memo.shown?.kind === 'lost' && memo.hits > -2);
  return (memo.shown = lost ? { ...c, kind: 'lost' } : c.kind === 'lost' ? { ...c, kind: 'tight' } : c);
}

// ---------------------------------------------------------------- another route, from inside the bus

// bus: { routeCode, alightIndex, alightCode, at: ms at that stop (where the rider was to get off), live, vehicleCode, passed: index of the last stop passed or -1 }
// → itineraries whose first bus is this one, best first: get off at some stop ahead and walk, or take another line.
// They start at the next stop with no walk. opts as planTrips: { deps, now, timetable, paper, lessWalk, walkCache, signal }
export async function planOnBoard(input, bus, to, { deps, now = Date.now(), timetable = null, paper: tools = null, lessWalk = false, walkCache = new Map(), signal = null } = {}) {
  const paper = paperOf(input, timetable, tools, now), data = paper?.data || input;
  const route = data.routeByCode.get(String(bus.routeCode));
  if (!route) return [];
  // The order of the stops is not sure (or the timetable turned the route round): only the stop the rider already knows
  // to get off at is safe, or «get off at …» could be a stop that is behind.
  const sure = confOf(route) >= LIMITS.lowConfidence && route.stops[bus.alightIndex] === String(bus.alightCode);
  const alight = sure ? bus.alightIndex : route.stops.indexOf(String(bus.alightCode));
  if (alight < 1 || bus.at < now + MOVE_MS) return [];
  const off = offsetsOf(route), base = off[alight];
  const times = off.map((o) => bus.at + (o - base) * 1000);
  let next = sure ? Math.min(alight - 1, (bus.passed ?? -1) + 1) : alight - 1; // the stop the search starts from
  while (next < alight - 1 && times[next] < now + MOVE_MS) next++;
  times[next] = Math.max(times[next], now);
  if (!sure) times.forEach((_, i) => { if (i > alight) times[i] = Infinity; });
  const drift = off.map((o) => driftOf(Math.abs(o - base)) + (bus.live ? 0 : 60));
  const mine = { key: 'mine', vehicleCode: bus.vehicleCode || null, live: !!bus.live, t0: times[0], seen: new Map([[alight, bus.at]]), liveAt: new Set(bus.live ? [alight] : []), times, drift };
  const from = data.stopByCode.get(route.stops[next]);
  const walkEst = (a, b) => deps.walkEstimate(a, b).seconds;
  const ends = endsOf(data, from, to, { boardRadius: 1, alightRadius: LIMITS.alightRadius }, walkEst);
  ends.start = new Map([[from.code, 0]]);

  const live = new Map(), asked = new Set(), gone = new Map();
  const minuteOf = paper && ((ms) => tools.wallOf(ms).min);
  const search = () => {
    const known = knownBuses(data, live);
    const buses = paper ? withPaper(data, known, live, paper.trips, { now, minuteOf, gone }) : known;
    buses.set(route.code, [mine]);
    return { buses, trips: tripsWith(data, ends, buses, { now, bufferSec: 0, lessWalk, checked: live.size > 0 }).filter((x) => x.bus === mine && Number.isFinite(x.arriveAt)) };
  };
  const ask = async (codes) => {
    const list = [...new Set(codes)].filter((c) => !asked.has(c)).slice(0, ON_BOARD_STOPS - asked.size);
    list.forEach((c) => asked.add(c));
    const all = Promise.all(list.map((c) => Promise.resolve().then(() => deps.fetchLive(c)).then((r) => { live.set(c, r); }, () => {})));
    await (deps.sleep ? Promise.race([all, deps.sleep(LIMITS.liveWaitMs)]) : all);
    if (signal?.aborted) throw aborted();
    return list.length;
  };
  // Where the second bus of each good trip is boarded, one stop per line.
  const changesOf = (trips, n) => {
    const seen = new Set();
    return trips.filter((x) => x.rb && !seen.has(x.rb.lineCode) && seen.add(x.rb.lineCode)).slice(0, n).map((x) => x.x2.code);
  };
  let { buses, trips } = search();
  if (paper) {
    await ask(changesOf(trips, 3));
    ({ buses, trips } = search());
    if (await ask(changesOf(trips, 2))) ({ buses, trips } = search());
  } else { // no timetable: which lines could take you on, by the map alone
    await ask(guesses(data, route, next, times, ends, walkEst));
    ({ buses, trips } = search());
  }

  const row = (bi, ai) => ({ key: 'mine', vehicleCode: mine.vehicleCode, live: mine.live, source: mine.live ? 'live' : 'scheduled', departAt: times[bi], fetchedAt: now,
    rideSec: (times[ai] - times[bi]) / 1000, rideSource: 'estimate', driftSec: drift[ai] });
  const streets = new Map(); // where to get off for good → the walk from there along the streets
  const walkFor = (stop) => streets.get(stop.code) || deps.walkEstimate(stop, to);
  const zero = { seconds: 0, meters: 0, geometry: null, source: 'estimate' };
  const make = (x) => {
    const c = candOf(data, x), same = { walkTo: zero, from, to, bufferSec: 0, now };
    if (x.kind === 'direct') return buildDirect(c, { ...same, boardDeps: [row(x.bi, x.ai)], walkFrom: walkFor(c.alight) });
    return buildTransfer(c, {
      ...same, isNow: true, boardDeps: [row(x.bi, x.ai)], changeDeps: rowsAt(buses, x.rb, x.k, live.get(x.x2.code), now, x.l),
      walkFrom: walkFor(c.b.alight), changeWalk: c.x1.code === c.x2.code ? null : deps.walkEstimate(c.x1, c.x2),
    });
  };
  const lines = new Set(), picked = [];
  for (const x of trips) { // one per line
    if (picked.length >= LIMITS.maxResults) break;
    const line = x.rb?.lineCode ?? '', it = lines.has(line) ? null : make(x);
    if (it?.arriveAt == null || it.transfer?.waitMaxSec != null) continue; // no time, no promise
    lines.add(line);
    picked.push(x);
  }
  if (deps.walkRoute) {
    await Promise.all(picked.map(async (x) => {
      const stop = data.stopByCode.get((x.rb || x.route).stops[x.rb ? x.l : x.ai]);
      streets.set(stop.code, await walkLeg(deps, walkCache, stop, to).p);
    }));
    if (signal?.aborted) throw aborted();
  }
  return picked.map(make).sort((a, b) => a.arriveAt - b.arriveAt);
}

const aborted = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

// The stops worth asking when no bus is known: for each line, where along the way ahead it could take the rider on.
function guesses(data, route, next, times, ends, walk) {
  const best = new Map(); // line → { code, cost }
  for (let j = next + 1; j < route.stops.length; j++) {
    const x1 = data.stopByCode.get(route.stops[j]);
    if (!x1 || !Number.isFinite(times[j])) continue;
    for (const x2 of data.stops) {
      if (Math.abs(x2.lat - x1.lat) > 0.003 || Math.abs(x2.lng - x1.lng) > 0.004) continue;
      const sec = x2 === x1 ? 0 : walk(x1, x2);
      if (sec > LIMITS.transferWalkM) continue; // 1.3 m/s over streets 1.3 times longer: a second for each straight metre
      for (const rb of data.routesByStop.get(x2.code) || []) {
        if (rb.lineCode === route.lineCode) continue;
        const k = positions(rb).get(x2.code)[0], off = offsetsOf(rb);
        for (let l = k + 1; l < rb.stops.length; l++) {
          const w = ends.end.get(rb.stops[l]);
          if (w === undefined) continue;
          const cost = times[j] / 1000 + sec * 1.2 + off[l] - off[k] + w * 1.2;
          if (!(best.get(rb.lineCode)?.cost <= cost)) best.set(rb.lineCode, { code: x2.code, cost });
        }
      }
    }
  }
  return [...best.values()].sort((a, b) => a.cost - b.cost).slice(0, ON_BOARD_STOPS).map((x) => x.code);
}

// ---------------------------------------------------------------- what to offer

// Up to two rows, the soonest arrival first. next: { …nextOf, arriveAt } or null; its: itineraries, maybe a few minutes old;
// current: when the trip as it is now arrives (null: it does not work any more). riding: the first bus of `its` is the one
// you are on; shiftMs: how much later it comes now than when they were made.
export function offers({ next, its = [], current = null, riding = false, shiftMs = 0, now }) {
  const usable = [];
  for (const it of its) {
    if (it.arriveAt == null) continue;
    const buses = it.legs.filter((l) => l.kind === 'bus'), b = buses[riding ? 1 : 0];
    if (!b) { // no other bus: the walk ends later for every minute you wait, or your bus is late
      usable.push({ it, arriveAt: riding ? it.arriveAt + shiftMs : now + it.legs.reduce((a, l) => a + l.seconds, 0) * 1000 });
      continue;
    }
    const before = it.legs[it.legs.indexOf(b) - 1], walkMs = before?.kind === 'walk' ? before.seconds * 1000 : 0;
    const there = riding ? it.legs[0].arriveAt + shiftMs + walkMs : now + walkMs * 0.8; // when you can be at that bus's stop
    if (b.departAt < there || (next?.code && b.vehicleCode === next.code)) continue;
    usable.push({ it, arriveAt: it.arriveAt });
  }
  const other = usable.sort((x, y) => x.arriveAt - y.arriveAt)[0] || null;
  const bar = Math.min(next?.arriveAt ?? Infinity, current ?? Infinity);
  const out = [];
  if (next) out.push({ kind: 'next', at: next.at, live: next.live, arriveAt: next.arriveAt, bus: next });
  if (other && (bar === Infinity || other.arriveAt <= bar - BETTER_MS)) out.push({ kind: 'route', ...other });
  return out.sort((a, b) => (a.arriveAt ?? Infinity) - (b.arriveAt ?? Infinity));
}
