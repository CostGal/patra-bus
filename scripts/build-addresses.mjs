// Builds web/data/addresses.json (street + number → point) from the addresses of shops in Overture Maps "places"
// (TEL-497). OpenStreetMap has only a few hundred house numbers in Patras; shops add thousands.
// Only street, number and point are kept: no shop name, phone or anything else. No citybus call happens here.
// Licences of the source rows: CDLA-Permissive-2.0, Apache-2.0, CC0-1.0 (credit in Settings, settings-view.js).
//
// Usage: node scripts/build-addresses.mjs [--dry]   (Corfu: build-search.mjs)
import { readFile, writeFile, rename } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { city, dataDir, setActiveCity, DEFAULT_CITY } from '../web/js/cities.js';
import { haversine } from '../web/js/geo.js';
import { latinToGreek } from '../web/js/geocode.js';
import { streetKey, estimate } from '../web/js/addresses.js';

const BUCKET = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/';
const MIN_CONFIDENCE = 0.5; // Overture's own score that the place exists
const SAME_NUMBER_M = 100; // shops at one number must agree within this
const OUTLIER_M = 300; // a number this far from where its neighbours put it is a wrong pin

// "Κορίνθου 121, Πάτρα 262 21" → { street: 'Κορίνθου', num: 121 }; null when there is no street with a number.
export function parseAddress(text) {
  const first = String(text || '').split(/[,&(+;]|\s(?:και|kai|and)\s/iu)[0].trim();
  const m = /^(.*?\p{L}.*?)[\s.]+(\d{1,3})\p{L}?(?=$|[\s/-])(?!\s\d\d(?!\d))/u.exec(first);
  if (!m || !/\p{L}{3}/u.test(m[1])) return null;
  const num = parseInt(m[2], 10);
  return num ? { street: m[1].trim(), num } : null;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const at = (p) => ({ lat: p[1], lng: p[2] });

// rows: [{ address, lat, lng }] → { key: [[num, lat, lng], …] }, wrong pins dropped.
export function buildStreets(rows) {
  const parsed = [];
  for (const r of rows) {
    const a = parseAddress(r.address);
    if (!a) continue;
    const key = streetKey(latinToGreek(a.street) ?? a.street);
    if (key.length >= 3) parsed.push({ key, num: a.num, lat: r.lat, lng: r.lng });
  }
  return buildPoints(parsed);
}

// The same from rows whose street is already known: [{ key, num, lat, lng }].
export function buildPoints(rows) {
  const byStreet = new Map();
  for (const r of rows) {
    const nums = byStreet.get(r.key) || byStreet.set(r.key, new Map()).get(r.key);
    (nums.get(r.num) || nums.set(r.num, []).get(r.num)).push(r);
  }
  const out = {};
  for (const [key, nums] of [...byStreet].sort(([a], [b]) => (a < b ? -1 : 1))) {
    let points = [];
    for (const [num, list] of nums) {
      const mid = { lat: median(list.map((p) => p.lat)), lng: median(list.map((p) => p.lng)) };
      const near = list.filter((p) => haversine(p, mid) <= SAME_NUMBER_M);
      if (near.length * 2 > list.length) points.push([num, median(near.map((p) => p.lat)), median(near.map((p) => p.lng))]);
    }
    points.sort((a, b) => a[0] - b[0]);
    for (;;) { // drop the worst pin, then look again: one bad pin also makes its neighbours look wrong
      let worst = null, far = OUTLIER_M;
      for (const p of points) {
        const e = estimate(points.filter((q) => q !== p), p[0]);
        const d = e ? haversine(e, at(p)) : 0;
        if (d > far) { far = d; worst = p; }
      }
      if (!worst) break;
      points = points.filter((p) => p !== worst);
    }
    if (points.length) out[key] = points;
  }
  return out;
}

export async function latestFiles(type = 'theme=places/type=place/') {
  const list = async (q) => { const r = await fetch(`${BUCKET}?list-type=2&${q}`); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); };
  const releases = [...(await list('prefix=release/&delimiter=/')).matchAll(/<Prefix>(release\/\d[^<]+)<\/Prefix>/g)].map((m) => m[1]).sort();
  const release = releases.at(-1);
  if (!release) throw new Error('no Overture release found');
  const xml = await list(`prefix=${encodeURIComponent(`${release}${type}`)}`);
  return { release: release.split('/')[1], urls: [...xml.matchAll(/<Key>([^<]+\.parquet)<\/Key>/g)].map((m) => BUCKET + m[1].split('/').map(encodeURIComponent).join('/')) };
}

// Every row of these files inside the box, as { …columns, lat, lng } (the middle of the row's own box).
export async function readRows(urls, box, columns) {
  const { asyncBufferFromUrl, cachedAsyncBuffer, parquetMetadataAsync, parquetReadObjects } = await import('hyparquet');
  const { compressors } = await import('hyparquet-compressors');
  const rows = [];
  const readFile = async (url) => {
    const file = cachedAsyncBuffer(await asyncBufferFromUrl({ url }));
    const metadata = await parquetMetadataAsync(file);
    let start = 0;
    for (const g of metadata.row_groups) {
      const end = start + Number(g.num_rows);
      const stat = (k) => g.columns.find((c) => c.meta_data.path_in_schema.join('.') === `bbox.${k}`).meta_data.statistics;
      const hit = stat('xmin').min_value <= box.east && stat('xmin').max_value >= box.west && stat('ymin').min_value <= box.north && stat('ymin').max_value >= box.south;
      if (hit) {
        for (const r of await parquetReadObjects({ file, metadata, compressors, rowStart: start, rowEnd: end, columns: ['bbox', ...columns] })) {
          const lng = (r.bbox.xmin + r.bbox.xmax) / 2, lat = (r.bbox.ymin + r.bbox.ymax) / 2;
          if (lng < box.west || lng > box.east || lat < box.south || lat > box.north) continue;
          rows.push({ ...r, lat, lng });
        }
      }
      start = end;
    }
  };
  const queue = [...urls];
  await Promise.all(Array.from({ length: 8 }, async () => { while (queue.length) await readFile(queue.shift()); }));
  return rows;
}

async function main() {
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
  setActiveCity(arg('city') || DEFAULT_CITY);
  if (city().id === 'corfu') throw new Error('Corfu: npm run build-search -- --city=corfu (it joins the spellings of each street)');
  const { release, urls } = await latestFiles();
  const rows = (await readRows(urls, city().bbox, ['confidence', 'addresses']))
    .filter((r) => r.confidence >= MIN_CONFIDENCE)
    .map((r) => ({ address: r.addresses?.[0]?.freeform, lat: r.lat, lng: r.lng }));
  const streets = buildStreets(rows);
  const count = Object.values(streets).reduce((n, p) => n + p.length, 0);
  console.log(`${city().id}: Overture ${release}, ${rows.length} places, ${Object.keys(streets).length} streets, ${count} numbers`);
  const target = new URL(`../web/${dataDir().slice(2)}addresses.json`, import.meta.url);
  const old = await readFile(target, 'utf8').then(JSON.parse, () => null);
  const oldCount = old ? Object.values(old.streets).reduce((n, p) => n + p.length / 3, 0) : 0;
  if (!count || count < oldCount * 0.7) throw new Error(`only ${count} numbers (was ${oldCount}): nothing written`);
  if (process.argv.includes('--dry')) return;
  const flat = Object.entries(streets).map(([k, p]) => `${JSON.stringify(k)}:${JSON.stringify(p.flatMap(([n, lat, lng]) => [n, Math.round(lat * 1e5), Math.round(lng * 1e5)]))}`);
  const tmp = new URL(`${target.href}.tmp`);
  await writeFile(tmp, `{"source":"Overture Maps ${release}","streets":{\n${flat.join(',\n')}\n}}\n`);
  await rename(tmp, target);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
