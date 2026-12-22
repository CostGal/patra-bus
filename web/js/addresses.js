// Street numbers OpenStreetMap lacks (TEL-497): addresses.json holds known points of a street ("224" is here, "240" is
// there), built by scripts/build-addresses.mjs from the addresses of shops in Overture Maps. A number in between is
// estimated on the line between its two neighbours. Every answer is an estimate: the caller marks it approximate.
import { searchKey } from './text.js';
import { haversine } from './geo.js';
import { city, dataDir } from './cities.js';

const MAX_GAP = 40; // widest gap between the two neighbours' numbers, and…
const MAX_GAP_M = 400; // …between their points: beyond either, no answer is better than a wrong one

// One key for the spellings of a Greek street name: no accents, «Αγ.» = «Αγίου/Αγίας», same-sounding vowels equal.
export function streetKey(name) {
  return searchKey(name)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((w) => !/^(οδοσ|λεωφοροσ|λεωφ)$/.test(w))
    .map((w) => (/^αγι(ου|ασ|ων|οσ|α|οι)$/.test(w) ? 'αγ' : w))
    .join('')
    .replace(/ου/g, 'u').replace(/ει|οι|η|υ/g, 'ι').replace(/αι/g, 'ε').replace(/ω/g, 'ο')
    .replace(/(\p{L})\1/gu, '$1');
}

// points: [[number, lat, lng], …] sorted by number. Neighbours on the same side of the road (odd/even) come first.
export function estimate(points, num) {
  const known = points.find((p) => p[0] === num);
  if (known) return { lat: known[1], lng: known[2] };
  const side = points.filter((p) => p[0] % 2 === num % 2);
  const below = (list) => list.findLast((p) => p[0] < num);
  const above = (list) => list.find((p) => p[0] > num);
  const a = below(side) || below(points), b = above(side) || above(points);
  if (!a || !b || b[0] - a[0] > MAX_GAP) return null;
  if (haversine({ lat: a[1], lng: a[2] }, { lat: b[1], lng: b[2] }) > MAX_GAP_M) return null;
  const f = (num - a[0]) / (b[0] - a[0]);
  return { lat: a[1] + f * (b[1] - a[1]), lng: a[2] + f * (b[2] - a[2]) };
}

// addresses.json keeps each street as one flat list: number, lat × 1e5, lng × 1e5, number, …
export function unpack(flat) {
  const out = [];
  for (let i = 0; i + 2 < flat.length; i += 3) out.push([flat[i], flat[i + 1] / 1e5, flat[i + 2] / 1e5]);
  return out;
}

// Loaded only when someone searches a street with a number. Cached per city; a failure means "no estimate", retried later.
const files = new Map();
function load(c = city()) {
  if (!files.has(c.id)) {
    files.set(c.id, fetch(dataDir(c) + 'addresses.json')
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .catch(() => { files.delete(c.id); return { streets: {} }; }));
  }
  return files.get(c.id);
}

// Greek street name + number → { lat, lng } or null.
export async function findAddress(street, num) {
  const { streets = {} } = await load();
  const key = streetKey(street);
  return Object.hasOwn(streets, key) ? estimate(unpack(streets[key]), Number(num)) : null;
}
