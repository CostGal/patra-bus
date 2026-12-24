// The map after the list (TEL-42): js/map.js createMapLater keeps the calls made before the map exists and runs them on
// it, in order, once start() has built it; index.html no longer loads MapLibre itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { createMapLater } = await import('../web/js/map.js');

const fakeMap = (log, available = true) => {
  const m = { available, reason: available ? null : 'webgl', ready: Promise.resolve(), getCenter: () => ({ lat: 1, lng: 2 }), selectedPin: () => 'pin' };
  for (const n of ['setStops', 'flyTo', 'highlightStop', 'setMarkers']) m[n] = (...a) => log.push([n, ...a]);
  return m;
};

test('map later: calls before start() run on the map in order; after it, straight through', async () => {
  const log = [];
  const api = createMapLater(null, {}, { load: () => Promise.resolve(), make: () => fakeMap(log) });
  api.setStops([1]);
  api.flyTo({ lat: 3, lng: 4 }, 17);
  assert.equal(api.selectedPin(), undefined);
  assert.deepEqual(log, []);
  await api.start();
  await api.ready;
  assert.deepEqual(log, [['setStops', [1]], ['flyTo', { lat: 3, lng: 4 }, 17]]);
  api.highlightStop('093');
  assert.deepEqual(log.at(-1), ['highlightStop', '093']);
  assert.equal(api.selectedPin(), 'pin');
  assert.equal(api.available, true);
});

test('map later: no map after all (script or WebGL) calls onFail once and the views still get ready', async () => {
  const fails = [];
  const api = createMapLater(null, { onFail: (r) => fails.push(r) }, { load: () => Promise.reject(new Error('x')), make: () => assert.fail('not built') });
  api.flyTo({ lat: 3, lng: 4 }, 17);
  await api.start();
  await api.ready;
  assert.deepEqual(fails, ['script']);
  assert.equal(api.available, false);
  const api2 = createMapLater(null, { onFail: (r) => fails.push(r) }, { load: () => Promise.resolve(), make: () => fakeMap([], false) });
  await api2.start();
  assert.deepEqual(fails, ['script', 'webgl']);
});

test('map later: index.html does not load MapLibre; app.js starts the map after the first view', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /<script[^>]+maplibre-gl\.js/);
  const app = readFileSync(new URL('../web/js/app.js', import.meta.url), 'utf8');
  assert.ok(app.lastIndexOf('map.start()') > app.indexOf('await route();\n  booted = true;'), 'map.start() after the first route');
});

test('map later: every method of the map exists before the map does', () => {
  const src = readFileSync(new URL('../web/js/map.js', import.meta.url), 'utf8');
  const names = [...src.slice(src.indexOf('function fallbackApi'), src.indexOf('function circlePolygon')).matchAll(/(\w+): (?:noop|\()/g)].map((m) => m[1]);
  assert.ok(names.includes('setFocus') && names.length > 15);
  const api = createMapLater(null, {}, { load: () => Promise.resolve(), make: () => fakeMap([]) });
  assert.deepEqual(names.filter((n) => typeof api[n] !== 'function'), []);
});
