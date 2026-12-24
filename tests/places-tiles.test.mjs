// TEL-497: the places the map lacks outside the centre. The script's choice, the committed tiles and the map layers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { pickPlaces, placeName, sameName } from '../scripts/build-places.mjs';
import { tileOf } from '../scripts/build-houses.mjs';
import { addPlaces, PLACES } from '../web/js/map-style.js';
import { CITIES } from '../web/js/cities.js';

const M = 1 / 111000; // about a metre, in degrees of latitude
const row = (primary, north = 0, more = {}) => ({ names: { primary }, basic_category: 'cafe', confidence: 0.95, lat: 38.2 + north * M, lng: 21.7, ...more });
const own = (name, north = 0, cls = 'cafe') => ({ name, cls, lat: 38.2 + north * M, lng: 21.7 });
const names = (rows, map = []) => pickPlaces(rows, map).map((p) => p.name);

test('placeName: cuts what is not the name, refuses what the map cannot write', () => {
  assert.equal(placeName('Pontikonisi Hotel | Corfu'), 'Pontikonisi Hotel');
  assert.equal(placeName('Μεϊδάνης - Κατάστημα Κέρκυρας'), 'Μεϊδάνης');
  assert.equal(placeName('Goody’s  Burger House'), 'Goody’s Burger House');
  for (const bad of ['', null, '☕ Cafe', 'кафе', '24', 'A very long description of a shop and everything it sells']) assert.equal(placeName(bad), null);
});

test('sameName: Greek and Latin spellings meet, words like «καφέ» do not count', () => {
  assert.ok(sameName('Hotel Nefeli', 'Νεφέλη'));
  assert.ok(sameName('Μαθιός', 'Mathios Grill'));
  assert.ok(!sameName('Καφέ Λάκης', 'Καφέ Δεκ'));
  assert.ok(!sameName('Ταβέρνα Ο Μύλος', 'Ταβέρνα Ο Νίκος'));
});

test('pickPlaces: only sure, open, useful places', () => {
  assert.deepEqual(names([row('Αύρα')]), ['Αύρα']);
  assert.deepEqual(names([row('Αύρα', 0, { confidence: 0.6 }), row('Κύμα', 40, { operating_status: 'permanently_closed' }), row('Δρ. Τάδε', 80, { basic_category: 'hospital' })]), []);
});

test('pickPlaces: nothing the map already has, nothing twice', () => {
  assert.deepEqual(names([row('Avra')], [own('Αύρα', 100)]), []);
  assert.deepEqual(names([row('Αύρα')], [own('Κύμα', 10)]), []); // same kind on the same spot: renamed
  assert.deepEqual(names([row('Αύρα')], [own('Κύμα', 100)]), ['Αύρα']);
  assert.deepEqual(names([row('Αύρα'), row('ΑΥΡΑ', 400, { confidence: 0.9 })]), ['Αύρα']);
  assert.equal(names([row('Coffee Island'), row('Coffee Island', 900)]).length, 2); // a chain
});

test('pickPlaces: not in the centre, and not from a pile on one point', () => {
  const busy = Array.from({ length: 15 }, (_, i) => own(`Κάτι ${i}`, 60 + i * 5, 'bank'));
  assert.deepEqual(names([row('Αύρα')], busy), []);
  assert.deepEqual(names([row('Αύρα')], busy.slice(1)), ['Αύρα']);
  assert.deepEqual(names([row('Αύρα'), row('Κύμα'), row('Βράχος')]), []);
});

for (const [id, dir] of [['patra', 'places'], ['corfu', 'corfu/places']]) {
  test(`${id}: tiles are inside the city, small, and of kinds the map draws`, async () => {
    const { VectorTile } = await import('@mapbox/vector-tile');
    const { default: Pbf } = await import('pbf');
    const root = new URL(`../web/data/${dir}/14/`, import.meta.url);
    const b = CITIES[id].bbox;
    const [x0, y0] = tileOf(b.west, b.north), [x1, y1] = tileOf(b.east, b.south);
    const known = new Set(Object.values(PLACES).flat());
    let count = 0;
    for (const x of readdirSync(root)) {
      for (const f of readdirSync(new URL(`${x}/`, root))) {
        const y = parseInt(f, 10);
        assert.ok(+x >= x0 && +x <= x1 && y >= y0 && y <= y1, `${x}/${y} outside`);
        const body = readFileSync(new URL(`${x}/${f}`, root));
        assert.ok(body.length < 20 * 1024, `${x}/${y}: ${body.length} bytes`);
        const { places } = new VectorTile(new Pbf(body)).layers;
        for (let i = 0; i < places.length; i++) {
          const p = places.feature(i).properties;
          assert.ok(p.name && known.has(p.class), JSON.stringify(p));
        }
        count += places.length;
      }
    }
    assert.ok(count > 150, `${count} places`);
  });
}

test('addPlaces: ours go under every label of the map, one source per city', () => {
  const ctx = new Proxy({}, { get: () => () => {}, set: () => true });
  globalThis.document = { baseURI: 'https://example.test/patra-bus/', createElement: () => ({ getContext: () => ctx }) };
  globalThis.Path2D = class {};
  const layers = [{ id: 'arrows', type: 'symbol' }, { id: 'building', type: 'fill' }, { id: 'street-names', type: 'symbol' }, { id: 'label_other', type: 'symbol' }], sources = {};
  const map = {
    getSource: () => ({}), getStyle: () => ({ layers: [...layers] }), getLayer: (id) => layers.find((l) => l.id === id), hasImage: () => false, addImage: () => {},
    addSource: (id, s) => { sources[id] = s; }, addLayer: (l, before) => layers.splice(layers.findIndex((x) => x.id === before), 0, l),
  };
  addPlaces(map, 'light', 'el');
  assert.deepEqual(layers.map((l) => l.id), ['arrows', 'building', 'places-patra', 'places-patra-shop', 'places-corfu', 'places-corfu-shop', 'street-names', 'tel-places', 'tel-places-shop', 'label_other']);
  assert.deepEqual(sources['places-corfu'].tiles, ['https://example.test/patra-bus/data/corfu/places/{z}/{x}/{y}.pbf']);
  assert.equal(layers[2]['source-layer'], 'places');
  delete globalThis.document; delete globalThis.Path2D;
});
