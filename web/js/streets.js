// The city's street names on the device (TEL-497), so suggestions appear while typing, without waiting for Photon, also
// offline and with a wrong letter. streets.json: [name, lat, lng] per street, built by scripts/build-streets.mjs.
import { haversine } from './geo.js';
import { city, dataDir } from './cities.js';
import { foldWords, matchScore } from './fuzzy.js';

const files = new Map(); // city id → promise of [{ name, lat, lng, words }]
export function loadStreets(c = city()) {
  if (!files.has(c.id)) {
    files.set(c.id, fetch(dataDir(c) + 'streets.json')
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((j) => (j.streets || []).map(([name, lat, lng]) => ({ name, lat, lng, words: foldWords(name) })))
      .catch(() => { files.delete(c.id); return []; })); // no suggestions now, retried at the next search
  }
  return files.get(c.id);
}

// text: a street as typed, in Greek letters, no house number. → [{ name, lat, lng }], best first. Names with a
// letter mistake are offered only when no name starts as typed.
export function matchStreets(streets, text, near, limit = 4) {
  const typed = foldWords(text);
  const hits = [];
  for (const s of streets) {
    let score = matchScore(typed, s.words);
    if (score && s.words[0] === 'παροδοσ') score += 2; // «Πάροδος Χ» after Χ itself
    if (score < Infinity) hits.push({ s, score, len: s.words.join('').length, dist: haversine(near, s) });
  }
  hits.sort((a, b) => a.score - b.score || a.len - b.len || a.dist - b.dist);
  const typos = hits[0]?.score > 0;
  return hits.filter((h) => typos || h.score <= 1).slice(0, limit).map(({ s }) => ({ name: s.name, lat: s.lat, lng: s.lng }));
}
