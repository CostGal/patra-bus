// The last bus back from a trip's destination (TEL-512), so nobody is left there at night. Pure: no DOM, no network, no
// clock. It searches the timetable the other way with js/trip-search.js. A wrong «last bus» strands someone, so when in
// doubt it gives an earlier time, or nothing at all.
// When it is said, and when not (Kostas, 2026-12-25: «δεν βγάζει νόημα πάντα»):
//   yes: the last bus back leaves within SOON_MS of your arrival, or before it. Any day, any hour.
//   no:  it leaves later than that; the trip is only a walk; you can walk back (1 km); the trip goes to your saved home, or was
//        turned round (js/app.js); a line with gaps in our timetable could still take you back later.
import { nearestStops } from './geo.js';
import { LIMITS, FAR_WALK_M } from './trip.js';
import { searchTrips, offsetsOf } from './trip-search.js';
import { wallOf, addDays, msOf, coversDay, dataAt, busesAt } from './timetable.js';

// Off for users until the winter timetable is read again after the holidays (docs/FRONTEND.md); on in the dev version.
export const BACK_CHECKED = false;

const MIN = 60000;
export const SOON_MS = 240 * MIN;
const DAY_END = 1440 + 240;   // the buses after midnight belong to the day before (the first one of a day leaves at 04:55)
const CHANGE_MS = 10 * MIN;   // a missed change is the end of it: this much time between the two buses, not the usual margin
const EARLY_MIN = 3, EARLY_PART = 0.15; // a time at a later stop is our estimate: we say it this much earlier …
const ROUND_MS = 5 * MIN;     // … and down to 5′
const DOUBT_MS = 45 * MIN;    // a later bus that we are not sure of, this much after the last sure one: say nothing
const PART_MS = 8 * 60 * MIN;
// Lines with trips or stops missing from the timetable (docs/FRONTEND.md): never the last bus we name. The value is until when a
// missing bus may still pass (minutes of the day): its last departure on the operator's page and 45′ for the ride. 118 has no hours.
export const GAPS = { 118: Infinity, 302: 1345, 502: 1290, 606: 1305, 607: 930, 701: 1425, 702: 1425 };

// The day a time belongs to: until 04:00 it is still the day before.
const dayOf = (ms) => { const w = wallOf(ms); return w.min < DAY_END - 1440 ? addDays(w.ymd, -1) : w.ymd; };

// What the timetable says about the way back from an itinerary's end to its start, that day. Slow (a search of the whole
// day), so js/app.js keeps it: the same for every itinerary with the same backKey(). null: nothing to say.
export const backKey = (it) => { const [a, b] = [it.legs[0].from, it.legs.at(-1).to]; return `${dayOf(it.arriveAt)}|${a.lat},${a.lng}|${b.lat},${b.lng}`; };
export function findBack(data, tt, it, { walk }) {
  const home = it.legs[0].from, away = it.legs.at(-1).to, ymd = dayOf(it.arriveAt);
  if (!tt || !coversDay(tt, ymd) || walk(away, home).meters <= FAR_WALK_M) return null;
  const noon = msOf(ymd, 720), d = dataAt(data, tt, noon), all = busesAt(d, tt, noon);
  const sure = new Map([...all].filter(([c]) => {
    const r = d.routeByCode.get(c);
    return !(r.lineCode in GAPS) && (r.confidence ?? 0) >= LIMITS.lowConfidence; // an uncertain stop order
  }));
  const last = lastTrip(d, sure, ymd, away, home, walk, safe);
  if (!last) return null;
  const most = lastTrip(d, all, ymd, away, home, walk, () => true); // the last one if every doubt turned out well
  const lines = linesBetween(data, away, home);
  const until = Math.max(-1, ...Object.keys(GAPS).filter((l) => lines.has(l)).map((l) => GAPS[l]));
  return { last, latest: most.leaveAt, until: until < 0 ? -Infinity : msOf(ymd, 0) + until * MIN };
}

// back: findBack()'s answer for it. → null, or { gone, at, atTerminus, lineCode, stopName }: at = when to be at the stop
// (ms), null when not known; gone = it leaves before you can be there.
export function backNote(back, it) {
  if (!back || it.kind === 'walk' || it.arriveAt == null) return null;
  const { last, latest, until } = back;
  const gone = last.leaveAt < it.arriveAt;
  if (!gone && last.leaveAt - it.arriveAt > SOON_MS) return null;
  if (gone ? until >= it.arriveAt || latest >= it.arriveAt : until > last.busAt || latest - last.leaveAt > DOUBT_MS) return null;
  const at = gone && latest - last.leaveAt > DOUBT_MS ? null : last.at; // it is gone in any case, we only do not know when
  return { gone, at, atTerminus: last.leg.bi === 0, lineCode: last.leg.route.lineCode, stopName: last.leg.board.displayName || last.leg.board.name };
}

function lastTrip(d, buses, ymd, from, to, walk, ok) {
  const start = msOf(ymd, DAY_END - 1440);
  let at = msOf(ymd, DAY_END), part = PART_MS; // the end of the day first: the whole day is slow
  for (let n = 0; n < 16 && at > start; n++) {
    const found = searchTrips(d, buses, from, to, { mode: 'arrive', at, horizonMs: Math.min(part, at - start), walk });
    if (!found.length) { if (part >= at - start) return null; part = Infinity; continue; }
    const c = found.filter(ok).sort((a, b) => b.leaveAt - a.leaveAt)[0];
    if (c) {
      const leg = c.kind === 'transfer' ? c.a : c;
      const busAt = c.leaveAt + (c.walkToEst + LIMITS.bufferSec) * 1000;
      const early = Math.max(EARLY_MIN * MIN, offsetsOf(leg.route)[leg.bi] * 1000 * EARLY_PART);
      const be = leg.bi === 0 ? busAt : Math.floor((busAt - early) / ROUND_MS) * ROUND_MS;
      return { leg, busAt, at: be, leaveAt: c.leaveAt - (busAt - be) };
    }
    at = Math.min(...found.map((x) => x.arriveAt)) - 1;
  }
  return null;
}

// A trip you can count on: no walk over 1 km, and time at the change.
function safe(c) {
  if (c.walkM > FAR_WALK_M) return false;
  if (c.kind !== 'transfer') return true;
  const wait = c.arriveAt - c.leaveAt - (c.walkToEst + LIMITS.bufferSec + c.rideEst + c.walkXEst + c.walkFromEst) * 1000;
  return wait >= CHANGE_MS;
}

// The lines with a stop near both places, in any direction.
function linesBetween(data, a, b) {
  const near = (p) => new Set(nearestStops(data.stops, p, { limit: 1e9, maxMeters: LIMITS.boardRadius }).flatMap(({ stop }) => (data.routesByStop.get(stop.code) || []).map((r) => r.lineCode)));
  const there = near(b);
  return new Set([...near(a)].filter((l) => there.has(l)));
}
