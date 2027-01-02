// TEL-524: the city's known places in the search, by the name people use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchLandmarks, toLandmark } from '../web/js/landmarks.js';
import { joinLandmarks, placeType, searchPlaces } from '../web/js/geocode.js';
import { CITIES } from '../web/js/cities.js';
import { pickLandmarks } from '../scripts/build-landmarks.mjs';

const read = (f) => JSON.parse(readFileSync(new URL(`../web/data/${f}`, import.meta.url), 'utf8'));
const rows = { patra: read('landmarks.json').places, corfu: read('corfu/landmarks.json').places };
const first = (id, q) => matchLandmarks(rows[id].map(toLandmark), q, CITIES[id].center)[0]?.name;

test('known places are found the way people write them', () => {
  for (const [id, q, name] of [
    ['patra', 'Πανεπιστήμιο Πατρων', 'Πανεπιστημιούπολη Πατρών'],
    ['patra', 'Πανεπιστήμιο της Πάτρας', 'Πανεπιστημιούπολη Πατρών'],
    ['patra', 'πανεπιστημιο', 'Πανεπιστημιούπολη Πατρών'],
    ['patra', 'πανπιστημιο πατρων', 'Πανεπιστημιούπολη Πατρών'], // a letter missing
    ['patra', 'παν/μιο πατρων', 'Πανεπιστημιούπολη Πατρών'],
    ['patra', 'panepistimio patron', 'Πανεπιστημιούπολη Πατρών'],
    ['patra', 'University of Patras', 'Πανεπιστημιούπολη Πατρών'],
    ['patra', 'νοσοκομείο ρίου', 'Πανεπιστημιακό Γενικό Νοσοκομείο Πατρών "Παναγία η Βοήθεια"'],
    ['patra', 'λιμάνι', 'Λιμάνι Πάτρας (Πορθμείο)'],
    ['patra', 'πλ. Όλγας', 'Πλατεία Εθνικής Αντιστάσεως (Όλγας)'],
    ['patra', 'ρίο πανεπιστήμιο', 'Πανεπιστημιούπολη Πατρών'],
    ['patra', 'γέφυρα ρίου', 'Γέφυρα Ρίου - Αντιρρίου'],
    ['patra', 'εφορία', 'ΔΟΥ Πατρών'],
    ['patra', 'βέσο μάρε', 'Veso Mare'],
    ['patra', '20ο δημοτικό', '20ο Δημοτικό Σχολείο Πατρών'],
    ['corfu', 'αεροδρόμιο', 'Διεθνής Αερολιμένας Κέρκυρας «Ιωάννης Καποδίστριας»'],
    ['corfu', 'παλιό φρούριο', 'Παλαιό Φρούριο'],
    ['corfu', 'mon repos', 'Μον Ρεπό'],
  ]) assert.equal(first(id, q), name, q);
  for (const q of ['', 'πα', 'ασδφγη', 'Κορίνθου 121']) assert.equal(first('patra', q), undefined, q);
});

test('searchPlaces: found with Photon down, above the stops that only look like it', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (u) => {
    if (!String(u).endsWith('landmarks.json')) throw new Error('offline');
    return { ok: true, status: 200, json: async () => read('landmarks.json') };
  };
  try {
    const out = await searchPlaces('Πανεπιστήμιο Πατρων', { data: { stops: [] } });
    assert.equal(out[0].name, 'Πανεπιστημιούπολη Πατρών');
    assert.equal(out[0].exact, true);
    assert.equal(out.offline, true);
    assert.ok(!('names' in out[0]) && !('sure' in out[0]));
  } finally { globalThis.fetch = real; }
});

test('joinLandmarks: one row per place, in either language; a street with the same name stays', () => {
  const l = { kind: 'place', name: 'Άγιος Ανδρέας', names: ['Άγιος Ανδρέας', 'St. Andrew'], lat: 38.24, lng: 21.73, sure: true };
  const at = (name, more) => ({ kind: 'place', name, lat: 38.2401, lng: 21.7301, ...more });
  const road = at('Άγιος Ανδρέας', { road: true });
  assert.deepEqual(joinLandmarks([l], [at('St. Andrew'), road]).map((p) => p.name), ['Άγιος Ανδρέας', 'Άγιος Ανδρέας']);
  assert.deepEqual(joinLandmarks([{ ...l, sure: false }], [at('Άλλο')]).map((p) => p.name), ['Άλλο', 'Άγιος Ανδρέας']); // only looks like it: last
});

test('pickLandmarks: known kinds inside the city, each place once, the ones with other names first', () => {
  const box = { south: 38, north: 39, west: 21, east: 22 };
  const p = (name, cls, sub, lat = 38.2) => ({ name, layer: 'poi', cls, sub, lat, lng: 21.7 });
  const { rows: out, missing } = pickLandmarks([
    p('Άγιος Α', 'place_of_worship', 'christian'), p('Λιμάνι', 'ferry_terminal', 'ferry_terminal'), p('Λιμάνι', 'ferry_terminal', 'ferry_terminal', 38.203),
    p('Καφέ', 'cafe', 'cafe'), p('Έξω', 'museum', 'museum', 40), p('ΕΡΜΟΥ', 'bus', 'bus_stop'), p('Πλατεία Όλγας', 'park', 'park'),
  ], { Λιμάνι: ['Πορθμείο'], Χαμένο: ['Χ'] }, box, [['Γέφυρα', '', 38.3, 21.7, '', ['Γεφύρι']]]);
  assert.deepEqual(out.map((r) => r.slice(0, 2)), [['Λιμάνι', 'amenity/ferry_terminal'], ['Γέφυρα', ''], ['Άγιος Α', 'amenity/place_of_worship'], ['Πλατεία Όλγας', 'place/square']]);
  assert.deepEqual(missing, ['Χαμένο']);
});

for (const id of ['patra', 'corfu']) {
  test(`${id}: landmarks.json is inside the city and every kind has a label`, () => {
    const b = CITIES[id].bbox;
    assert.ok(rows[id].length > 300);
    for (const [name, tag, lat, lng] of rows[id]) {
      assert.ok(name && lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east, name);
      const [osm_key, osm_value] = tag.split('/');
      assert.ok(!tag || placeType({ osm_key, osm_value }), tag);
    }
  });
}
