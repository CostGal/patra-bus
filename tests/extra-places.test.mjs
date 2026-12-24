// TEL-497: the places only our map has, in the search.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchPlaces, toPlace } from '../web/js/extra-places.js';
import { addExtra } from '../web/js/geocode.js';
import { CITIES } from '../web/js/cities.js';
import { PLACES } from '../web/js/map-style.js';

const near = { lat: 38.2, lng: 21.7 };
const list = [['Coffee Island', 'cafe', 38.3, 21.7], ['Coffee Island', 'cafe', 38.201, 21.7], ['Ταβέρνα Καλαντζής', 'restaurant', 38.2, 21.7], ['Το Χωριό', 'restaurant', 38.2, 21.71]].map(toPlace);
const found = (q) => matchPlaces(list, q, near).map((p) => p.name);

test('matchPlaces: the start of any word, Greek or Latin letters, nearest first', () => {
  assert.deepEqual(matchPlaces(list, 'coffee', near).map((p) => p.lat), [38.201, 38.3]);
  assert.deepEqual(found('καλαντ'), ['Ταβέρνα Καλαντζής']);
  assert.deepEqual(found('kalantzis'), ['Ταβέρνα Καλαντζής']);
  assert.deepEqual(found('χωριο'), ['Το Χωριό']);
});

test('matchPlaces: nothing for two letters, a letter mistake or another name', () => {
  for (const q of ['co', '', 'κολαντζ', 'φαρμακειο']) assert.deepEqual(found(q), []);
});

test('addExtra: not what the others already have; the nearest stop tells branches apart', () => {
  const extra = matchPlaces(list, 'coffee', near);
  const osm = { kind: 'place', name: 'COFFEE ISLAND', subtitle: 'Καφέ', lat: 38.2012, lng: 21.7 };
  const stops = [{ displayName: 'Ερμού', lat: 38.3001, lng: 21.7 }];
  assert.deepEqual(addExtra([osm], extra, 'coffee', stops), [osm, { kind: 'place', name: 'Coffee Island', subtitle: 'Καφέ · στάση Ερμού', lat: 38.3, lng: 21.7 }]);
});

test('addExtra: before a street that only looks like it, after one that is it', () => {
  const road = (name) => ({ kind: 'place', name, subtitle: 'Οδός', lat: 38, lng: 21, road: true });
  const order = (name) => addExtra([road(name)], matchPlaces(list, 'καλαντζ', near), 'καλαντζ').map((p) => p.name);
  assert.deepEqual(order('Καζαντζάκη'), ['Ταβέρνα Καλαντζής', 'Καζαντζάκη']);
  assert.deepEqual(order('Καλαντζή'), ['Καλαντζή', 'Ταβέρνα Καλαντζής']);
});

for (const [id, file] of [['patra', 'places.json'], ['corfu', 'corfu/places.json']]) {
  test(`${id}: places.json is inside the city and every kind has a label`, () => {
    const { places } = JSON.parse(readFileSync(new URL(`../web/data/${file}`, import.meta.url)));
    const b = CITIES[id].bbox;
    assert.ok(places.length > 150);
    for (const [name, cls, lat, lng] of places) {
      assert.ok(name && lat > b.south && lat < b.north && lng > b.west && lng < b.east, name);
      assert.ok(Object.values(PLACES).flat().includes(cls) && toPlace([name, cls, lat, lng]).type, cls);
    }
  });
}
