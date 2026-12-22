// Street numbers OpenStreetMap lacks (TEL-497): addresses.json holds known points of a street ("224" is here, "240" is
// there), built by scripts/build-addresses.mjs from the addresses of shops in Overture Maps. A number in between is
// estimated on the line between its two neighbours. `sure` says whether to trust the spot: when it is
// false the caller marks it approximate.
import { searchKey } from './text.js';
import { haversine } from './geo.js';
import { city, dataDir } from './cities.js';

const MAX_GAP = 40; // widest gap between the two neighbours' numbers, and…
const MAX_GAP_M = 400; // …between their points: beyond either, no answer is better than a wrong one
const AGREE_M = 60; // a known point is confirmed when its own neighbours put it within this
const SURE_GAP_M = 200; // an estimate is sure only between two confirmed points this close (it gets worse beyond)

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

const at = (p) => ({ lat: p[1], lng: p[2] });

// points: [[number, lat, lng], …] sorted by number. Neighbours on the same side of the road (odd/even) come first.
function neighbours(points, num) {
  const side = points.filter((p) => p[0] % 2 === num % 2);
  const below = (list) => list.findLast((p) => p[0] < num);
  const above = (list) => list.find((p) => p[0] > num);
  const a = below(side) || below(points), b = above(side) || above(points);
  if (!a || !b || b[0] - a[0] > MAX_GAP || haversine(at(a), at(b)) > MAX_GAP_M) return null;
  return [a, b];
}

export function estimate(points, num) {
  const known = points.find((p) => p[0] === num);
  if (known) return at(known);
  const pair = neighbours(points, num);
  if (!pair) return null;
  const [a, b] = pair;
  const f = (num - a[0]) / (b[0] - a[0]);
  return { lat: a[1] + f * (b[1] - a[1]), lng: a[2] + f * (b[2] - a[2]) };
}

// Is the spot of `num` good enough to show without «κατά προσέγγιση»? Tested on shops left out of the file: about 9 in
// 10 of the sure ones were within 50 m, against about 6 in 10 of the rest.
export function isSure(points, num) {
  const confirmed = (p) => {
    const e = estimate(points.filter((q) => q !== p), p[0]);
    return !!e && haversine(e, at(p)) <= AGREE_M;
  };
  const known = points.find((p) => p[0] === num);
  if (known) return confirmed(known);
  const pair = neighbours(points, num);
  return !!pair && haversine(at(pair[0]), at(pair[1])) <= SURE_GAP_M && pair.every(confirmed);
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

// Greek street name + number → { lat, lng, sure } or null.
export async function findAddress(street, num) {
  const { streets = {} } = await load();
  const key = streetKey(street);
  if (!Object.hasOwn(streets, key)) return null;
  const points = unpack(streets[key]);
  const spot = estimate(points, Number(num));
  return spot && { ...spot, sure: isSure(points, Number(num)) };
}
