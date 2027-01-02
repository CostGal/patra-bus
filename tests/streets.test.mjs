// TEL-497: street suggestions from our own file, with typing mistakes and Latin letters. No network: fetch is faked.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { foldWords, matchScore, prefixTypos } from '../web/js/fuzzy.js';
import { ownPlaces, joinPlaces, searchPlaces } from '../web/js/geocode.js';
import { buildIndex, searchStops } from '../web/js/data.js';
import { groupStreets } from '../scripts/build-streets.mjs';
import { CITIES, setActiveCity } from '../web/js/cities.js';
import { nameFit, streetWords } from '../scripts/build-search.mjs';

const read = (f) => JSON.parse(readFileSync(new URL(`../web/data/${f}`, import.meta.url), 'utf8'));
const realFetch = globalThis.fetch;
let asked = [];
beforeEach(() => {
  asked = [];
  globalThis.fetch = async (url) => {
    const file = /(streets|addresses)\.json$/.exec(String(url));
    if (file) return { ok: true, json: async () => read(file[0]) };
    asked.push(new URL(url).searchParams.get('q'));
    throw new TypeError('Failed to fetch');
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

test('prefixTypos: wrong, missing, extra and swapped letter each count once', () => {
  for (const q of ['μαξσον', 'μαζον', 'μαιιζον', 'μαζιον']) assert.equal(prefixTypos(q, 'μαιζονοσ', 1), q === 'μαξσον' ? Infinity : 1, q);
  assert.equal(prefixTypos('μαιζ', 'μαιζονοσ', 1), 0);
});

test('matchScore: short words and numbers get no mistakes', () => {
  assert.equal(matchScore(foldWords('Ερμι'), foldWords('Ερμού')), Infinity);
  assert.equal(matchScore(foldWords('25ης Μαρτίου'), foldWords('28ης Μαρτίου')), Infinity);
  assert.equal(matchScore(foldWords('Θεοτόκη'), foldWords('Νικηφόρου Θεοτόκη')), 1);
});

test('Πανεπιστημίου is the first suggestion while typing, with one wrong letter, and in Latin letters', async () => {
  for (const q of ['Πανεπ', 'Πανεπιστιμιου', 'Πανεπστημίου', 'Πανεπιστμίου', 'Πανεπιστημίοθ', 'Πανεπισρημίου', 'Panepistimiou', 'Panepistmiou']) {
    assert.equal((await ownPlaces(q))[0]?.name, 'Πανεπιστημίου', q);
    assert.equal((await ownPlaces(`${q} 226`))[0]?.name, 'Πανεπιστημίου 226', q);
  }
  assert.deepEqual(await ownPlaces('ασδφγη'), []);
});

test('a sure number asks Photon nothing; Photon down still leaves the street', async () => {
  const none = { data: { stops: [] } };
  assert.equal((await searchPlaces('Πανεπιστμίου 226', none))[0].name, 'Πανεπιστημίου 226');
  assert.deepEqual(asked, []);
  const out = await searchPlaces('Πανεπιστμίου', none);
  assert.equal(out[0].name, 'Πανεπιστημίου');
  assert.equal(out.offline, true);
});

test('joinPlaces: the parts Photon returns of a street we have only add its area', () => {
  const own = [{ kind: 'place', name: 'Ερμού', subtitle: 'Οδός', lat: 38.2469, lng: 21.7358, road: true }];
  const part = (lat, area) => ({ kind: 'place', name: 'Ερμού', subtitle: `Οδός · ${area}`, lat, lng: 21.7358, road: true });
  const shop = { kind: 'place', name: 'Φούρνος', subtitle: '', lat: 38.2469, lng: 21.7358 };
  const out = joinPlaces(own, [part(38.2449, 'Κέντρο'), shop, part(38.2484, 'Άλλη')]);
  assert.deepEqual(out.map((p) => [p.name, p.subtitle]), [['Ερμού', 'Οδός · Κέντρο'], ['Φούρνος', '']]);
});

test('stops: a mistake or Latin letters find them, only when nothing matches as typed', () => {
  const data = buildIndex(read('stops.json'), read('lines.json'), null);
  for (const q of ['Πανεπιστμίου', 'Panepistimiou']) assert.ok(searchStops(data, q, 5).some((s) => s.displayName.includes('Πανεπιστημίου')), q);
  const typed = searchStops(data, 'Πανεπιστημίου', 20).map((s) => s.name);
  assert.ok(typed.slice(0, 2).every((n) => n.includes('ΠΑΝΕΠΙΣΤΗΜΙΟΥ')), 'as typed first, then «Πανεπ.» and «Πανεπιστήμιο»');
  assert.ok(!typed.some((n) => n.includes('ΠΑΝΕΠΙΣΤΗΜΙΑΚΟ')), 'two letters away: not when others match');
});

test('groupStreets: one entry per street, two when the same name is in two villages', () => {
  const p = (lat) => ({ name: 'Ερμού', lat, lng: 21.7 });
  assert.deepEqual(groupStreets([p(38.2), p(38.202), p(38.204), p(38.3)]).map((s) => s[1]), [38.202, 38.3]);
});

test('committed files: inside the city, enough of them', () => {
  for (const [file, id, min] of [['streets.json', 'patra', 2000], ['corfu/streets.json', 'corfu', 300]]) {
    const { west, east, south, north } = CITIES[id].bbox;
    const { streets } = read(file);
    assert.ok(streets.length >= min, file);
    for (const [name, lat, lng] of streets) assert.ok(name && lat >= south && lat <= north && lng >= west && lng <= east, `${file} ${name}`);
  }
});

test('Corfu: a street is found under the names people use, and its number with it', async () => {
  setActiveCity('corfu');
  try {
    globalThis.fetch = async (url) => ({ ok: true, json: async () => read(`corfu/${/(streets|addresses)\.json$/.exec(String(url))[0]}`) });
    const first = async (q) => (await ownPlaces(q))[0];
    for (const q of ['Μητροπολίτου Μεθοδίου', 'Πολυχρονίου Κωνσταντά', 'Φιλαρμονικής', 'Κώστα Γεωργάκη', 'Gerasimou Markora']) assert.ok((await first(q))?.road, q);
    for (const q of ['Πολυχρονίου Κωνσταντά 13', 'Leof. Alexandras 36', 'Εθνική Παλαιοκαστρίτσας 45', 'Πολυλά Ιακώβου 24', 'Καποδιστρίου 20']) assert.match((await first(q)).name, /\d$/, q);
  } finally { setActiveCity('patra'); }
});

test('more words typed than the name has: the street is offered, never as a sure address', async () => {
  const [p] = await ownPlaces('Πανεπιστημίου Πατρέων 226');
  assert.equal(p.name, 'Πανεπιστημίου 226');
  assert.equal(p.approx, true);
});

test('joinPlaces: a street found under another name is not listed again under the name of the map', () => {
  const own = [{ kind: 'place', name: 'Πολυχρονίου Κωνσταντά', street: 'Πολ. Κωνσταντά', subtitle: 'Οδός', lat: 39.62, lng: 19.91, road: true }];
  const out = joinPlaces(own, [{ kind: 'place', name: 'Πολ. Κωνσταντά', subtitle: 'Οδός · Κέρκυρα', lat: 39.62, lng: 19.91, road: true }]);
  assert.deepEqual(out.map((p) => [p.name, p.subtitle, p.street]), [['Πολυχρονίου Κωνσταντά', 'Οδός · Κέρκυρα', undefined]]);
});

test('nameFit: spellings of one street fit, different streets do not', () => {
  const fit = (a, b) => nameFit(streetWords(a), streetWords(b)) != null;
  for (const [a, b] of [['Κώστα Γεωργάκη', 'Γεωργάκη Κώστα'], ['Polychroniou Konstanta', 'Πολ. Κωνσταντά'], ['Μητροπολίτου Μεθοδίου', 'Μεθοδίου'], ['EO Palaiokastritsas', 'Κέρκυρας - Παλαιοκαστρίτσας']]) assert.ok(fit(a, b), `${a} = ${b}`);
  for (const [a, b] of [['Ιωάννου Θεοτόκη', 'Νικηφόρου Θεοτόκη'], ['Σολωμού', '1η Πάροδος Σολωμού'], ['Κωνσταντά', 'Κωνσταντίνου Ζαβιτσιάνου'], ['Αγίας Θεοδώρας', 'Αγίων Θεοδώρων'], ['Πλατεία Θεοτόκη', 'Γεωργίου Θεοτόκη']]) assert.ok(!fit(a, b), `${a} ≠ ${b}`);
});
