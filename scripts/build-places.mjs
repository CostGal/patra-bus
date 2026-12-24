// Builds web/data/places/14/{x}/{y}.pbf (for the map) and web/data/places.json (the same places, for the search): named places (shops, cafés, chemists, hotels…) OpenStreetMap lacks, so the map
// is not empty outside the centre (TEL-497). They come from Overture Maps "places". The map's own places stay as they
// are and win when two labels meet; ours are added only where the map shows few (map-style.js, addPlaces).
// Only name, kind and point are kept. No citybus call happens here.
// Licences of the source rows: CDLA-Permissive-2.0, Apache-2.0, CC0-1.0 (credit in Settings, settings-view.js).
//
// Usage: node scripts/build-places.mjs [--city=corfu] [--dry]
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { city, dataDir, setActiveCity, DEFAULT_CITY } from '../web/js/cities.js';
import { haversine } from '../web/js/geo.js';
import { PLACES } from '../web/js/map-style.js';
import { latestFiles, readRows } from './build-addresses.mjs';
import { tileOf } from './build-houses.mjs';

const ZOOM = 14; // the only level, like the houses; must match addPlaces
const MIN_CONFIDENCE = 0.85; // Overture's own score that the place exists
const AROUND_M = 200, FEW = 15; // «outside the centre» = the map itself has fewer than this many places around
const SAME_NAME_M = 150; // the same name this near is the same place
const SAME_KIND_M = 25; // the same kind this near is the same place under another name
const TWICE_M = 500; // one name twice this near is one place listed twice, not a chain
const PILE = 3; // this many rows on one exact point: nobody placed them, they fell on the middle of the town

// Overture's kind → OpenMapTiles' class (map-style.js, PLACES). What is not here is not shown: offices, home services
// and the like do not help anyone find their way. No hospitals, schools, churches, museums or parks: OpenStreetMap has them, and
// Overture's are few and often something else (a playground café as a park).
const CLASS = {
  restaurant: 'restaurant', casual_eatery: 'restaurant', fast_food_restaurant: 'fast_food', bar: 'bar', lounge: 'bar', dance_club: 'bar',
  cafe: 'cafe', coffee_shop: 'cafe', food_and_beverage_store: 'grocery', convenience_store: 'grocery',
  pharmacy_and_drug_store: 'pharmacy', bank_or_credit_union: 'bank', hotel: 'lodging', resort: 'lodging', bed_and_breakfast: 'lodging',
};
// Finer kinds that change the icon.
const FINE = { bakery: 'bakery', dessert_shop: 'bakery', ice_cream_shop: 'ice_cream', butcher_shop: 'shop', liquor_store: 'shop', tobacco_shop: 'shop', vitamin_and_supplement_store: null };
const classOf = (r) => { const fine = FINE[r.taxonomy?.primary]; return fine === undefined ? CLASS[r.basic_category] : fine; };
const KIND = Object.fromEntries(Object.entries(PLACES).flatMap(([kind, classes]) => classes.map((c) => [c, kind])));

// The name to show, or null when it does not read as a name. Only cut, never rewritten (CLAUDE.md, "Names").
export function placeName(raw) {
  const name = String(raw || '').normalize('NFC').split(/\s+[|•]\s+|\s+[-–]\s+Κατάστημα(?!\p{L})/u)[0].replace(/\s+/g, ' ').trim();
  // the map's fonts have Latin and Greek only
  return /^[\p{Script=Latin}\p{Script=Greek}\d .,'’&!+()\-–/:"«»´`]{2,36}$/u.test(name) && /\p{L}{2}/u.test(name) ? name : null;
}

// Greek and Latin spellings of one word come out equal ("Νεφέλη" = "Nefeli"). Only for comparing.
const SOUND = { α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 't', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'ks', ο: 'o', π: 'p', ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'i', φ: 'f', χ: 'h', ψ: 'ps', ω: 'o' };
const sound = (name) => name.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/([αε])υ/g, '$1β').replace(/αι/g, 'e').replace(/[εο]ι/g, 'i').replace(/ου/g, 'u').replace(/[α-ω]/g, (c) => SOUND[c])
  .replace(/ou/g, 'u').replace(/th/g, 't').replace(/ph/g, 'f').replace(/ch/g, 'h').replace(/x/g, 'ks').replace(/[cq]/g, 'k').replace(/y/g, 'i').replace(/b/g, 'v')
  .replace(/(.)\1+/g, '$1');
// Words that say what a place is, not which one.
const COMMON = new Set(['kafe', 'kafes', 'var', 'restaurant', 'hotel', 'ksenodohio', 'taverna', 'psistaria', 'estiatorio', 'apartments', 'studios', 'farmakio', 'agios', 'agia', 'agiu', 'agias',
  'patra', 'patras', 'patron', 'korfu', 'kerkira', 'kerkiras', 'market', 'super', 'the', 'and', 'ke', 'tis', 'tu', 'ton', 'grill', 'house', 'food'].map(sound));
export const nameWords = (name) => sound(name).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !COMMON.has(w));
export const sameName = (a, b) => {
  if (sound(a).replace(/[^a-z0-9]/g, '') === sound(b).replace(/[^a-z0-9]/g, '')) return true;
  const other = nameWords(b);
  return nameWords(a).some((w) => other.some((o) => o === w || (Math.min(o.length, w.length) >= 5 && (o.startsWith(w) || w.startsWith(o)))));
};

// rows: Overture's, own: the map's own places [{ name, cls, lat, lng }] → [{ name, cls, lat, lng }], best first.
export function pickPlaces(rows, own) {
  const point = (r) => `${r.lat.toFixed(5)},${r.lng.toFixed(5)}`;
  const pile = new Map();
  for (const r of rows) pile.set(point(r), (pile.get(point(r)) || 0) + 1);
  const shown = own.filter((o) => KIND[o.cls]);
  const same = (p, o) => {
    const d = haversine(p, o);
    if (d > SAME_NAME_M) return false;
    return sameName(p.name, o.name) || (KIND[o.cls] === KIND[p.cls] && d <= SAME_KIND_M);
  };
  const out = [];
  for (const r of [...rows].sort((a, b) => b.confidence - a.confidence)) {
    const p = { name: placeName(r.names?.primary), cls: classOf(r), lat: r.lat, lng: r.lng };
    if (!p.name || !p.cls || !(r.confidence >= MIN_CONFIDENCE) || (r.operating_status && r.operating_status !== 'open') || pile.get(point(r)) >= PILE) continue;
    if (shown.filter((o) => haversine(o, p) < AROUND_M).length >= FEW) continue;
    if (own.some((o) => same(p, o)) || out.some((o) => same(p, o) || (sound(o.name) === sound(p.name) && haversine(p, o) <= TWICE_M))) continue;
    out.push(p);
  }
  return out;
}

// The map's own places, from the tiles the app itself shows.
async function ownPlaces(tiles) {
  const { VectorTile } = await import('@mapbox/vector-tile');
  const { default: Pbf } = await import('pbf');
  const get = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}: ${url}`); return r; };
  const { tiles: [template] } = await (await get('https://tiles.openfreemap.org/planet')).json();
  const out = [], queue = [...tiles];
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const [x, y] = queue.shift();
      const url = template.replace('{z}', ZOOM).replace('{x}', x).replace('{y}', y);
      const poi = new VectorTile(new Pbf(new Uint8Array(await (await get(url)).arrayBuffer()))).layers.poi;
      for (let i = 0; i < (poi?.length ?? 0); i++) {
        const { geometry: { coordinates: [lng, lat] }, properties: p } = poi.feature(i).toGeoJSON(x, y, ZOOM);
        if (p.name && p.class !== 'bus') out.push({ name: p.name, cls: p.class, lat, lng });
      }
    }
  }));
  return out;
}

async function main() {
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
  setActiveCity(arg('city') || DEFAULT_CITY);
  const box = city().bbox;
  const [x0, y0] = tileOf(box.west, box.north), [x1, y1] = tileOf(box.east, box.south);
  const all = [];
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) all.push([x, y]);
  const own = await ownPlaces(all);
  if (own.length < 100) throw new Error(`only ${own.length} places on the map itself: nothing written`);
  const { release, urls } = await latestFiles();
  const places = pickPlaces(await readRows(urls, box, ['names', 'confidence', 'operating_status', 'basic_category', 'taxonomy']), own);
  const { default: geojsonvt } = await import('geojson-vt');
  const { default: vtpbf } = await import('vt-pbf');
  const features = places.map((p, i) => ({ type: 'Feature', properties: { name: p.name, class: p.cls, rank: i + 1 }, geometry: { type: 'Point', coordinates: [p.lng, p.lat] } }));
  const index = geojsonvt({ type: 'FeatureCollection', features }, { maxZoom: ZOOM, indexMaxZoom: ZOOM, indexMaxPoints: 0, extent: 4096, buffer: 0 });
  const tiles = all.map(([x, y]) => ({ x, y, tile: index.getTile(ZOOM, x, y) })).filter((t) => t.tile?.features.length)
    .map(({ x, y, tile }) => ({ x, y, body: vtpbf.fromGeojsonVt({ places: tile }, { version: 2 }) }));
  console.log(`${city().id}: Overture ${release}, ${own.length} on the map, ${places.length} added, ${tiles.length} tiles, ${Math.round(tiles.reduce((a, t) => a + t.body.length, 0) / 1024)} KB`);
  if (process.argv.includes('--list')) for (const p of places) console.log(p.cls, '|', p.name, '|', p.lat.toFixed(5), p.lng.toFixed(5));
  const dir = new URL(`../web/${dataDir().slice(2)}places/`, import.meta.url);
  const old = (await readdir(dir, { recursive: true }).catch(() => [])).filter((f) => f.endsWith('.pbf')).length;
  if (!tiles.length || tiles.length < old * 0.7) throw new Error(`only ${tiles.length} tiles (was ${old}): nothing written`);
  if (process.argv.includes('--dry')) return;
  await rm(dir, { recursive: true, force: true });
  for (const t of tiles) {
    await mkdir(new URL(`${ZOOM}/${t.x}/`, dir), { recursive: true });
    await writeFile(new URL(`${ZOOM}/${t.x}/${t.y}.pbf`, dir), t.body);
  }
  const lines = places.map((p) => JSON.stringify([p.name, p.cls, +p.lat.toFixed(5), +p.lng.toFixed(5)]));
  await writeFile(new URL('../places.json', dir), `{"source":"Overture Maps ${release}","places":[\n${lines.join(',\n')}\n]}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
