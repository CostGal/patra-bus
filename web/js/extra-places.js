// The places our map adds to OpenStreetMap's (TEL-497), so what the rider sees on the map can also be searched. They are on
// the device: nothing is asked. places.json: [name, class, lat, lng] per place, built by scripts/build-places.mjs.
import { haversine } from './geo.js';
import { city, dataDir } from './cities.js';
import { foldWords, latinToGreek, matchScore } from './fuzzy.js';
import { N_ } from './i18n.js';

const TYPES = {
  restaurant: N_('Εστιατόριο'), fast_food: N_('Γρήγορο φαγητό'), cafe: N_('Καφέ'), bakery: N_('Φούρνος'), ice_cream: N_('Παγωτό'), bar: N_('Μπαρ'),
  grocery: N_('Τρόφιμα'), shop: N_('Κατάστημα'), pharmacy: N_('Φαρμακείο'), bank: N_('Τράπεζα'), lodging: N_('Διαμονή'),
};

// Its own words and, for a Latin name, the same in Greek letters: «κοφι ισλαντ» and "coffee island" both reach it.
export const toPlace = ([name, cls, lat, lng]) => ({ name, type: TYPES[cls] ?? null, lat, lng, words: [name, latinToGreek(name)].filter(Boolean).map(foldWords) });

const files = new Map(); // city id → promise of [place]
export function loadPlaces(c = city()) {
  if (!files.has(c.id)) {
    files.set(c.id, fetch(dataDir(c) + 'places.json')
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((j) => (j.places || []).map(toPlace))
      .catch(() => { files.delete(c.id); return []; })); // none now, retried at the next search
  }
  return files.get(c.id);
}

// → [{ name, type, lat, lng }]: names that start as typed first, then the nearest. No letter mistakes: a short shop name
// is a letter away from too many words.
export function matchPlaces(places, text, near, limit = 3) {
  const typed = [text, latinToGreek(text)].filter(Boolean).map(foldWords).filter((w) => w.join('').length >= 3);
  const hits = [];
  for (const p of places) {
    const score = Math.min(Infinity, ...typed.flatMap((q) => p.words.map((w) => matchScore(q, w))));
    if (score <= 1) hits.push({ p, score, dist: haversine(near, p) });
  }
  return hits.sort((a, b) => a.score - b.score || a.dist - b.dist).slice(0, limit).map(({ p: { words, ...p } }) => p);
}
