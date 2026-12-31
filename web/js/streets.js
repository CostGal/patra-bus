// The city's street names on the device (TEL-497), so suggestions appear while typing, without waiting for Photon, also
// offline and with a wrong letter. streets.json: [name, lat, lng] per street, built by scripts/build-streets.mjs;
// Corfu's (scripts/build-search.mjs) may have a 4th item, the street's other names («Πολυχρονίου Κωνσταντά» for «Πολ. Κωνσταντά»).
import { haversine } from './geo.js';
import { city, dataDir } from './cities.js';
import { foldWords, matchScore } from './fuzzy.js';

const files = new Map(); // city id → promise of [{ name, lat, lng, names: [{ name, words }] }]
export function loadStreets(c = city()) {
  if (!files.has(c.id)) {
    files.set(c.id, fetch(dataDir(c) + 'streets.json')
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((j) => (j.streets || []).map(([name, lat, lng, others = []]) => ({ name, lat, lng, names: [name, ...others].map((n) => ({ name: n, words: foldWords(n) })) })))
      .catch(() => { files.delete(c.id); return []; })); // no suggestions now, retried at the next search
  }
  return files.get(c.id);
}

// text: a street as typed, in Greek letters, no house number. → [{ name, street, lat, lng }], best first: `name` is the
// one that matched, `street` the street's main name (the key of its numbers). Names with a
// letter mistake are offered only when no name starts as typed.
export function matchStreets(streets, text, near, limit = 4) {
  const typed = foldWords(text);
  const hits = [];
  for (const s of streets) {
    let hit = null;
    for (const { name, words } of s.names) {
      let score = matchScore(typed, words);
      if (score && words[0] === 'παροδοσ') score += 2; // «Πάροδος Χ» after Χ itself
      if (score < (hit?.score ?? Infinity)) hit = { s, name, score, len: words.join('').length, dist: haversine(near, s) };
    }
    if (hit) hits.push(hit);
  }
  // More words typed than the name has («Καββαδά Δημ», the street is «Καββαδά»): every word of the name was typed.
  const loose = !hits.length && typed.length > 1;
  if (loose) {
    for (const s of streets) {
      for (const { name, words } of s.names) {
        if (words.length >= typed.length || !words.some((w) => w.length >= 5) || !words.every((w) => typed.includes(w))) continue;
        hits.push({ s, name, score: 1, len: -words.join('').length, dist: haversine(near, s) }); // the longest name first
        break;
      }
    }
  }
  hits.sort((a, b) => a.score - b.score || a.len - b.len || a.dist - b.dist);
  const typos = hits[0]?.score > 0;
  return hits.filter((h) => typos || h.score <= 1).slice(0, limit).map(({ s, name }) => ({ name, street: s.name, lat: s.lat, lng: s.lng, ...(loose ? { loose } : {}) }));
}
