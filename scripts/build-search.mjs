// Builds both search files of a city, streets.json and addresses.json, together (TEL-520, used for Corfu). In Corfu the same
// street has many spellings: the map says «Γεωργάκη Κώστα» or «Πολ. Κωνσταντά», a shop writes «Κώστα Γεωργάκη 37» or
// «Polychroniou Konstanta 5». Here each shop's address is matched to the street of the map that has such a name AND
// passes next to the shop. So:
//   - the numbers of one street end up in one list, under the map's name (more numbers to estimate between),
//   - the shops' spelling becomes another name of that street (4th item of its row in streets.json),
//   - a street the map has no name for is added when several shops agree on it.
// Sources and licences: see build-streets.mjs and build-addresses.mjs. No citybus call happens here.
//
// Usage: node scripts/build-search.mjs --city=corfu [--dry]
import { readFile, writeFile, rename } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { city, dataDir, setActiveCity, DEFAULT_CITY } from '../web/js/cities.js';
import { haversine } from '../web/js/geo.js';
import { foldWords, latinToGreek, matchScore, prefixTypos } from '../web/js/fuzzy.js';
import { streetKey } from '../web/js/addresses.js';
import { buildPoints, latestFiles, parseAddress, readRows } from './build-addresses.mjs';
import { groupStreets } from './build-streets.mjs';

const MIN_CONFIDENCE = 0.5;
const NEXT_TO_M = 150; // a shop belongs to a street that passes this close…
const NEAR_M = 500; // …or this close, when the names are almost the same (a pin can be off, the map can miss a stretch)
const SAME_NAME = 1.2;
const SAME_STREET_M = 1000; // shops of a street the map does not name: this close to the next one (as in build-streets.mjs)

// Words that say «road», not which road. «Εθνική Παλαιοκαστρίτσας», "EO Paleokastritsas" = the road to Παλαιοκαστρίτσα.
const GENERIC = new Set(['οδοσ', 'οδου', 'λεοφοροσ', 'λεοφορου', 'λεοφ', 'λεοπ', 'στρ', 'στριτ', 'ροαδ', 'ρδ', 'εο', 'εθ', 'εθν', 'εθνικι', 'εθνικισ', 'νατιοναλ', 'προβινκιαλ', 'επαρχιακι', 'κε', 'αρ', 'χλμ'].map((w) => foldWords(w)[0] ?? w));
const isSide = (w) => /^(παροδοσ|παρ|παροδ)$/.test(w) || /^\d/.test(w);
const isSquare = (w) => /^πλ(ατια(σ)?)?$/.test(w);
const ACCENT = /[άέήίόύώΐΰ]/i;
const accented = (n) => n.split(/\s+/).every((w) => w.length < 4 || ACCENT.test(w)); // no word left without its accent
const NOT_STREETS = ['Φιγάρετο']; // a neighbourhood that shops write like a street
const greek = (s) => latinToGreek(s) ?? s;

export function streetWords(name) {
  const words = foldWords(greek(name));
  // «Εθνικής Αντιστάσεως» is a name of its own; «Εθνικής Παλαιοκαστρίτσας» is not
  const own = words.some((w) => w.startsWith('αντιστασ') || w.startsWith('σταδι'));
  return words.filter((w) => own ? !/^(οδοσ|λεοφ)/.test(w) : !GENERIC.has(w));
}

// One word of a shop against one of the map: 0 the same, 1–2 letters differ, 0.5 one is short for the other, else null.
function wordFit(a, b) {
  if (a === b) return 0;
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  if (s.length <= 4 && l.length > s.length + 1 && l.startsWith(s)) return 0.5;
  if (s.length >= 5 && (a.length === b.length ? a.slice(0, -2) === b.slice(0, -2) : l.length - s.length === 1 && l.startsWith(s.slice(0, -1)))) return 0.2; // another ending: «Παλαιοκαστρίτσας», -ης
  const max = s.length < 5 ? 0 : s.length < 9 ? 1 : 2;
  if (!max || l.length - s.length > 2) return null;
  const n = prefixTypos(s, l, max);
  return n <= max ? Math.max(n, 1) : null;
}

// How badly two street names differ, in any word order; null when they are different streets. Every word of the
// shorter name must be in the longer one, and at least one of them must be a full word.
export function nameFit(a, b) {
  if (!a.length || !b.length || a.some(isSide) !== b.some(isSide) || a.some(isSquare) !== b.some(isSquare)) return null;
  const nums = (x) => x.filter((w) => /^\d/.test(w)).join();
  if (nums(a) !== nums(b)) return null;
  if (a.includes('αγ') && b.includes('αγ')) return a.join() === b.join() ? 0 : null; // «Αγίας Θεοδώρας» is not «Αγίων Θεοδώρων»
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const left = [...long];
  let cost = 0, full = false;
  for (const w of short) {
    let best = null, at = -1;
    left.forEach((x, i) => { const f = wordFit(w, x); if (f != null && (best == null || f < best)) { best = f; at = i; } });
    if (best == null) return null;
    if (best !== 0.5 && w.length >= 4 && !isSide(w) && !isSquare(w)) full = true;
    cost += best;
    left.splice(at, 1);
  }
  if (short.length === 1 && long.length > 1 && cost > 0.2) return null; // «Κωνσταντά» is not «Κωνσταντίνου Ζαβιτσιάνου»
  return full ? cost + left.length * 0.6 : null;
}

const toBox = (p, b) => haversine(p, { lat: Math.min(Math.max(p.lat, b.ymin), b.ymax), lng: Math.min(Math.max(p.lng, b.xmin), b.xmax) });

// roads: [{ name, others: [], box, lat, lng }], shops: [{ address, lat, lng }], villages: names that are not streets.
// → { streets: rows of streets.json, addresses: { key: points }, stats }
export function joinSearch(roads, shops, villages = []) {
  const places = new Set([...villages, ...NOT_STREETS].map((v) => foldWords(greek(v)).join(' ')));
  const official = new Map(); // name → { name, words: [[…]], roads }
  for (const r of roads) {
    const o = official.get(r.name) || official.set(r.name, { name: r.name, words: [], roads: [], heard: new Map() }).get(r.name);
    o.roads.push(r);
    for (const n of [r.name, ...(r.others || [])]) {
      const w = streetWords(n);
      if (w.length && !o.words.some((x) => x.join() === w.join())) o.words.push(w);
    }
  }
  const numbered = [], lost = [];
  for (const s of shops) {
    const a = parseAddress(s.address);
    if (!a) continue;
    const words = streetWords(a.street);
    const all = foldWords(greek(a.street));
    if (!words.length || places.has(all.join(' '))) continue;
    const best = [];
    for (const o of official.values()) {
      const fits = o.words.map((w) => nameFit(words, w)).filter((x) => x != null);
      if (!fits.length) continue;
      const far = Math.min(...o.roads.map((r) => toBox(s, r.box)));
      const fit = Math.min(...fits);
      if (far <= NEXT_TO_M || (far <= NEAR_M && fit <= SAME_NAME)) best.push({ o, score: fit + far / 100 });
    }
    best.sort((x, y) => x.score - y.score);
    if (best[0]) {
      const { o } = best[0];
      numbered.push({ key: streetKey(o.name), num: a.num, lat: s.lat, lng: s.lng });
      const k = all.join(' ');
      const h = o.heard.get(k) || o.heard.set(k, new Map()).get(k);
      h.set(a.street, (h.get(a.street) || 0) + 1);
    } else lost.push({ ...s, street: a.street, num: a.num, words });
  }

  // Shops whose street the map does not name: together when the name fits and they are near each other.
  const added = [];
  const left = new Set(lost);
  while (left.size) {
    const [first] = left;
    left.delete(first);
    const group = [first];
    for (const p of group) for (const q of left) if (nameFit(p.words, q.words) != null && haversine(p, q) <= SAME_STREET_M) { left.delete(q); group.push(q); }
    const nums = new Set(group.map((g) => g.num));
    // the most common spelling in Greek small letters; without one there is no name to show
    const tally = new Map();
    for (const g of group) if (/^[\u0370-\u03ff\u1f00-\u1fff\s.'’]+$/.test(g.street) && g.street !== g.street.toUpperCase() && !/\s\p{L}\.?$/u.test(g.street)) tally.set(g.street, (tally.get(g.street) || 0) + 1);
    const name = [...tally].sort((x, y) => accented(y[0]) - accented(x[0]) || y[1] - x[1] || y[0].length - x[0].length)[0]?.[0];
    if (group.length < 3 || nums.size < 2 || !name) continue;
    const key = streetKey(name);
    for (const g of group) numbered.push({ key, num: g.num, lat: g.lat, lng: g.lng });
    const mid = { lat: group.reduce((n, g) => n + g.lat, 0) / group.length, lng: group.reduce((n, g) => n + g.lng, 0) / group.length };
    const at = group.reduce((x, y) => (haversine(mid, y) < haversine(mid, x) ? y : x));
    added.push({ name, lat: at.lat, lng: at.lng, shops: group.length });
  }

  const others = new Map();
  for (const o of official.values()) {
    const known = foldWords(o.name);
    const list = [];
    const add = (n) => {
      const w = foldWords(greek(n));
      if (matchScore(w, known) > 1 && !list.some((x) => matchScore(w, foldWords(x)) <= 1)) list.push(n);
    };
    for (const r of o.roads) for (const n of r.others || []) if (!/[a-z]/i.test(n)) add(n);
    // a spelling two shops share, longest first, so that the short ones it covers are not repeated
    const heard = [...o.heard.values()].map((h) => [...h].sort((x, y) => y[1] - x[1]))
      .filter((h) => h.reduce((n, x) => n + x[1], 0) >= 2)
      .map((h) => h.find(([n]) => accented(n) && !/[a-z]/i.test(n) && !/\s\p{L}{1,3}\.?$/u.test(n))?.[0]).filter(Boolean);
    for (const n of heard.sort((x, y) => y.length - x.length)) add(n);
    if (list.length) others.set(o.name, list);
  }
  const streets = [
    ...groupStreets(roads).map(([name, lat, lng]) => [name, lat, lng, ...(others.has(name) ? [others.get(name)] : [])]),
    ...added.map((a) => [a.name, a.lat, a.lng]),
  ].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
  return { streets, addresses: buildPoints(numbered), added, others, lost: lost.length, matched: numbered.length };
}

export const roadsOf = (rows) => rows.filter((r) => r.subtype === 'road' && r.names?.primary).map((r) => ({
  name: r.names.primary.trim(), lat: r.lat, lng: r.lng, box: r.bbox,
  others: [...new Set((r.names.rules || []).filter((x) => x.variant !== 'common' && x.value).map((x) => x.value.trim()))],
}));
export const shopsOf = (rows) => rows.filter((r) => r.confidence >= MIN_CONFIDENCE && r.addresses?.[0]?.freeform).map((r) => ({ address: r.addresses[0].freeform, lat: r.lat, lng: r.lng }));
export const villagesOf = (rows) => [...new Set(rows.map((r) => r.addresses?.[0]?.locality).filter(Boolean))];

async function main() {
  setActiveCity(process.argv.find((a) => a.startsWith('--city='))?.split('=')[1] || DEFAULT_CITY);
  const [places, segments] = await Promise.all([latestFiles(), latestFiles('theme=transportation/type=segment/')]);
  const rows = await readRows(places.urls, city().bbox, ['confidence', 'addresses']);
  const roads = roadsOf(await readRows(segments.urls, city().bbox, ['subtype', 'names']));
  const out = joinSearch(roads, shopsOf(rows), villagesOf(rows));
  const numbers = Object.values(out.addresses).reduce((n, p) => n + p.length, 0);
  console.log(`${city().id}: Overture ${places.release}, ${out.streets.length} streets (${out.added.length} from shops, ${out.others.size} with other names), ${numbers} numbers, ${out.lost} shops without a street`);
  const dir = new URL(`../web/${dataDir().slice(2)}`, import.meta.url);
  const old = await readFile(new URL('streets.json', dir), 'utf8').then((s) => JSON.parse(s).streets.length, () => 0);
  if (!numbers || out.streets.length < old * 0.7) throw new Error(`only ${out.streets.length} streets (was ${old}): nothing written`);
  if (process.argv.includes('--dry')) return;
  const save = async (file, text) => { const tmp = new URL(`${file}.tmp`, dir); await writeFile(tmp, text); await rename(tmp, new URL(file, dir)); };
  const lines = out.streets.map(([name, lat, lng, other]) => JSON.stringify([name, +lat.toFixed(5), +lng.toFixed(5), ...(other ? [other] : [])]));
  await save('streets.json', `{"source":"Overture Maps ${places.release}, © OpenStreetMap contributors (ODbL)","streets":[\n${lines.join(',\n')}\n]}\n`);
  const flat = Object.entries(out.addresses).map(([k, p]) => `${JSON.stringify(k)}:${JSON.stringify(p.flatMap(([n, lat, lng]) => [n, Math.round(lat * 1e5), Math.round(lng * 1e5)]))}`);
  await save('addresses.json', `{"source":"Overture Maps ${places.release}","streets":{\n${flat.join(',\n')}\n}}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
