// Builds web/data/houses/14/{x}/{y}.pbf: the houses OpenStreetMap lacks (TEL-497), so villages and suburbs are not empty
// on the map. They are Microsoft's building footprints, as Overture Maps publishes them: Overture already leaves out the
// ones OpenStreetMap has. Vector tiles, so the phone loads only what is on screen (map-style.js, addHouses).
// No citybus call happens here. Licence: ODbL (credit in Settings).
//
// Usage: node scripts/build-houses.mjs [--city=corfu] [--dry]
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { city, dataDir, setActiveCity, DEFAULT_CITY } from '../web/js/cities.js';
import { latestFiles, readRows } from './build-addresses.mjs';

const ZOOM = 14; // the only level: MapLibre enlarges it when closer; must match addHouses
const MIN_M2 = 20; // smaller ones are sheds, cars and mistakes of the image recognition

// Area of a polygon's outer ring in m² (flat, fine for a house).
export function areaM2([ring]) {
  const kx = 111320 * Math.cos((ring[0][1] * Math.PI) / 180), ky = 110574;
  let sum = 0;
  for (let i = 1; i < ring.length; i++) sum += (ring[i - 1][0] - ring[0][0]) * (ring[i][1] - ring[0][1]) - (ring[i][0] - ring[0][0]) * (ring[i - 1][1] - ring[0][1]);
  return Math.abs(sum / 2) * kx * ky;
}

export const isMissingHouse = (r) => r.sources?.length > 0 && r.sources.every((s) => s.dataset !== 'OpenStreetMap')
  && r.geometry?.type === 'Polygon' && areaM2(r.geometry.coordinates) >= MIN_M2;

export function tileOf(lng, lat, z = ZOOM) {
  const n = 2 ** z, rad = (lat * Math.PI) / 180;
  return [Math.floor(((lng + 180) / 360) * n), Math.floor(((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * n)];
}

async function main() {
  const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1];
  setActiveCity(arg('city') || DEFAULT_CITY);
  const box = city().bbox;
  const { release, urls } = await latestFiles('theme=buildings/type=building/');
  const rows = (await readRows(urls, box, ['sources', 'geometry'])).filter(isMissingHouse);
  const { default: geojsonvt } = await import('geojson-vt');
  const { default: vtpbf } = await import('vt-pbf');
  const features = rows.map((r) => ({ type: 'Feature', properties: {}, geometry: r.geometry }));
  const index = geojsonvt({ type: 'FeatureCollection', features }, { maxZoom: ZOOM, indexMaxZoom: ZOOM, indexMaxPoints: 0, tolerance: 1, extent: 4096, buffer: 16 });
  const [x0, y0] = tileOf(box.west, box.north), [x1, y1] = tileOf(box.east, box.south);
  const tiles = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      const tile = index.getTile(ZOOM, x, y);
      if (tile?.features.length) tiles.push({ x, y, body: vtpbf.fromGeojsonVt({ houses: tile }, { version: 2 }) });
    }
  }
  const kb = (n) => Math.round(n / 1024);
  console.log(`${city().id}: Overture ${release}, ${rows.length} houses, ${tiles.length} tiles, ${kb(tiles.reduce((a, t) => a + t.body.length, 0))} KB, largest ${kb(Math.max(0, ...tiles.map((t) => t.body.length)))} KB`);
  const dir = new URL(`../web/${dataDir().slice(2)}houses/`, import.meta.url);
  const old = (await readdir(dir, { recursive: true }).catch(() => [])).filter((f) => f.endsWith('.pbf')).length;
  if (!tiles.length || tiles.length < old * 0.7) throw new Error(`only ${tiles.length} tiles (was ${old}): nothing written`);
  if (process.argv.includes('--dry')) return;
  await rm(dir, { recursive: true, force: true });
  for (const t of tiles) {
    await mkdir(new URL(`${ZOOM}/${t.x}/`, dir), { recursive: true });
    await writeFile(new URL(`${ZOOM}/${t.x}/${t.y}.pbf`, dir), t.body);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
