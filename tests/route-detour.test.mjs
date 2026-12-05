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
const DETOUR = {
  patra: {
    7021: ['125'], 7025: ['921'], 7026: ['921'], 8032: ['4512'], 8033: ['852'],
    '018': ['279', '400', '269', '420', '429'],
  },
  corfu: {
    2: ['2858'], 3: ['247'], 5: ['228', '224'], 6: ['230'], 86: ['422', '470'], 94: ['247'], 210: ['265'],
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

// The arrows TEL-439 is about. Each becomes a check once none of its routes is listed in DETOUR any more (until then
// it is skipped, saying so). deg: the direction from the stop before to the stop after it, ± TOL; `opposite`: the stop
// across the road, whose arrow must point the other way.
const TOL = 30;
const ARROW_FIXED = [
  { city: 'corfu', stop: '247', routes: ['3', '94'], deg: 193, opposite: '209' }, // Mon Repos, 2A to Kanoni
  { city: 'corfu', stop: '32381', routes: ['6'], deg: 115 },                     // ΙΚΑ ΠΡΟΣ ΠΟΛΗ
  { city: 'patra', stop: '862', routes: ['8032', '8033'], deg: 203 },             // ΒΟΤΣΗ
];
const angle = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const bearingsOf = (() => {
  const memo = new Map();
  return (city) => {
    if (!memo.has(city)) memo.set(city, stopBearings(buildIndex(read(city, 'stops.json'), read(city, 'lines.json'), read(city, 'routes.json')), read(city, 'shapes.json')));
    return memo.get(city);
  };
})();

for (const f of ARROW_FIXED) {
  const waiting = f.routes.filter((r) => r in DETOUR[f.city]);
  test(`stop arrow (${f.city} ${f.stop}) points ~${f.deg}°${f.opposite ? `, against ${f.opposite}` : ''}`, { skip: waiting.length ? `routes ${waiting.join(', ')} not rebuilt yet` : false }, () => {
    const b = bearingsOf(f.city);
    const a = b.get(f.stop);
    assert.ok(a != null, `${f.stop} has no arrow`);
    assert.ok(angle(a, f.deg) <= TOL, `${f.stop} points ${a}°, expected ${f.deg}° ± ${TOL}`);
    if (f.opposite) {
      const o = b.get(f.opposite);
      assert.ok(o != null && angle(a, o) >= 120, `${f.stop} ${a}° and ${f.opposite} ${o}° do not point opposite ways`);
    }
  });
}
