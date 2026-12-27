// The whole timetable of a line (TEL-450): which routes make up each line's two ways, which day each tab shows, and the
// departures of a day. Pure: no DOM, no network, no storage. The file and the services of a day: js/timetable.js.
import { wallOf, addDays, serviceOf, coversDay, tripsOf } from './timetable.js';

// line, its routes, the line number the bus shows on the way back, that way's routes. The first route is the usual one.
// By hand, from the operator's line pages: the number of the way back is not in the data (609 comes back for 601 and 608).
// tests/line-times.test.mjs fails when a route of timetable.json is in none of them.
const GROUPS = [
  ['101', ['1014'], '104', ['1043']],
  ['102', ['1025', '1026'], '104', ['1041']],
  ['103', ['1032'], '104', ['1042']],
  ['111', ['1111']],
  ['201', ['2015', '2016'], '202', ['2021', '2022']],
  ['301', ['3015', '3018'], '303', ['3031', '3032']],
  ['302', ['3019']],
  ['401', ['4011'], '402', ['4021']],
  ['501', ['5014', '5011'], '503', ['5034', '5031']],
  ['601', ['6011', '60112', '60114', '60113'], '609', ['6091']],
  ['602', ['6021'], '610', ['6102']],
  ['606', ['6067']],
  ['608', ['6081'], '609', ['6093']],
  ['702', ['70145', '7024'], '701', ['70144', '70242', '7061']],
  ['801', ['8011', '8015', '8012'], '804', ['8041', '8043', '8047', '8070', '8071']],
  ['803', ['8031'], '804', ['8044', '8045']],
  ['901', ['9011'], '902', ['9021']],
].map(([code, out, back, backRoutes]) => ({ code, ways: [{ code, routes: out }, ...(back ? [{ code: back, routes: backRoutes }] : [])] }));

// What the file does not have, so the screen says it (scripts/build-timetable.mjs -v lists what was left out).
export const NO_BACK = new Set(['302', '606']);  // the operator lists a way back; the app has no route for it
export const PARTIAL = new Set(['702']);         // some trips match no route of the app

export const lineGroups = () => GROUPS;
// '601' → { group, way: 0 }; '609' → the 601, on its way back; null for a line without times.
export function findLine(code) {
  for (const way of [0, 1]) {
    const group = GROUPS.find((g) => g.ways[way]?.code === String(code));
    if (group) return { group, way };
  }
  return null;
}
// Lines of the city with no times at all.
export function linesWithout(data) {
  const known = new Set(GROUPS.flatMap((g) => g.ways.map((w) => w.code)));
  return data.lines.map((l) => l.code).filter((c) => !known.has(c));
}

export const DAY_KINDS = ['weekday', 'saturday', 'sunday'];
const KIND = { weekday: 'weekday', holiday: 'weekday', saturday: 'saturday', sunday: 'sunday' };
// The date behind each tab: today under the service it runs with, and for the others the next ordinary day of that kind.
// → { today: kind | null, days: Map(kind → 'YYYY-MM-DD') }; empty when the file is too old.
export function dayTabs(tt, now) {
  const days = new Map();
  const { ymd } = wallOf(now);
  if (!coversDay(tt, ymd)) return { today: null, days };
  const dow = new Date(`${ymd}T12:00:00Z`).getUTCDay();
  const today = KIND[serviceOf(tt, ymd).use] || (dow === 0 ? 'sunday' : dow === 6 ? 'saturday' : 'weekday');
  days.set(today, ymd);
  for (let d = 1; d <= 28 && days.size < DAY_KINDS.length; d++) {
    const x = addDays(ymd, d);
    if (tt.special?.[x] || !coversDay(tt, x)) continue;
    const kind = KIND[serviceOf(tt, x).use];
    if (!days.has(kind)) days.set(kind, x);
  }
  return { today, days };
}

// The departures of one way on a day: [{ min, route, v }] in time order; v = 0 for the usual route of that day, then
// 1, 2… for the others, in the order of GROUPS.
export function departures(tt, way, ymd) {
  const trips = tripsOf(tt, ymd);
  return way.routes.filter((r) => trips.has(r))
    .flatMap((route, v) => trips.get(route).map((min) => ({ min, route, v })))
    .sort((a, b) => a.min - b.min || a.v - b.v);
}
export const nextOf = (deps, nowMin) => deps.find((d) => d.min >= nowMin) || null;
// By hour of the day: [[5, [dep, …]], …]. The bus of midnight stays last, under 24.
export function byHour(deps) {
  const rows = new Map();
  for (const d of deps) { const hh = Math.floor(d.min / 60); (rows.get(hh) || rows.set(hh, []).get(hh)).push(d); }
  return [...rows];
}
