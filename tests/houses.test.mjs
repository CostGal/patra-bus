// TEL-497: the houses OpenStreetMap lacks. The script's filters, the committed tiles and the map layers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, statSync } from 'node:fs';
import { areaM2, isMissingHouse, tileOf } from '../scripts/build-houses.mjs';
import { addHouses } from '../web/js/map-style.js';
import { CITIES } from '../web/js/cities.js';

// A square of `m` metres near Patras.
const square = (m) => {
  const dy = m / 110574, dx = m / (111320 * Math.cos((38.2 * Math.PI) / 180));
  return { type: 'Polygon', coordinates: [[[21.7, 38.2], [21.7 + dx, 38.2], [21.7 + dx, 38.2 + dy], [21.7, 38.2 + dy], [21.7, 38.2]]] };
};

test('isMissingHouse: only houses OpenStreetMap lacks, and no sheds', () => {
  assert.ok(Math.abs(areaM2(square(10).coordinates) - 100) < 1);
  const ms = [{ dataset: 'Microsoft ML Buildings' }];
  assert.equal(isMissingHouse({ sources: ms, geometry: square(10) }), true);
  assert.equal(isMissingHouse({ sources: ms, geometry: square(4) }), false);
  assert.equal(isMissingHouse({ sources: [{ dataset: 'OpenStreetMap' }], geometry: square(10) }), false);
  assert.equal(isMissingHouse({ sources: [...ms, { dataset: 'OpenStreetMap' }], geometry: square(10) }), false);
  assert.equal(isMissingHouse({ sources: [], geometry: square(10) }), false);
});

for (const [id, dir] of [['patra', 'houses'], ['corfu', 'corfu/houses']]) {
  test(`${id}: tiles are inside the city and small`, () => {
    const root = new URL(`../web/data/${dir}/14/`, import.meta.url);
    const b = CITIES[id].bbox;
    const [x0, y0] = tileOf(b.west, b.north), [x1, y1] = tileOf(b.east, b.south);
    const tiles = readdirSync(root).flatMap((x) => readdirSync(new URL(`${x}/`, root)).map((f) => ({ x: +x, y: parseInt(f, 10), size: statSync(new URL(`${x}/${f}`, root)).size })));
    assert.ok(tiles.length > 50, `${tiles.length} tiles`);
    for (const t of tiles) {
      assert.ok(t.x >= x0 && t.x <= x1 && t.y >= y0 && t.y <= y1, `${t.x}/${t.y} outside`);
      assert.ok(t.size < 80 * 1024, `${t.x}/${t.y}: ${t.size} bytes`);
    }
  });
}

test('addHouses: one source per city, under the labels; nothing without the building layer', () => {
  globalThis.document = { baseURI: 'https://example.test/patra-bus/' };
  const fake = (ids) => {
    const layers = ids.map((id) => ({ id, paint: { 'fill-color': '#abc' } })), sources = {};
    return {
      layers, sources, getStyle: () => ({ layers: [...layers] }), addSource: (id, s) => { sources[id] = s; },
      addLayer: (l, before) => layers.splice(before ? layers.findIndex((x) => x.id === before) : layers.length, 0, l),
    };
  };
  const map = fake(['road', 'building-shadow', 'building', 'label']);
  addHouses(map, 'light');
  assert.deepEqual(map.layers.map((l) => l.id), ['road', 'building-shadow', 'houses-patra-shadow', 'houses-corfu-shadow', 'building', 'houses-patra', 'houses-corfu', 'label']);
  assert.deepEqual(map.sources['houses-patra'].tiles, ['https://example.test/patra-bus/data/houses/{z}/{x}/{y}.pbf']);
  assert.deepEqual(map.sources['houses-corfu'].tiles, ['https://example.test/patra-bus/data/corfu/houses/{z}/{x}/{y}.pbf']);
  const bare = fake(['road']);
  addHouses(bare, 'light');
  assert.equal(bare.layers.length, 1);
  delete globalThis.document;
});
