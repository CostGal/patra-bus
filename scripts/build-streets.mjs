// Builds web/data/streets.json (street name → its middle) from the roads of Overture Maps, which are OpenStreetMap's
// (TEL-497). The app suggests streets from it while someone types. No citybus call happens here.
// Licence: ODbL, © OpenStreetMap contributors (credit in Settings and on the map).
//
// Usage: node scripts/build-streets.mjs [--dry]   (Corfu: build-search.mjs)
import { readFile, writeFile, rename } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { city, dataDir, setActiveCity, DEFAULT_CITY } from '../web/js/cities.js';
import { haversine } from '../web/js/geo.js';
import { searchKey } from '../web/js/text.js';
import { latestFiles, readRows } from './build-addresses.mjs';

const SAME_STREET_M = 1000; // parts with one name further apart than this are two streets (two villages)

// parts: [{ name, lat, lng }] → [[name, lat, lng], …] sorted by name, one per street: the part nearest its middle.
export function groupStreets(parts) {
  const byName = new Map();
  for (const p of parts) {
    const k = searchKey(p.name);
    if (!/\p{L}{2}/u.test(k)) continue;
    (byName.get(k) || byName.set(k, []).get(k)).push(p);
  }
  const out = [];
  for (const list of byName.values()) {
    const left = new Set(list);
    while (left.size) {
      const [first] = left;
      left.delete(first);
      const group = [first];
      for (const p of group) for (const q of left) if (haversine(p, q) <= SAME_STREET_M) { left.delete(q); group.push(q); }
      const mid = { lat: group.reduce((a, p) => a + p.lat, 0) / group.length, lng: group.reduce((a, p) => a + p.lng, 0) / group.length };
      const best = group.reduce((a, b) => (haversine(mid, b) < haversine(mid, a) ? b : a));
      out.push([best.name, best.lat, best.lng]);
    }
  }
  return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
}

async function main() {
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
  setActiveCity(arg('city') || DEFAULT_CITY);
  if (city().id === 'corfu') throw new Error('Corfu: npm run build-search -- --city=corfu (it joins the spellings of each street)');
  const { release, urls } = await latestFiles('theme=transportation/type=segment/');
  const rows = await readRows(urls, city().bbox, ['subtype', 'names']);
  const streets = groupStreets(rows.filter((r) => r.subtype === 'road' && r.names?.primary).map((r) => ({ name: r.names.primary.trim(), lat: r.lat, lng: r.lng })));
  console.log(`${city().id}: Overture ${release}, ${rows.length} road parts, ${streets.length} streets`);
  const target = new URL(`../web/${dataDir().slice(2)}streets.json`, import.meta.url);
  const old = await readFile(target, 'utf8').then((s) => JSON.parse(s).streets.length, () => 0);
  if (!streets.length || streets.length < old * 0.7) throw new Error(`only ${streets.length} streets (was ${old}): nothing written`);
  if (process.argv.includes('--dry')) return;
  const tmp = new URL(`${target.href}.tmp`);
  const lines = streets.map(([name, lat, lng]) => JSON.stringify([name, +lat.toFixed(5), +lng.toFixed(5)]));
  await writeFile(tmp, `{"source":"Overture Maps ${release}, © OpenStreetMap contributors (ODbL)","streets":[\n${lines.join(',\n')}\n]}\n`);
  await rename(tmp, target);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
