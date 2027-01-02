// Builds web/data/landmarks.json: the city's known places (universities, hospitals, ports, stations, squares, churches,
// schools, neighbourhoods…) with the other names people call them by, so the search finds them on the device (TEL-524).
// They are OpenStreetMap's, read from the tiles the map itself shows. The other names are ours: landmark-names.json.
// Shops and cafés are not here: Photon and places.json have them.
// `extra` in that file = well-known places the tiles do not have (a bridge, a lighthouse), as whole rows; the points
// are OpenStreetMap's too, looked up by hand on Nominatim.
//
// Usage: node scripts/build-landmarks.mjs [--city=corfu] [--dry]
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { city, dataDir, setActiveCity, DEFAULT_CITY } from '../web/js/cities.js';
import { haversine } from '../web/js/geo.js';
import { searchKey } from '../web/js/text.js';
import { tileOf } from './build-houses.mjs';

const ZOOM = 14;
const TWICE_M = 1000; // one name twice this near is one place (a port has a point per pier)

// The tiles' class/subclass → OpenStreetMap's tag, which gives the label (PLACE_TYPES in geocode.js). '' = no label.
const KIND = {
  'college/university': 'amenity/university', 'college/college': 'amenity/college', 'school/school': 'amenity/school', 'school/kindergarten': 'amenity/kindergarten',
  'hospital/hospital': 'amenity/hospital', 'hospital/clinic': 'amenity/clinic', 'place_of_worship/christian': 'amenity/place_of_worship', 'place_of_worship/jewish': '',
  'bus/bus_station': 'amenity/bus_station', 'ferry_terminal/ferry_terminal': 'amenity/ferry_terminal', 'harbor/marina': '', 'railway/station': 'railway/station', 'railway/halt': 'railway/station',
  'library/library': 'amenity/library', 'theatre/theatre': 'amenity/theatre', 'cinema/cinema': 'amenity/cinema', 'town_hall/townhall': 'amenity/townhall', 'town_hall/courthouse': '',
  'police/police': 'amenity/police', 'fire_station/fire_station': '', 'post/post_office': 'amenity/post_office', 'office/government': '', 'office/diplomatic': '', 'prison/prison': '',
  'museum/museum': 'tourism/museum', 'attraction/attraction': 'tourism/attraction', 'castle/castle': 'historic/castle', 'castle/ruins': '', 'monument/monument': '', 'park/park': 'leisure/park',
  'stadium/stadium': 'leisure/stadium', 'sports_centre/sports_centre': 'leisure/sports_centre', 'swimming_pool/swimming_pool': '', 'golf/golf_course': '', 'water_park/water_park': '',
  'cemetery/cemetery': '', 'shop/mall': 'shop/mall', 'grocery/marketplace': 'amenity/marketplace',
  village: 'place/village', hamlet: '', suburb: 'place/suburb', quarter: 'place/quarter', neighbourhood: 'place/neighbourhood',
};
const SQUARE = /^(πλατεια|πλ\.) /;

// raw: [{ name, en, layer, cls, sub, lat, lng }], names: { name: [other names] } → rows [name, tag, lat, lng, English name, other names]
export function pickLandmarks(raw, names, box, extra = []) {
  const out = [];
  const used = new Set();
  for (const p of raw) {
    const name = String(p.name || '').normalize('NFC').replace(/\s+/g, ' ').trim();
    let tag = p.layer === 'aerodrome_label' ? 'aeroway/aerodrome' : KIND[p.layer === 'place' ? p.cls : `${p.cls}/${p.sub}`];
    if (tag === undefined || !/\p{L}.*\p{L}/u.test(name) || name.length > 90 || p.lat < box.south || p.lat > box.north || p.lng < box.west || p.lng > box.east) continue;
    if (p.cls === 'bus' && !/ΚΤΕΛ/.test(name)) continue; // a terminus of our own lines: it is one of our stops
    if (SQUARE.test(searchKey(name))) tag = 'place/square';
    if (out.some((o) => searchKey(o[0]) === searchKey(name) && o[1] === tag && haversine({ lat: o[2], lng: o[3] }, p) < TWICE_M)) continue;
    const others = names[name] || [];
    if (others.length) used.add(name);
    const en = p.en && searchKey(p.en) !== searchKey(name) ? p.en.trim() : '';
    out.push([name, tag, +p.lat.toFixed(5), +p.lng.toFixed(5), ...(en || others.length ? [en] : []), ...(others.length ? [others] : [])]);
  }
  out.push(...extra.map((r) => [...r]));
  const order = [...Object.keys(names), ...extra.map((r) => r[0])]; // the places with other names first, in that file's order: the search breaks ties by it
  const at = (r) => (r[5] ? order.indexOf(r[0]) : order.length);
  return { rows: out.sort((a, b) => at(a) - at(b) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[2] - b[2])), missing: Object.keys(names).filter((n) => !used.has(n)) };
}

async function readTiles(box) {
  const { VectorTile } = await import('@mapbox/vector-tile');
  const { default: Pbf } = await import('pbf');
  const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}: ${url}`); return r; };
  const { tiles: [template] } = await (await get('https://tiles.openfreemap.org/planet')).json();
  const [x0, y0] = tileOf(box.west, box.north), [x1, y1] = tileOf(box.east, box.south);
  const queue = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) queue.push([x, y]);
  const out = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const [x, y] = queue.shift();
      const url = template.replace('{z}', ZOOM).replace('{x}', x).replace('{y}', y);
      const { layers } = new VectorTile(new Pbf(new Uint8Array(await (await get(url)).arrayBuffer())));
      for (const layer of ['poi', 'place', 'aerodrome_label']) {
        for (let i = 0; i < (layers[layer]?.length ?? 0); i++) {
          const { geometry: { type, coordinates }, properties: p } = layers[layer].feature(i).toGeoJSON(x, y, ZOOM);
          if (type === 'Point') out.push({ name: p.name, en: p['name:en'] || p.name_en, layer, cls: p.class, sub: p.subclass, lat: coordinates[1], lng: coordinates[0] });
        }
      }
    }
  }));
  return out.sort((a, b) => a.lat - b.lat || a.lng - b.lng); // the same file whichever tile came first
}

async function main() {
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
  setActiveCity(arg('city') || DEFAULT_CITY);
  const file = JSON.parse(await readFile(new URL('./landmark-names.json', import.meta.url), 'utf8'));
  const names = file[city().id] || {};
  const { rows, missing } = pickLandmarks(await readTiles(city().bbox), names, city().bbox, file.extra?.[city().id]);
  const target = new URL(`../web/${dataDir().slice(2)}landmarks.json`, import.meta.url);
  const old = await readFile(target, 'utf8').then((s) => JSON.parse(s).places.length, () => 0);
  const body = `{"source":"© OpenStreetMap contributors (ODbL), through OpenFreeMap","places":[\n${rows.map((r) => JSON.stringify(r)).join(',\n')}\n]}\n`;
  console.log(`${city().id}: ${rows.length} landmarks (was ${old}), ${Math.round(body.length / 1024)} KB`);
  if (missing.length) console.warn(`landmark-names.json, not on the map any more: ${missing.join(' | ')}`);
  if (rows.length < 100 || rows.length < old * 0.7) throw new Error('too few: nothing written');
  if (!process.argv.includes('--dry')) await writeFile(target, body);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
