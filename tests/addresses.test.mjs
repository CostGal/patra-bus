// TEL-497: house numbers estimated from shop addresses. No network: fetch is faked.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { streetKey, estimate, isSure, unpack } from '../web/js/addresses.js';
import { parseAddress, buildStreets } from '../scripts/build-addresses.mjs';
import { searchPlaces, latinToGreek } from '../web/js/geocode.js';
import { CITIES, city } from '../web/js/cities.js';
import { haversine } from '../web/js/geo.js';

const read = (f) => JSON.parse(readFileSync(new URL(`../web/data/${f}`, import.meta.url), 'utf8'));
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test('streetKey: one key for the spellings of a street, different streets stay apart', () => {
  const k = streetKey('Πανεπιστημίου');
  for (const s of ['ΠΑΝΕΠΙΣΤΗΜΙΟΥ', 'Οδός Πανεπιστημίου', latinToGreek('Panepistimiou')]) assert.equal(streetKey(s), k, s);
  assert.equal(streetKey('Αγ. Ανδρέου'), streetKey('Αγίου Ανδρέου'));
  assert.notEqual(streetKey('Ερμού'), streetKey('Ερμουπόλεως'));
  assert.notEqual(streetKey('25ης Μαρτίου'), streetKey('28ης Μαρτίου'));
});

test('parseAddress: street and number, never the postcode or an ordinal', () => {
  const yes = [
    ['Κορίνθου 121, Πάτρα 262 21', 'Κορίνθου', 121], ['25ης Μαρτίου 10', '25ης Μαρτίου', 10], ['Μαιζώνος 33Α', 'Μαιζώνος', 33],
    ['Ερμού 37-41', 'Ερμού', 37], ['Γούναρη 20 & Κανακάρη', 'Γούναρη', 20], ['PANEPISTIMIOU 224', 'PANEPISTIMIOU', 224],
  ];
  for (const [text, street, num] of yes) assert.deepEqual(parseAddress(text), { street, num }, text);
  for (const text of ['', null, 'Πάτρα', 'Κορίνθου 26221', '121', '28ης Οκτωβρίου']) assert.equal(parseAddress(text), null, String(text));
});

test('estimate: known number, between same-side neighbours, and no answer when they are too far', () => {
  const pts = [[10, 38.24, 21.73], [11, 38.25, 21.74], [14, 38.242, 21.73], [90, 38.243, 21.73]];
  assert.deepEqual(estimate(pts, 11), { lat: 38.25, lng: 21.74 });
  const e = estimate(pts, 12);
  assert.ok(Math.abs(e.lat - 38.241) < 1e-9 && Math.abs(e.lng - 21.73) < 1e-9, 'halfway between 10 and 14, not 11');
  assert.equal(estimate(pts, 60), null, 'gap in numbers');
  assert.equal(estimate(pts, 200), null, 'past the last number');
  assert.equal(estimate([[2, 38.24, 21.73], [6, 38.25, 21.73]], 4), null, 'neighbours 1 km apart');
});

test('isSure: only next to points that their own neighbours confirm', () => {
  const line = [10, 14, 18, 22, 26].map((n) => [n, 38.24 + n * 1e-5, 21.73]); // about 1 m per number
  assert.equal(isSure(line, 18), true, 'known and confirmed');
  assert.equal(isSure(line, 16), true, 'between two confirmed');
  assert.equal(isSure(line, 12), false, '10 is the first: nothing confirms it');
  assert.equal(isSure([[10, 38.24, 21.73]], 10), false, 'one shop alone');
  const off = line.map((p) => (p[0] === 18 ? [18, 38.2415, 21.73] : p));
  assert.equal(isSure(off, 18), false, 'about 130 m from where its neighbours put it');
  assert.equal(isSure(line, 60), false, 'no estimate at all');
});

test('buildStreets: a wrong pin is dropped, its neighbours stay', () => {
  const row = (n, lat) => ({ address: `Δοκιμής ${n}`, lat, lng: 21.73 });
  const out = buildStreets([row(2, 38.24), row(4, 38.2401), row(6, 38.25), row(8, 38.2403), row(10, 38.2404)]);
  assert.deepEqual(Object.values(out)[0].map((p) => p[0]), [2, 4, 8, 10]);
});

test('committed files: inside the city, sorted, enough of them', () => {
  for (const [file, id, min] of [['addresses.json', 'patra', 3000], ['corfu/addresses.json', 'corfu', 900]]) {
    const { west, east, south, north } = CITIES[id].bbox;
    let count = 0;
    for (const [key, flat] of Object.entries(read(file).streets)) {
      assert.equal(flat.length % 3, 0, key);
      const pts = unpack(flat);
      count += pts.length;
      pts.forEach(([n, lat, lng], i) => {
        assert.ok(lat >= south && lat <= north && lng >= west && lng <= east, `${file} ${key} ${n}`);
        assert.ok(!i || pts[i - 1][0] < n, `${file} ${key} not sorted at ${n}`);
      });
    }
    assert.ok(count >= min, `${file}: ${count}`);
  }
});

test('search «Πανεπιστημίου 226»: one Photon request, the town but no neighbourhood from far away, no «κατά προσέγγιση»', async () => {
  const data = read('addresses.json');
  const segs = [ // Photon's real answer, 2026-12-22: two parts, 226 lies between them
    { geometry: { coordinates: [21.7502778, 38.2585689] }, properties: { name: 'Πανεπιστημίου', osm_key: 'highway', locality: 'Ζαβλάνι', city: 'Δημοτική Ενότητα Πατρέων', extent: [21.7485115, 38.2600189, 21.7514958, 38.2578182] } },
    { geometry: { coordinates: [21.7695013, 38.2809054] }, properties: { name: 'Πανεπιστημίου', osm_key: 'highway', locality: 'Προάστιο', city: 'Δημοτική Ενότητα Πατρέων', extent: [21.7693964, 38.2809782, 21.7696051, 38.2808341] } },
  ];
  for (const q of ['Πανεπιστημίου 226', 'Panepistimiou 226']) {
    const asked = [];
    globalThis.fetch = async (url) => {
      if (String(url).includes('addresses.json')) return { ok: true, json: async () => data };
      asked.push(new URL(url).searchParams.get('q'));
      return { ok: true, json: async () => ({ features: /\d/.test(asked.at(-1)) ? [] : segs }) };
    };
    const [p, ...rest] = await searchPlaces(q, { data: { stops: [] }, near: q[0] === 'P' ? { lat: 38.3, lng: 21.8 } : city().center });
    assert.equal(rest.length, 0);
    assert.equal(asked.length, 1);
    assert.equal(p.name, 'Πανεπιστημίου 226');
    assert.equal(p.subtitle, 'Διεύθυνση · Πατρέων');
    assert.equal(p.approx, undefined);
    assert.ok(haversine(p, { lat: 38.2674, lng: 21.7579 }) < 60, `${p.lat},${p.lng}`);
  }
});

test('Photon does not answer: a typed number still comes from our file; anything else is marked offline', async () => {
  const data = read('addresses.json');
  globalThis.fetch = async (url) => {
    if (String(url).includes('addresses.json')) return { ok: true, json: async () => data };
    throw new TypeError('Failed to fetch');
  };
  const run = (q) => searchPlaces(q, { data: { stops: [] }, near: { lat: 38.2, lng: 21.7 } });
  const found = await run('Πανεπιστημίου 224');
  assert.equal(found.length, 1);
  assert.equal(found[0].name, 'Πανεπιστημίου 224');
  assert.equal(found[0].approx, undefined);
  assert.equal((await run('Πανεπιστημίου 239'))[0].subtitle, 'Διεύθυνση · κατά προσέγγιση');
  const none = await run('Πανεπιστημίου');
  assert.equal(none.length, 0);
  assert.equal(none.offline, true);
});

test('the street Photon found is elsewhere: approximate, and no area borrowed from it', async () => {
  const data = read('addresses.json');
  const other = { geometry: { coordinates: [21.7, 38.19] }, properties: { name: 'Πανεπιστημίου', osm_key: 'highway', city: 'Αλλού' } };
  globalThis.fetch = async (url) => ({ ok: true, json: async () => (String(url).includes('addresses.json') ? data : { features: /\d/.test(new URL(url).searchParams.get('q')) ? [] : [other] }) });
  const [p] = await searchPlaces('Πανεπιστημίου 226', { data: { stops: [] }, near: { lat: 38.15, lng: 21.65 } });
  assert.equal(p.subtitle, 'Διεύθυνση · κατά προσέγγιση');
});

test('a number we are not sure of: Photon is asked for it too, and its exact house wins', async () => {
  const data = { streets: { [streetKey('Δοκιμής')]: [10, 3824000, 2173000, 30, 3824100, 2173000] } };
  const road = { geometry: { coordinates: [21.73, 38.2405] }, properties: { name: 'Δοκιμής', osm_key: 'highway', city: 'Πάτρα' } };
  const house = { geometry: { coordinates: [21.7301, 38.2407] }, properties: { street: 'Δοκιμής', housenumber: '20', type: 'house', city: 'Πάτρα' } };
  for (const known of [true, false]) {
    globalThis.fetch = async (url) => {
      if (String(url).includes('addresses.json')) return { ok: true, json: async () => data };
      const q = new URL(url).searchParams.get('q');
      return { ok: true, json: async () => ({ features: /\d/.test(q) ? (known ? [house] : []) : [road] }) };
    };
    const places = await searchPlaces('Δοκιμής 20', { data: { stops: [] }, near: { lat: known ? 38.21 : 38.22, lng: 21.71 } });
    assert.equal(places.length, 1);
    assert.equal(places[0].approx, known ? undefined : true);
    assert.equal(places[0].lat, known ? 38.2407 : 38.2405);
  }
});
