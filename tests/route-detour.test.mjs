// TEL-439: a route whose stop order has one stop in the wrong place draws its road to that stop and back, and the
// stop's arrow on the map (map-stops.js) is read on that U-turn (Corfu 247 pointed east instead of south).
// This guards routes.json of both cities with the same check scripts/build-routes.mjs repairs with (repairOrder):
// a route with confidence >= ARROWS (the routes that give arrows) may not have a stop that saves REORDER_GAIN_M of
// straight line in another place, unless it is listed here. The list may only get shorter:
// - a route with such a stop that is not listed fails (a rebuild made the order worse: look before adding it);
// - a listed route that no longer has one fails too (remove its line).
// A route the build left as it was because the road disagreed (flag "out-of-order kept") stays listed, saying why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repairOrder, K } from '../scripts/build-routes.mjs';
import { buildIndex } from '../web/js/data.js';
import { stopBearings } from '../web/js/map-stops.js';

const ARROWS = 0.5; // map-stops.js stopBearings() reads only routes at or above this confidence

// Starting list: 2026-12-05, routes.json on main (route code -> the stops out of place). Codes are strings.
// 2026-12-05 (TEL-439 rebuild): Corfu 3, 94 and Patras 7025, 7026, 8032 repaired and removed. The routes below were
// rebuilt in a dry run too and kept their order, because the road (OSRM route) disagrees with the straight-line move:
const DETOUR = {
  patra: {
    7021: ['125'],                              // road 256 m shorter, but the side test gets worse (8/6 -> 7/7)
    8033: ['852'],                              // road only 18 m shorter
    '018': ['279', '400', '269', '420', '429'], // road 168 m longer (the 3 moves tried); conf 0.54, order ratio 1.66
  },
  corfu: {
    2: ['2858'],          // road 441 m longer
    5: ['228', '224'],    // road 1163 m longer
    6: ['230'],           // road 137 m longer, side test worse (9/2 -> 7/4)
    86: ['422', '470'],   // road 858 m longer
    210: ['265'],         // road 604 m longer
  },
};
const DIR = { patra: '../web/data/', corfu: '../web/data/corfu/' };
const read = (city, f) => JSON.parse(readFileSync(new URL(DIR[city] + f, import.meta.url), 'utf8'));

function outOfPlace(city) {
  const stops = new Map(read(city, 'stops.json').map((s) => [String(s.code), { code: String(s.code), lat: s.latitude, lng: s.longitude }]));
  const out = {};
  for (const r of Object.values(read(city, 'routes.json').routes)) {
    if (!(r.confidence >= ARROWS)) continue;
    const pts = r.stops.map(String).filter((c) => stops.has(c)).map((c) => stops.get(c));
    const { moves } = repairOrder(pts, pts.map((_, i) => i), { max: Infinity });
    if (moves.length) out[String(r.code)] = moves.map((m) => pts[m.stop].code).sort();
  }
  return out;
}

for (const city of Object.keys(DETOUR)) {
  const now = outOfPlace(city);
  const listed = DETOUR[city];

  test(`route detours (${city}): no route that gives arrows has a stop out of place unless listed`, () => {
    const extra = Object.keys(now).filter((c) => !(c in listed));
    assert.deepEqual(extra, [], `out of place now, not listed: ${extra.map((c) => `${c} [${now[c]}]`).join(', ')}. ` +
      `Run build-routes for them, or list them here saying why (gain >= ${K.REORDER_GAIN_M} m)`);
  });

  test(`route detours (${city}): every listed route still has its stop out of place (else remove its line)`, () => {
    const fixed = Object.keys(listed).filter((c) => !(c in now));
    assert.deepEqual(fixed, [], `no longer out of place: ${fixed.join(', ')}; remove them from DETOUR`);
  });
}

test('route detours: the list holds only string stop codes, no duplicates', () => {
  for (const routes of Object.values(DETOUR)) {
    for (const codes of Object.values(routes)) {
      assert.ok(codes.every((c) => typeof c === 'string'));
      assert.equal(new Set(codes).size, codes.length);
    }
  }
});

// The arrow TEL-439 is about: Corfu 247 (Mon Repos, 2A to Kanoni), 75° (east) while 3/94 had it out of place. It
// becomes a check once neither route is listed in DETOUR any more (until then it is skipped, saying so). 193° is the
// direction from the stop before (246) to the stop after (248), ± TOL.
// Not here (TEL-441, map-stops.js): the arrow of 209 across the road, and Patras 862 / Corfu 32381, whose routes keep
// their order (the road disagrees with moving their stop), so their arrows are not about the stop order.
const TOL = 35;
const FIXED = { city: 'corfu', stop: '247', routes: ['3', '94'], deg: 193, opposite: '209' };
const angle = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const bearingsOf = (city) => stopBearings(buildIndex(read(city, 'stops.json'), read(city, 'lines.json'), read(city, 'routes.json')), read(city, 'shapes.json'));
const waiting = FIXED.routes.filter((r) => r in DETOUR[FIXED.city]);

test(`stop arrow (${FIXED.city} ${FIXED.stop}) points ~${FIXED.deg}° ± ${TOL}`, { skip: waiting.length ? `routes ${waiting.join(', ')} not rebuilt yet` : false }, () => {
  const a = bearingsOf(FIXED.city).get(FIXED.stop);
  assert.ok(a != null, `${FIXED.stop} has no arrow`);
  assert.ok(angle(a, FIXED.deg) <= TOL, `${FIXED.stop} points ${a}°, expected ${FIXED.deg}° ± ${TOL}`);
});

test(`stop arrow (${FIXED.city} ${FIXED.stop}) points the other way from ${FIXED.opposite} across the road`, { skip: 'το βέλος της 209 είναι θέμα του map-stops.js, TEL-441' }, () => {
  const b = bearingsOf(FIXED.city);
  const a = b.get(FIXED.stop), o = b.get(FIXED.opposite);
  assert.ok(a != null && o != null && angle(a, o) >= 120, `${FIXED.stop} ${a}° and ${FIXED.opposite} ${o}° do not point opposite ways`);
});
